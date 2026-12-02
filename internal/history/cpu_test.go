package history

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"reflect"
	"strings"
	"testing"

	"perfmon/internal/recording"
)

func TestLogicalUtil(t *testing.T) {
	cases := []struct {
		pb, pt, cb, ct uint64
		v              int
		ok             bool
	}{
		{0, 0, 1, 3, 33, true},
		{0, 0, 2, 3, 67, true},
		{10, 100, 11, 108, 13, true},
		{5, 100, 5, 200, 0, true},
		{5, 100, 6, 100, 0, false},
		{5, 100, 6, 90, 0, false},
		{5, 100, 4, 200, 0, false},
	}
	for _, c := range cases {
		if v, ok := LogicalUtil(c.pb, c.pt, c.cb, c.ct); v != c.v || ok != c.ok {
			t.Errorf("LogicalUtil(%d,%d,%d,%d) = %d %v", c.pb, c.pt, c.cb, c.ct, v, ok)
		}
	}
}

func TestCPUUtil(t *testing.T) {
	util := []int32{10, -1, 11, 40, -1}
	if v, ok := CPUUtil(util, []int{0, 1, 2}); !ok || v != 11 {
		t.Errorf("partial = %d %v", v, ok)
	}
	if v, ok := CPUUtil(util, []int{0, 2}); !ok || v != 11 {
		t.Errorf("10.5 rounds to %d", v)
	}
	if _, ok := CPUUtil(util, []int{1, 4, 9}); ok {
		t.Error("all missing")
	}
	if _, ok := CPUUtil(nil, []int{0}); ok {
		t.Error("no values")
	}
}

func TestProcCPUUtil(t *testing.T) {
	if v, ok := ProcCPUUtil(1000, 1700, 200000); !ok || v != 350 {
		t.Errorf("multi-threaded = %d %v", v, ok)
	}
	if v, ok := ProcCPUUtil(1000, 1001, 200000); !ok || v != 1 {
		t.Errorf("0.5 rounds to %d", v)
	}
	if _, ok := ProcCPUUtil(1000, 999, 200000); ok {
		t.Error("negative difference")
	}
	if _, ok := ProcCPUUtil(1000, 1000, 0); ok {
		t.Error("zero interval")
	}
}

func ip(v int) *int       { return &v }
func up(v uint64) *uint64 { return &v }
func sp(v string) *string { return &v }
func intOf(p *int) any    { return derefOr(p) }
func derefOr(p *int) any {
	if p == nil {
		return nil
	}
	return *p
}

func TestMergeProcesses(t *testing.T) {
	cpu := []CPUProcInput{
		{PID: 7, StartTime: 70, User: sp("bob"), Cmd: sp("train"), Util: ip(250), Mem: up(1000)},
		{PID: 3, StartTime: 30, Mem: up(5)},
	}
	gpu := []GPUProcInput{
		{GPU: 1, PID: 7, User: "x", Cmd: "y", Util: ip(40), Mem: up(10)},
		{GPU: 0, PID: 7, Util: ip(2), Mem: up(20)},
		{GPU: 0, PID: 3, User: "alice", Cmd: "c3", Mem: up(1)},
		{GPU: 2, PID: 9, User: "carol", Cmd: "hidden", Util: ip(5)},
	}
	got := MergeProcesses(cpu, gpu)
	if len(got) != 3 || got[0].PID != 3 || got[1].PID != 7 || got[2].PID != 9 {
		t.Fatalf("rows = %+v", got)
	}
	p3, p7, p9 := got[0], got[1], got[2]
	if p7.User != "bob" || p7.Cmd != "train" || *p7.CPUUtil != 250 || *p7.CPUMem != 1000 || *p7.StartTime != 70 {
		t.Fatalf("cpu row = %+v", p7)
	}
	if len(p7.GPUs) != 2 || p7.GPUs[0].GPU != 0 || *p7.GPUUtil != 42 || *p7.GPUMem != 30 {
		t.Fatalf("gpu totals = %+v", p7)
	}
	// CPU 程序列表取不到的使用者與指令改用 GPU 程序列表的值; 任一張 GPU 的使用率取不到時合計無值.
	if p3.User != "alice" || p3.Cmd != "c3" || p3.GPUUtil != nil || *p3.GPUMem != 1 || p3.CPUUtil != nil {
		t.Fatalf("partial row = %+v", p3)
	}
	// GPU 程序列表中有而 CPU 程序列表中沒有的程序.
	if p9.StartTime != nil || p9.CPUUtil != nil || p9.CPUMem != nil || p9.User != "carol" || p9.Cmd != "hidden" ||
		*p9.GPUUtil != 5 || p9.GPUMem != nil {
		t.Fatalf("gpu-only row = %+v", p9)
	}
	none := MergeProcesses([]CPUProcInput{{PID: 1, StartTime: 1}}, nil)
	if len(none[0].GPUs) != 0 || none[0].GPUUtil != nil || none[0].GPUMem != nil {
		t.Fatalf("no gpu = %+v", none[0])
	}
}

