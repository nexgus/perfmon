package recording

import (
	"bytes"
	"encoding/json"
	"math"
	"reflect"
	"testing"

	"google.golang.org/protobuf/encoding/protowire"
)

// cpuDevices 為協定版本 2 的 devices 訊息, 含兩顆實體 CPU 與 gpus 張 GPU.
func cpuDevices(gpus int) json.RawMessage {
	d := `{"type":"devices","protocol":2,"cpus":[` +
		`{"id":1,"name":"B","logical_cpus":[1,3]},{"id":0,"name":"A","logical_cpus":[0,2]}],"gpus":[`
	for i := 0; i < gpus; i++ {
		if i > 0 {
			d += ","
		}
		d += `{"id":` + string(rune('0'+i)) + `,"vendor":"nvidia","name":"G"}`
	}
	return json.RawMessage(d + `]}`)
}

func newCPUWriter(t *testing.T, gpus int) *Writer {
	t.Helper()
	w, err := Create(t.TempDir(), Header{Host: "a@b", TWall0: t0, TS0: ts0, Devices: cpuDevices(gpus)})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { w.Close() })
	return w
}

func TestParseTopology(t *testing.T) {
	topo, err := ParseTopology(cpuDevices(0))
	if err != nil {
		t.Fatal(err)
	}
	want := Topology{HostMetrics: true, Logical: []int{0, 1, 2, 3},
		CPUs: []CPUInfo{{ID: 0, Logical: []int{0, 2}}, {ID: 1, Logical: []int{1, 3}}}}
	if !reflect.DeepEqual(topo, want) {
		t.Fatalf("topology = %+v", topo)
	}
	old, _ := ParseTopology(devicesJSON(1))
	if old.HostMetrics || len(old.CPUs) != 0 || len(old.Logical) != 0 {
		t.Fatalf("protocol 1 topology = %+v", old)
	}
	moved, _ := ParseTopology(json.RawMessage(`{"protocol":2,"cpus":[{"id":0,"logical_cpus":[0,1,2]},{"id":1,"logical_cpus":[3]}]}`))
	fewer, _ := ParseTopology(json.RawMessage(`{"protocol":2,"cpus":[{"id":0,"logical_cpus":[0,2]},{"id":1,"logical_cpus":[1]}]}`))
	same, _ := ParseTopology(json.RawMessage(`{"protocol":2,"cpus":[{"id":0,"name":"x","logical_cpus":[0,2]},{"id":1,"logical_cpus":[1,3]}],"gpus":[]}`))
	if topo.SameDevices(moved) || topo.SameDevices(fewer) || topo.SameDevices(old) || !topo.SameDevices(same) {
		t.Fatal("SameDevices")
	}
	if got := topo.LogicalUtil(map[int]int{2: 50, 9: 1}); !reflect.DeepEqual(got, []int32{-1, -1, 50, -1}) {
		t.Fatalf("LogicalUtil = %v", got)
	}
	if got := topo.LogicalUtil(map[int]int{9: 1}); got != nil {
		t.Fatalf("LogicalUtil without values = %v", got)
	}
}

// TestNoGPUWithCPU 確認沒有 GPU 而有 CPU 與記憶體的主機照常建立記錄檔並可讀取.
func TestNoGPUWithCPU(t *testing.T) {
	w := newCPUWriter(t, 0)
	host := HostValues{LogicalUtil: []int32{1, 2, 3, 4}}
	if _, err := w.Add(Sample{TS: ts0, IntervalMS: 200, Host: host}); err != nil {
		t.Fatal(err)
	}
	w.Close()
	f := open(t, w.Path())
	if f.NumGPUs() != 0 || len(f.Topology().CPUs) != 2 {
		t.Fatalf("gpus %d topology %+v", f.NumGPUs(), f.Topology())
	}
	recs := readAll(t, f)
	if len(recs) != 1 || !reflect.DeepEqual(recs[0].Host.LogicalUtil, host.LogicalUtil) {
		t.Fatalf("records %s", dump(recs))
	}
}

