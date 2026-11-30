package history

import (
	"encoding/json"
	"fmt"
	"testing"

	"perfmon/internal/recording"
)

func procs(gpu int, n int, tag string) []recording.GPUProcs {
	var ps []json.RawMessage
	for i := 0; i < n; i++ {
		ps = append(ps, json.RawMessage(fmt.Sprintf(`{"pid":%d,"user":"u","mem":1,"cmd":"%s"}`, i+1, tag)))
	}
	return []recording.GPUProcs{{GPU: gpu, Procs: ps}}
}

func TestProcessesAt(t *testing.T) {
	w := newRec(t, t.TempDir(), "a@b", 0, 0)
	for k := 0; k < 30; k++ {
		addProcs(w, float64(k), 1000, 1, procs(0, 1, "first"), 0)
		if k%7 == 6 {
			flush(t, w)
		}
	}
	addProcs(w, 30, 1000, 1, procs(0, 1500, "big"), 0)
	for k := 1; k <= 400; k++ {
		addProcs(w, 30+float64(k)*0.01, 1000, 1, procs(0, 1500, "big"), 0)
		if k%50 == 0 {
			flush(t, w)
		}
	}
	addProcs(w, 39, 1000, 1, procs(0, 1500, "big"), 0)
	flush(t, w)
	p := w.Path()

	cases := []struct {
		at   int64
		tag  string
		time int64
	}{
		{twall - sec, "", 0},
		{twall, "first", twall},
		{twall + 15*sec + 1, "first", twall + 15*sec},
		{twall + 30*sec - 1, "first", twall + 29*sec},
		{twall + 30*sec, "big", twall + 30*sec},
		{twall + 39*sec, "big", twall + 39*sec},
		{math64Max, "big", twall + 39*sec},
	}
	for _, c := range cases {
		got, err := ProcessesAt(p, c.at)
		if err != nil {
			t.Fatal(err)
		}
		if c.tag == "" {
			if got != nil {
				t.Fatalf("at %d: got %+v", c.at, got)
			}
			continue
		}
		if got == nil || got.Time != c.time || got.Processes[0].Cmd != c.tag {
			t.Fatalf("at %d: got %+v", c.at, got)
		}
		arr := got.Processes
		if c.tag == "big" && len(arr) != 1500 {
			t.Fatalf("big procs = %d", len(arr))
		}
		if len(arr[0].GPUs) != 1 || arr[0].GPUs[0].GPU != 0 || arr[0].User != "u" || *arr[0].GPUs[0].Mem != 1 ||
			arr[0].StartTime != nil || arr[0].CPUUtil != nil || arr[0].CPUMem != nil {
			t.Fatalf("members = %+v", arr[0])
		}
	}
	b, _ := json.Marshal(&ProcessList{Time: 5, Processes: MergeProcesses(nil, []GPUProcInput{{GPU: 0, PID: 1}})})
	if string(b) != `{"time":5,"processes":[{"pid":1,"start_time":null,"user":"","cmd":"","cpu_util":null,"cpu_mem":null,`+
		`"gpus":[{"gpu":0,"util":null,"mem":null}],"gpu_util":null,"gpu_mem":null}]}` {
		t.Fatalf("json = %s", b)
	}
}

// TestProcessesAtFileWithoutProcesses 確認沒有程序的取樣回傳空列表.
func TestProcessesAtFileWithoutProcesses(t *testing.T) {
	w := newRec(t, t.TempDir(), "a@b", 0, 0)
	for k := 0; k < 100; k++ {
		add(w, float64(k)*0.01, 1000, 1, 0)
	}
	flush(t, w)
	got, err := ProcessesAt(w.Path(), twall+100*sec)
	if b, _ := json.Marshal(got); err != nil || got == nil || len(got.Processes) != 0 || got.Time != twall+990000 ||
		string(b) != fmt.Sprintf(`{"time":%d,"processes":[]}`, got.Time) {
		t.Fatalf("got %+v, %v", got, err)
	}
}

const math64Max = int64(1<<63 - 1)

func procsRaw(elems ...string) []recording.GPUProcs {
	var ps []json.RawMessage
	for _, e := range elems {
		ps = append(ps, json.RawMessage(e))
	}
	return []recording.GPUProcs{{GPU: 1, Procs: ps}}
}