// cpuDevices 為協定版本 2 的 devices 訊息, 實體 CPU 0 含邏輯 CPU 0 與 2, 實體 CPU 1 含 1 與 3.
func cpuDevices(gpuIDs ...int) json.RawMessage {
	d := `{"type":"devices","protocol":2,"cpus":[{"id":0,"logical_cpus":[0,2]},{"id":1,"logical_cpus":[1,3]}],"gpus":[`
	for i, id := range gpuIDs {
		if i > 0 {
			d += ","
		}
		d += fmt.Sprintf(`{"id":%d,"vendor":"nvidia","name":"G"}`, id)
	}
	return json.RawMessage(d + `]}`)
}

func newCPURec(t *testing.T, gpuIDs ...int) *recording.Writer {
	t.Helper()
	w, err := recording.Create(t.TempDir(), recording.Header{Host: "a@b", TWall0: twall, TS0: ts0, Devices: cpuDevices(gpuIDs...)})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { w.Close() })
	return w
}

// hostValues 回傳四個邏輯 CPU 的使用率 (負數為沒有使用率) 與記憶體, swap 及平均負載.
func hostValues(util []int32, memUsed, swapUsed, load1 uint64) recording.HostValues {
	h := recording.HostValues{LogicalUtil: util}
	h.Set(recording.HostMemTotal, 1000)
	h.Set(recording.HostMemUsed, memUsed)
	h.Set(recording.HostSwapTotal, 500+swapUsed)
	h.Set(recording.HostSwapUsed, swapUsed)
	h.Set(recording.HostLoad1, load1)
	h.Set(recording.HostLoad5, 250)
	h.Set(recording.HostLoad15, 0)
	return h
}

func addHost(t *testing.T, w *recording.Writer, rel float64, h recording.HostValues, procs ...string) int64 {
	t.Helper()
	var raw []json.RawMessage
	for _, p := range procs {
		raw = append(raw, json.RawMessage(p))
	}
	tm, err := w.Add(recording.Sample{TS: ts0 + rel, IntervalMS: 200, Host: h, CPUProcs: raw})
	if err != nil {
		t.Fatal(err)
	}
	return tm
}