// sampleBody 回傳區塊內唯一一筆取樣記錄的 Sample 訊息內容.
func sampleBody(t *testing.T, r *Record) []byte {
	t.Helper()
	var body []byte
	err := eachField(appendRecord(nil, r)[1:], func(f *field) error {
		if f.num == recSample {
			body = f.b
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return body
}

func TestHostValuesRoundTrip(t *testing.T) {
	w := newCPUWriter(t, 1)
	var full HostValues
	full.LogicalUtil = []int32{0, -1, 350, -1}
	for m := HostMetric(0); m < numHostMetrics; m++ {
		full.Set(m, uint64(m)*1000)
	}
	full.Set(HostMemTotal, math.MaxUint64)
	empty := HostValues{LogicalUtil: []int32{-1, -1, -1, -1}}
	t1, _ := w.Add(Sample{TS: ts0, IntervalMS: 200, Host: full})
	t2, _ := w.Add(Sample{TS: ts0 + 0.2, IntervalMS: 200, Host: empty})
	t3, _ := w.Add(Sample{TS: ts0 + 0.4, IntervalMS: 200, Host: HostValues{LogicalUtil: []int32{5}}})
	w.Close()
	recs := readAll(t, open(t, w.Path()))
	if len(recs) != 3 || recs[0].Time != t1 || recs[1].Time != t2 || recs[2].Time != t3 {
		t.Fatalf("records %s", dump(recs))
	}
	if !reflect.DeepEqual(recs[0].Host, full) {
		t.Fatalf("host = %+v, want %+v", recs[0].Host, full)
	}
	// 數值 0 有值, 與無值區分.
	if v, ok := recs[0].Host.Value(HostSwapTotal); !ok || v != 2000 {
		t.Fatal("swap total")
	}
	if v, ok := recs[0].Host.Value(HostMemUsed); !ok || v != 1000 {
		t.Fatal("mem used")
	}
	for i, m := range []HostMetric{HostMemShared, HostMemCompressed, HostMemBuffers, HostMemCache} {
		if v, ok := recs[0].Host.Value(m); !ok || v != uint64(m)*1000 || m != HostMetric(7+i) {
			t.Fatalf("memory breakdown metric %d = %d, %v", m, v, ok)
		}
	}
	// 後兩筆的開機時間由第一筆的錨點展開, 其餘欄位皆無值.
	for i, want := range []uint64{15200, 15400} {
		if v, ok := recs[i+1].Host.Value(HostUptimeMs); !ok || v != want {
			t.Fatalf("expanded uptime %d = %d %v", i+1, v, ok)
		}
		recs[i+1].Host.Clear(HostUptimeMs)
	}
	if !reflect.DeepEqual(recs[1].Host, HostValues{}) || !reflect.DeepEqual(recs[2].Host, HostValues{}) {
		t.Fatalf("all missing or wrong length = %+v / %+v", recs[1].Host, recs[2].Host)
	}

	// logical_cpu_util 與 logical_cpu_missing 以 packed 編碼寫入, 0 的數值照樣寫出.
	body := sampleBody(t, &Record{Kind: KindSample, Time: 1, Host: HostValues{LogicalUtil: []int32{7, -1, 0}, Has: 1 << HostSwapUsed}})
	want := appendBytesField(nil, sampleLogicalUtil, []byte{7, 0, 0})
	want = appendBytesField(want, sampleLogicalMissing, []byte{1})
	want = appendVarintField(want, 8, 0)
	if !bytes.Equal(body, want) {
		t.Fatalf("sample bytes % x, want % x", body, want)
	}
	// 全部沒有使用率時兩者皆沒有元素.
	if body := sampleBody(t, &Record{Kind: KindSample, Time: 1, Host: HostValues{LogicalUtil: []int32{-1, -1}}}); len(body) != 0 {
		t.Fatalf("all missing bytes % x", body)
	}
	// 讀取端接受逐一編碼.
	var unpacked []byte
	unpacked = appendVarintField(unpacked, sampleLogicalUtil, 9)
	unpacked = appendVarintField(unpacked, sampleLogicalUtil, 0)
	unpacked = appendVarintField(unpacked, sampleLogicalMissing, 1)
	var rec Record
	if err := decodeSample(unpacked, nil, &rec); err != nil || !reflect.DeepEqual(rec.Host.LogicalUtil, []int32{9, -1}) {
		t.Fatalf("unpacked = %v %v", rec.Host.LogicalUtil, err)
	}
}

// TestTempAndClockRoundTrip 確認實體 CPU 的溫度與邏輯 CPU 的時脈 (編號 21 至 24) 的寫入與讀取,
// 包括沒有使用率的第一筆取樣, 長度不符與全部沒有數值的情形.
func TestTempAndClockRoundTrip(t *testing.T) {
	w := newCPUWriter(t, 0)
	topo := w.Topology()
	if got := topo.CPUTemps(map[int]int{1: 50, 0: -3, 7: 9}); !reflect.DeepEqual(got, []int32{0, 50}) {
		t.Fatalf("CPUTemps = %v", got)
	}
	if got := topo.CPUTemps(map[int]int{7: 9}); got != nil {
		t.Fatalf("CPUTemps without values = %v", got)
	}
	if got := topo.LogicalMHz(map[int]int{3: 800}); !reflect.DeepEqual(got, []int32{-1, -1, -1, 800}) {
		t.Fatalf("LogicalMHz = %v", got)
	}
	first := HostValues{CPUTemp: []int32{45, -1}, LogicalMHz: []int32{3400, -1, 0, 801}}
	w.Add(Sample{TS: ts0, IntervalMS: 200, Host: first})
	w.Add(Sample{TS: ts0 + 0.2, IntervalMS: 200, Host: HostValues{CPUTemp: []int32{-1, -1}, LogicalMHz: []int32{1, 2}}})
	w.Add(Sample{TS: ts0 + 0.4, IntervalMS: 200, Host: HostValues{LogicalUtil: []int32{1, 2, 3, 4}, CPUTemp: []int32{1, 2, 3}}})
	w.Close()
	recs := readAll(t, open(t, w.Path()))
	if len(recs) != 3 {
		t.Fatalf("records %s", dump(recs))
	}
	if !reflect.DeepEqual(recs[0].Host, first) {
		t.Fatalf("host = %+v, want %+v", recs[0].Host, first)
	}
	if v, ok := recs[0].Host.Temp(0); !ok || v != 45 {
		t.Fatal("temp 0")
	}
	if _, ok := recs[0].Host.Temp(1); ok {
		t.Fatal("missing temp has value")
	}
	if v, ok := recs[0].Host.MHz(2); !ok || v != 0 {
		t.Fatal("zero clock")
	}
	if _, ok := recs[0].Host.MHz(9); ok {
		t.Fatal("clock beyond length")
	}
	if recs[1].Host.CPUTemp != nil || recs[1].Host.LogicalMHz != nil || recs[2].Host.CPUTemp != nil {
		t.Fatalf("all missing or wrong length = %+v / %+v", recs[1].Host, recs[2].Host)
	}

	// 兩組欄位以 packed 編碼寫於既有欄位之後, 沒有數值的項目寫 0 並列出索引.
	body := sampleBody(t, &Record{Kind: KindSample, Time: 1, Host: HostValues{
		LogicalUtil: []int32{7}, CPUTemp: []int32{-1, 60}, LogicalMHz: []int32{300}, Has: 1 << HostTasks}})
	want := appendBytesField(nil, sampleLogicalUtil, []byte{7})
	want = appendVarintField(want, 19, 0)
	want = appendBytesField(want, sampleCPUTemp, []byte{0, 60})
	want = appendBytesField(want, sampleCPUTempMissing, []byte{0})
	want = appendBytesField(want, sampleLogicalMHz, protowire.AppendVarint(nil, 300))
	if !bytes.Equal(body, want) {
		t.Fatalf("sample bytes % x, want % x", body, want)
	}
	// 讀取端接受逐一編碼.
	var unpacked []byte
	unpacked = appendVarintField(unpacked, sampleCPUTemp, 0)
	unpacked = appendVarintField(unpacked, sampleCPUTemp, 70)
	unpacked = appendVarintField(unpacked, sampleCPUTempMissing, 0)
	unpacked = appendVarintField(unpacked, sampleLogicalMHz, 2000)
	unpacked = appendVarintField(unpacked, sampleLogicalMHzMissing, 5)
	var rec Record
	if err := decodeSample(unpacked, nil, &rec); err != nil || !reflect.DeepEqual(rec.Host.CPUTemp, []int32{-1, 70}) ||
		!reflect.DeepEqual(rec.Host.LogicalMHz, []int32{2000}) || rec.Host.LogicalUtil != nil {
		t.Fatalf("unpacked = %+v %v", rec.Host, err)
	}
}

func cpuProcs(elems ...string) []json.RawMessage {
	out := []json.RawMessage{}
	for _, e := range elems {
		out = append(out, json.RawMessage(e))
	}
	return out
}

func TestCPUProcChanges(t *testing.T) {
	w := newCPUWriter(t, 0)
	add := func(rel float64, procs []json.RawMessage) {
		t.Helper()
		if _, err := w.Add(Sample{TS: ts0 + rel, IntervalMS: 200, CPUProcs: procs}); err != nil {
			t.Fatal(err)
		}
	}
	add(0, cpuProcs(`{"pid":1,"start_time":10,"ppid":0,"user":"root","cmd":"init","cpu_time_ms":100,"mem":4096}`,
		`{"pid":2,"start_time":20,"user":"u","cpu_time_ms":5,"nice":3}`))
	add(1, cpuProcs(`{"pid":1,"start_time":10,"ppid":0,"user":"root","cmd":"init","cpu_time_ms":100,"mem":4096}`,
		`{"pid":2,"start_time":20,"user":"u","cpu_time_ms":7,"mem":null}`,
		`{"pid":2,"start_time":30,"cmd":"new"}`))
	_, err := w.Add(Sample{TS: ts0 + 2, IntervalMS: 200, CPUProcs: cpuProcs(`{"pid":2,"start_time":30,"cmd":"new"}`, `{"pid":3}`, `[1]`)})
	if err == nil {
		t.Fatal("expected error for elements without identity")
	}
	w.Close()
	f := open(t, w.Path())
	recs := readAll(t, f)
	if got := kindsOf(recs); !reflect.DeepEqual(got, []Kind{KindSample, KindCPUProcs, KindSample, KindCPUProcs, KindSample, KindCPUProcs}) {
		t.Fatalf("kinds = %v", got)
	}
	if !reflect.DeepEqual(recs[3].CPUProcs, []CPUProc{
		{PID: 2, StartTime: 20, CPUTimeMS: u64(7), Extra: str(`{"mem":null}`), Cleared: nil},
		{PID: 2, StartTime: 30, Cmd: str("new")},
	}) {
		// 第二筆中 pid 2 的 nice 消失, mem 為 null 存入 extra, 因此 extra 改變.
		t.Fatalf("changes = %s", dump(recs[3].CPUProcs))
	}
	if !reflect.DeepEqual(recs[5].CPUProcs, []CPUProc{
		{PID: 1, StartTime: 10, Ended: true}, {PID: 2, StartTime: 20, Ended: true},
	}) {
		t.Fatalf("ended = %s", dump(recs[5].CPUProcs))
	}
	cur, prev, err := f.ProcessesAt(recs[2].Time)
	if err != nil || cur == nil || prev == nil {
		t.Fatalf("processes %v %v %v", cur, prev, err)
	}
	if len(prev.CPUProcs) != 2 || len(cur.CPUProcs) != 3 || *cur.CPUProcs[1].CPUTimeMS != 7 || cur.CPUProcs[1].User == nil ||
		*cur.CPUProcs[2].Cmd != "new" || cur.CPUProcs[0].Mem == nil || *cur.CPUProcs[0].Mem != 4096 {
		t.Fatalf("cur %s prev %s", dump(cur.CPUProcs), dump(prev.CPUProcs))
	}
}

// TestCPUProcResetBlock 確認列表重設區塊同時重設 CPU 程序列表的比較對象.
func TestCPUProcResetBlock(t *testing.T) {
	w := newCPUWriter(t, 0)
	procs := cpuProcs(`{"pid":1,"start_time":10,"cmd":"a"}`)
	w.Add(Sample{TS: ts0, IntervalMS: 200, CPUProcs: procs})
	flush(t, w)
	w.Add(Sample{TS: ts0 + 601, IntervalMS: 200, CPUProcs: procs})
	w.Close()
	f := open(t, w.Path())
	recs := readAll(t, f)
	if got := kindsOf(recs); !reflect.DeepEqual(got, []Kind{KindSample, KindCPUProcs, KindSample, KindCPUProcs}) {
		t.Fatalf("kinds = %v", got)
	}
	cur, _, err := f.ProcessesAt(recs[2].Time)
	if err != nil || cur == nil || len(cur.CPUProcs) != 1 || *cur.CPUProcs[0].Cmd != "a" {
		t.Fatalf("restored %v %v", cur, err)
	}
}

func TestSystemFields(t *testing.T) {
	if sampleUptimeMs-sampleMemTotal+1 != int(numHostMetrics) {
		t.Fatal("HostMetric does not cover fields 5 to 20")
	}
	var h HostValues
	for i, m := range []HostMetric{HostPressureCPU, HostPressureIO, HostPressureMemory, HostTasks, HostUptimeMs} {
		h.Set(m, uint64(i+1))
	}
	body := sampleBody(t, &Record{Kind: KindSample, Time: 1, Host: h})
	var want []byte
	for num := 16; num <= 20; num++ {
		want = appendVarintField(want, protowire.Number(num), uint64(num-15))
	}
	if !bytes.Equal(body, want) {
		t.Fatalf("sample bytes % x, want % x", body, want)
	}
	var rec Record
	if err := decodeSample(body, nil, &rec); err != nil || !reflect.DeepEqual(rec.Host, h) {
		t.Fatalf("decoded %+v, %v", rec.Host, err)
	}
	h.Clear(HostTasks)
	if _, ok := h.Value(HostTasks); ok || h.Tasks != 0 {
		t.Fatal("Clear")
	}
	if v, ok := h.Value(HostUptimeMs); !ok || v != 5 {
		t.Fatal("Clear affected another field")
	}
}

func TestExpandUptime(t *testing.T) {
	anchor := func(tm int64, ms uint64) Record {
		r := Record{Kind: KindSample, Time: tm}
		r.Host.Set(HostUptimeMs, ms)
		return r
	}
	plain := func(tm int64) Record { return Record{Kind: KindSample, Time: tm} }
	recs := []Record{
		anchor(t0, 5000), // 區塊開頭的錨點.
		plain(t0 + sec + 1499),
		{Kind: KindError, Time: t0 + 2*sec},
		plain(t0 + 3*sec),
		{Kind: KindDisconnect, Time: t0 + 4*sec},
		plain(t0 + 5*sec), // 斷線之後的連線沒有錨點 (舊版遠端程式), 不沿用斷線之前的錨點.
		{Kind: KindDisconnect, Time: t0 + 6*sec},
		anchor(t0+7*sec, 100),
		plain(t0 + 7*sec + 500),
	}
	ExpandUptime(recs)
	want := []any{uint64(5000), uint64(6001), nil, uint64(8000), nil, nil, nil, uint64(100), uint64(101)}
	for i := range recs {
		var got any
		if v, ok := recs[i].Host.Value(HostUptimeMs); ok {
			got = v
		}
		if got != want[i] {
			t.Errorf("record %d: %v, want %v", i, got, want[i])
		}
	}
	// 區塊內沒有錨點 (加入開機時間之前的記錄檔) 時皆無值.
	old := []Record{plain(t0), plain(t0 + sec)}
	ExpandUptime(old)
	for _, r := range old {
		if _, ok := r.Host.Value(HostUptimeMs); ok {
			t.Fatal("uptime without anchor")
		}
	}
}

// 開機時間只寫入每個區塊的第一筆取樣與每次連線的第一筆取樣, 讀取時於區塊內展開.
func TestUptimeAnchors(t *testing.T) {
	w := newCPUWriter(t, 0)
	ms := func(v uint64) HostValues {
		var h HostValues
		h.Set(HostUptimeMs, v)
		return h
	}
	var written []any
	add := func(ts float64, h HostValues) {
		t.Helper()
		rec, err := w.AddRecord(Sample{TS: ts, IntervalMS: 1000, Host: h})
		if err != nil {
			t.Fatal(err)
		}
		if v, ok := rec.Host.Value(HostUptimeMs); ok {
			written = append(written, v)
		} else {
			written = append(written, nil)
		}
	}
	add(ts0, ms(7000))   // 區塊與連線的第一筆.
	add(ts0+1, ms(8000)) // 同一區塊與連線, 不寫入.
	add(ts0+2, ms(9000))
	if err := w.Flush(); err != nil {
		t.Fatal(err)
	}
	// 區塊的第一筆記錄為錯誤記錄時, 其後的第一筆取樣仍為區塊的第一筆取樣.
	w.AddError(ts0+2.5, "e")
	add(ts0+3, ms(10000))
	add(ts0+4, ms(11000))
	// 同一區塊中段的斷線與重新連線, 新連線的第一筆寫入, 斷線之前沿用區塊開頭的錨點.
	w.AddDisconnect(t0+5*sec, "lost")
	w.BeginConnection(t0+6*sec, ts0+100)
	add(ts0+100, ms(500))
	add(ts0+101, ms(1500))
	// 重新連線後的遠端程式沒有開機時間時, 該次連線不寫入.
	w.AddDisconnect(t0+8*sec, "lost")
	w.BeginConnection(t0+9*sec, ts0+200)
	add(ts0+200, HostValues{})
	add(ts0+201, ms(42))
	if err := w.Flush(); err != nil {
		t.Fatal(err)
	}
	add(ts0+202, HostValues{}) // 區塊的第一筆取樣沒有開機時間時不寫入.
	add(ts0+203, ms(43))
	w.Close()
	if want := []any{uint64(7000), nil, nil, uint64(10000), nil, uint64(500), nil, nil, nil, nil, nil}; !reflect.DeepEqual(written, want) {
		t.Fatalf("written %v, want %v", written, want)
	}
	var got []any
	for _, rec := range readAll(t, open(t, w.Path())) {
		if rec.Kind != KindSample {
			continue
		}
		if v, ok := rec.Host.Value(HostUptimeMs); ok {
			got = append(got, v)
		} else {
			got = append(got, nil)
		}
	}
	want := []any{uint64(7000), uint64(8000), uint64(9000), uint64(10000), uint64(11000), uint64(500), uint64(1500), nil, nil, nil, nil}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("expanded %v, want %v", got, want)
	}
}