func procUtils(t *testing.T, p string, at int64) map[int64]*int {
	t.Helper()
	got, err := ProcessesAt(p, at)
	if err != nil || got == nil {
		t.Fatalf("at %d: %+v %v", at, got, err)
	}
	out := map[int64]*int{}
	for _, e := range got.Processes {
		out[e.PID] = e.GPUs[0].Util
	}
	return out
}

func TestProcessesAtComputedUtil(t *testing.T) {
	w := newRec(t, t.TempDir(), "a@b", 0, 1)
	addProcs(w, 0, 1000, 1, procsRaw(
		`{"pid":1,"engines":{"render":0}}`,
		`{"pid":2,"util":55}`,
		`{"pid":3,"cycles":{"rcs":0},"total_cycles":{"rcs":0}}`,
		`{"pid":4,"engines":{"render":500}}`), 1)
	addProcs(w, 0.5, 1000, 1, procsRaw(
		`{"pid":1,"engines":{"render":150000000},"cmd":"<x>&"}`,
		`{"pid":2,"util":60}`,
		`{"pid":3,"cycles":{"rcs":300},"total_cycles":{"rcs":1000}}`,
		`{"pid":4,"engines":{"render":100}}`,
		`{"pid":5,"engines":{"render":9}}`), 1)
	flush(t, w)
	p := w.Path()

	first := procUtils(t, p, twall)
	if first[1] != nil || first[2] == nil || *first[2] != 55 || first[3] != nil {
		t.Fatalf("first record has no previous: %+v", first)
	}
	u := procUtils(t, p, twall+sec)
	if u[1] == nil || *u[1] != 30 {
		t.Fatalf("busy time utilization: %+v", u)
	}
	if u[2] == nil || *u[2] != 60 {
		t.Fatalf("existing util must stay: %+v", u)
	}
	if u[3] == nil || *u[3] != 30 {
		t.Fatalf("cycles utilization: %+v", u)
	}
	if u[4] != nil {
		t.Fatalf("decreased counter: %+v", u)
	}
	if u[5] != nil {
		t.Fatalf("process missing in the previous record: %+v", u)
	}
	got, _ := ProcessesAt(p, twall+sec)
	if got.Processes[0].Cmd != "<x>&" || got.Processes[0].GPUs[0].GPU != 1 {
		t.Fatalf("other members: %+v", got.Processes[0])
	}
}

func TestProcessesAtDisconnectBlocksUtil(t *testing.T) {
	w := newRec(t, t.TempDir(), "a@b", 0, 1)
	addProcs(w, 0, 1000, 1, procsRaw(`{"pid":1,"engines":{"render":0}}`), 1)
	addProcs(w, 1, 1000, 1, procsRaw(`{"pid":1,"engines":{"render":0}}`), 1)
	w.AddDisconnect(twall+2*sec, "lost")
	w.BeginConnection(twall+3*sec, ts0+100)
	addProcs(w, 100, 1000, 1, procsRaw(`{"pid":1,"engines":{"render":100000000}}`), 1)
	addProcs(w, 100.5, 1000, 1, procsRaw(`{"pid":1,"engines":{"render":200000000}}`), 1)
	flush(t, w)
	p := w.Path()
	if u := procUtils(t, p, twall+3*sec); u[1] != nil {
		t.Fatalf("across disconnect: %+v", u)
	}
	if u := procUtils(t, p, twall+4*sec); u[1] == nil || *u[1] != 20 {
		t.Fatalf("within one connection: %+v", u)
	}
}

// TestProcessesAtAcrossResetBlock 確認列表重設區塊的第一次取樣仍能以前一次取樣換算使用率.
func TestProcessesAtAcrossResetBlock(t *testing.T) {
	w := newRec(t, t.TempDir(), "a@b", 0, 1)
	for k := 0; k <= 15; k++ {
		addProcs(w, float64(k*60), 1000, 1, procsRaw(fmt.Sprintf(`{"pid":1,"engines":{"render":%d}}`, k*6000000000)), 1)
		flush(t, w)
	}
	for k := 1; k <= 15; k++ {
		if u := procUtils(t, w.Path(), twall+int64(k)*60*sec); u[1] == nil || *u[1] != 10 {
			t.Fatalf("sample %d: %+v", k, u)
		}
	}
}