func TestProcessesAtCPUUtil(t *testing.T) {
	w := newCPURec(t)
	h := hostValues(nil, 0, 0, 0)
	addHost(t, w, 0, h, `{"pid":1,"start_time":10,"cpu_time_ms":100,"mem":7}`, `{"pid":2,"start_time":20,"cpu_time_ms":0}`)
	t1 := addHost(t, w, 0.2, h, `{"pid":1,"start_time":10,"cpu_time_ms":170,"mem":8}`, `{"pid":2,"start_time":21,"cpu_time_ms":50}`,
		`{"pid":3,"start_time":30,"cpu_time_ms":1}`)
	t2 := addHost(t, w, 0.4, h, `{"pid":1,"start_time":10,"cpu_time_ms":160}`)
	w.AddDisconnect(twall+sec, "lost")
	w.BeginConnection(twall+2*sec, ts0+100)
	t3 := addHost(t, w, 100, h, `{"pid":1,"start_time":10,"cpu_time_ms":500}`)
	t4 := addHost(t, w, 100.5, h, `{"pid":1,"start_time":10,"cpu_time_ms":600}`)
	flush(t, w)

	at := func(tm int64) map[int64]Process {
		t.Helper()
		got, err := ProcessesAt(w.Path(), tm)
		if err != nil || got == nil || got.Time != tm {
			t.Fatalf("at %d: %+v %v", tm, got, err)
		}
		out := map[int64]Process{}
		for _, p := range got.Processes {
			out[p.PID] = p
		}
		return out
	}
	first := at(twall)
	if first[1].CPUUtil != nil || *first[1].CPUMem != 7 {
		t.Fatalf("first sample: %+v", first[1])
	}
	p := at(t1)
	if p[1].CPUUtil == nil || *p[1].CPUUtil != 35 || *p[1].CPUMem != 8 {
		t.Fatalf("util: %+v", p[1])
	}
	if p[2].CPUUtil != nil || *p[2].StartTime != 21 {
		t.Fatalf("pid reused with another start time: %+v", p[2])
	}
	if p[3].CPUUtil != nil {
		t.Fatalf("first appearance: %+v", p[3])
	}
	if p := at(t2); p[1].CPUUtil != nil {
		t.Fatalf("decreased counter: %+v", p[1])
	}
	if p := at(t3); p[1].CPUUtil != nil {
		t.Fatalf("across disconnect: %v", intOf(p[1].CPUUtil))
	}
	if p := at(t4); p[1].CPUUtil == nil || *p[1].CPUUtil != 20 {
		t.Fatalf("after reconnect: %v", intOf(p[1].CPUUtil))
	}
}

func TestQueryCPUCurves(t *testing.T) {
	w := newCPURec(t, 0)
	addHost(t, w, 0, hostValues([]int32{10, 50, 20, -1}, 250, 0, 100))
	addHost(t, w, 1, hostValues([]int32{-1, -1, -1, -1}, 333, 0, 100))
	h := hostValues(nil, 0, 0, 0)
	h.Has &^= 1 << recording.HostMemTotal
	addHost(t, w, 2, h)
	flush(t, w)
	r, err := QueryRange(context.Background(), []string{w.Path()}, Query{From: twall, To: twall + 2*sec, Width: 100, LogicalCPUs: []int{3, 1, 9, 1}})
	if err != nil {
		t.Fatal(err)
	}
	if r.Binned || len(r.Times) != 3 || len(r.CPUs) != 2 || r.CPUs[0].ID != 0 || r.CPUs[1].ID != 1 {
		t.Fatalf("result = %+v", r)
	}
	if got := r.CPUs[0].Util.Avg; got[0] != 15 || !nan(got[1]) || !nan(got[2]) {
		t.Fatalf("cpu 0 util = %v", got)
	}
	if got := r.CPUs[1].Util.Avg; got[0] != 50 || !nan(got[1]) {
		t.Fatalf("cpu 1 util = %v", got)
	}
	if len(r.LogicalCPUs) != 2 || r.LogicalCPUs[1].Avg[0] != 50 || !nan(r.LogicalCPUs[3].Avg[0]) {
		t.Fatalf("logical = %+v", r.LogicalCPUs)
	}
	if got := r.Memory.RAM.Avg; got[0] != 25 || got[1] != 33 || !nan(got[2]) {
		t.Fatalf("ram = %v", got)
	}
	if len(r.GPUs) != 1 {
		t.Fatalf("gpus = %+v", r.GPUs)
	}
	binned, err := QueryRange(context.Background(), []string{w.Path()}, Query{From: twall, To: twall + 2*sec, Width: 1, Stats: true})
	if err != nil {
		t.Fatal(err)
	}
	if c := binned.CPUs[0].Util; !binned.Binned || c.Avg[0] != 15 || c.Count[0] != 1 || c.Sum[0] != 15 {
		t.Fatalf("binned = %+v", c)
	}
	if c := binned.Memory.RAM; c.Avg[0] != 29 || c.Count[0] != 2 || c.Min[0] != 25 || c.Max[0] != 33 {
		t.Fatalf("binned ram = %+v", c)
	}

	// 加入 CPU 監看之前的記錄檔沒有 CPU 與記憶體的曲線.
	old := newRec(t, t.TempDir(), "a@b", 0, 0)
	add(old, 0, 1000, 5, 0)
	flush(t, old)
	o := query(t, []string{old.Path()}, twall, twall+sec, 10)
	if b, _ := json.Marshal(struct {
		C []CPUCurves
		L map[int]*Curve
		M *MemoryCurves
		S *SystemCurves
	}{o.CPUs, o.LogicalCPUs, o.Memory, o.System}); string(b) != `{"C":[],"L":{},"M":null,"S":null}` {
		t.Fatalf("old file = %s", b)
	}
}

func TestSampleAtHost(t *testing.T) {
	w := newCPURec(t)
	tm := addHost(t, w, 0, hostValues([]int32{10, -1, 21, 30}, 250, 0, 91))
	flush(t, w)
	r, err := SampleAt(w.Path(), tm)
	if err != nil || r == nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(r)
	want := `{"time":` + fmt.Sprint(tm) + `,"gpus":[],"cpus":[{"id":0,"util":16,"logical":[10,21]},{"id":1,"util":30,"logical":[null,30]}],` +
		`"memory":{"total":1000,"used":250,"shared":null,"compressed":null,"buffers":null,"cache":null,"swap_total":500,"swap_used":0,"percent":25,"swap_percent":0},"load_avg":[0.91,2.5,0],` +
		`"system":{"pressure_cpu":null,"pressure_io":null,"pressure_memory":null,"tasks":null,"uptime":null}}`
	if string(b) != want {
		t.Fatalf("got  %s\nwant %s", b, want)
	}

	old := newRec(t, t.TempDir(), "a@b", 0, 0)
	ot := add(old, 0, 1000, 5, 0)
	flush(t, old)
	r, _ = SampleAt(old.Path(), ot)
	if r.CPUs == nil || len(r.CPUs) != 0 || r.Memory != nil || r.LoadAvg != nil || r.System != nil {
		t.Fatalf("old file = %+v", r.HostReading)
	}
}

func TestMaximaHost(t *testing.T) {
	w := newCPURec(t)
	t0 := addHost(t, w, 0, hostValues([]int32{90, 10, 90, -1}, 400, 0, 150))
	t1 := addHost(t, w, 1, hostValues([]int32{90, 10, 90, -1}, 400, 0, 150))
	h := hostValues([]int32{10, 30, 10, -1}, 300, 0, 100)
	h.Has &^= 1 << recording.HostMemUsed
	t2 := addHost(t, w, 2, h)
	t3 := addHost(t, w, 3, hostValues([]int32{90, -1, 90, 30}, 400, 7, 100))
	w.AddDisconnect(twall+4*sec, "lost")
	w.BeginConnection(twall+5*sec, ts0+5)
	t5 := addHost(t, w, 5, hostValues([]int32{90, -1, 90, 30}, 400, 7, 150))
	flush(t, w)
	m, err := Maxima(w.Path())
	if err != nil {
		t.Fatal(err)
	}
	want := &MaximaResult{
		CPUs: []CPUMaxima{
			{ID: 0, Util: &FieldMax{Value: 90, Runs: [][2]int64{{t0, t1}, {t3, t3}, {t5, t5}}}},
			{ID: 1, Util: &FieldMax{Value: 30, Runs: [][2]int64{{t2, t3}, {t5, t5}}}},
		},
		Memory: &MemoryMaxima{
			Mem:  &FieldMax{Value: 400, Runs: [][2]int64{{t0, t1}, {t3, t3}, {t5, t5}}, Total: up(1000)},
			Swap: &FieldMax{Value: 7, Runs: [][2]int64{{t3, t3}, {t5, t5}}, Total: up(507)},
		},
		// 加入系統小卡之前的記錄檔只有平均負載.
		System: &SystemMaxima{Load: &FieldMax{Value: 1.5, Runs: [][2]int64{{t0, t1}, {t5, t5}}}},
		GPUs:   []GPUMaxima{},
	}
	if !reflect.DeepEqual(m, want) {
		a, _ := json.Marshal(m)
		b, _ := json.Marshal(want)
		t.Fatalf("got  %s\nwant %s", a, b)
	}
}

func TestQueryReadings(t *testing.T) {
	w := newCPURec(t, 0)
	h0 := hostValues([]int32{10, 50, 20, -1}, 250, 0, 100)
	h0.Set(recording.HostMemShared, 10)
	h0.Set(recording.HostMemCompressed, 0)
	h0.Set(recording.HostMemBuffers, 30)
	h0.Set(recording.HostMemCache, 40)
	addHost(t, w, 0, h0)
	addHost(t, w, 1, hostValues([]int32{-1, -1, -1, -1}, 333, 100, 175))
	h := hostValues(nil, 0, 0, 0)
	h.Has &^= 1 << recording.HostMemTotal
	addHost(t, w, 2, h)
	flush(t, w)
	q := func(width int, readings bool) *Result {
		t.Helper()
		r, err := QueryRange(context.Background(), []string{w.Path()}, Query{From: twall, To: twall + 2*sec, Width: width, Readings: readings})
		if err != nil {
			t.Fatal(err)
		}
		return r
	}
	near := func(got Values, want ...float64) {
		t.Helper()
		if len(got) != len(want) {
			t.Fatalf("got %v, want %v", got, want)
		}
		for i := range want {
			if math.IsNaN(want[i]) != nan(got[i]) || (!math.IsNaN(want[i]) && math.Abs(got[i]-want[i]) > 1e-9) {
				t.Fatalf("got %v, want %v", got, want)
			}
		}
	}
	nn := math.NaN()

	// 原始取樣點.
	raw := q(100, true).Readings
	if raw == nil || len(raw.LogicalCPUs) != 4 {
		t.Fatalf("raw readings = %+v", raw)
	}
	near(raw.LogicalCPUs[0], 10, nn, nn)
	near(raw.LogicalCPUs[3], nn, nn, nn)
	near(raw.SwapPercent, 0, 17, 0)
	near(raw.Load1, 1, 1.75, 0)
	near(raw.MemTotal, 1000, 1000, nn)
	near(raw.MemShared, 10, nn, nn)
	near(raw.MemCompressed, 0, nn, nn)
	near(raw.MemBuffers, 30, nn, nn)
	near(raw.MemCache, 40, nn, nn)

	// 一個像素含多筆取樣時取平均, 只計有數值者.
	two := q(2, true)
	if !two.Binned {
		t.Fatal("not binned")
	}
	r := two.Readings
	near(r.LogicalCPUs[0], 10, nn)
	near(r.LogicalCPUs[1], 50, nn)
	near(r.MemUsed, 291.5, 0)
	near(r.MemTotal, 1000, nn)
	near(r.SwapTotal, 550, 500)
	near(r.SwapUsed, 50, 0)
	near(r.SwapPercent, 8.5, 0)
	near(r.Load1, 1.375, 0)
	near(r.Load5, 2.5, 2.5)

	// 全部取樣無值的像素為留空, 全部合併為一個像素時各項為各自的平均.
	one := q(1, true).Readings
	near(one.LogicalCPUs[3], nn)
	near(one.SwapPercent, 17.0/3)
	near(one.MemUsed, 583.0/3)
	near(one.Load15, 0)

	// 讀數序列不含最小值與最大值, 曲線序列維持不變.
	b, err := json.Marshal(two.Readings)
	if err != nil || strings.Contains(string(b), `"min"`) || strings.Contains(string(b), `"max"`) {
		t.Fatalf("readings json = %s %v", b, err)
	}
	if c := two.Memory.RAM; c.Avg[0] != 29 || c.Min[0] != 25 || c.Max[0] != 33 {
		t.Fatalf("ram = %+v", c)
	}

	// 未請求時不回傳.
	if q(2, false).Readings != nil {
		t.Fatal("readings returned without request")
	}
	if b, _ := json.Marshal(q(2, false)); strings.Contains(string(b), "readings") {
		t.Fatalf("json has readings: %s", b)
	}

	// 加入系統小卡之前的記錄檔照常有系統的曲線與讀數序列, 只有平均負載有值.
	if c := raw; c != nil {
		near(c.PressureCPU, nn, nn, nn)
		near(c.PressureIO, nn, nn, nn)
		near(c.PressureMemory, nn, nn, nn)
		near(c.Tasks, nn, nn, nn)
		near(c.Uptime, nn, nn, nn)
	}
	sys := q(100, false).System
	if sys == nil {
		t.Fatal("no system curves")
	}
	near(sys.PressureCPU.Avg, nn, nn, nn)
	near(sys.PressureIO.Avg, nn, nn, nn)
	near(sys.PressureMemory.Avg, nn, nn, nn)
}
