package history

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"reflect"
	"testing"

	"perfmon/internal/recording"
)

func TestCPUClock(t *testing.T) {
	mhz := []int32{3000, 1000, 3001, -1}
	cases := []struct {
		logical []int
		v       int
		ok      bool
	}{
		{[]int{0, 2}, 3001, true},
		{[]int{1, 3}, 1000, true},
		{[]int{3}, 0, false},
		{[]int{9, -1}, 0, false},
		{nil, 0, false},
	}
	for _, c := range cases {
		if v, ok := CPUClock(mhz, c.logical); v != c.v || ok != c.ok {
			t.Errorf("CPUClock(%v) = %d %v", c.logical, v, ok)
		}
	}
}

// tempClockFile 建立含溫度, 時脈, swap, 平均負載與程序與執行緒總數的記錄檔, 回傳四筆取樣的時刻.
// 實體 CPU 0 含邏輯 CPU 索引 0 與 2, 實體 CPU 1 含 1 與 3 (見 cpuDevices).
//
//	取樣  溫度 (CPU 0, 1)  時脈 (索引 0 至 3)        swap 用量 / 總量  平均負載  總數
//	0     45, 無           3000, 1000, 3001, 無      0 / 0             0.91      4000
//	1     50, 60           全部無                    100 / 600         2.50      4609
//	2     全部無           2000, 1500, 無, 1600      0 / 500           無        無
//	3     50, 無           全部無                    0 / 500           2.50      無
func tempClockFile(t *testing.T) (*recording.Writer, [4]int64) {
	w := newCPURec(t)
	var tm [4]int64
	h := hostValues(nil, 250, 0, 91)
	h.Set(recording.HostSwapTotal, 0)
	h.Set(recording.HostTasks, 4000)
	h.CPUTemp = []int32{45, -1}
	h.LogicalMHz = []int32{3000, 1000, 3001, -1}
	tm[0] = addHost(t, w, 0, h)
	h = hostValues(nil, 250, 100, 250)
	h.Set(recording.HostTasks, 4609)
	h.CPUTemp = []int32{50, 60}
	h.LogicalMHz = []int32{-1, -1, -1, -1}
	tm[1] = addHost(t, w, 1, h)
	h = hostValues(nil, 250, 0, 0)
	h.Clear(recording.HostLoad1)
	h.LogicalMHz = []int32{2000, 1500, -1, 1600}
	tm[2] = addHost(t, w, 2, h)
	h = hostValues(nil, 250, 0, 250)
	h.CPUTemp = []int32{50, -1}
	tm[3] = addHost(t, w, 3, h)
	flush(t, w)
	return w, tm
}

func valuesEqual(a, b Values) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] && !(math.IsNaN(a[i]) && math.IsNaN(b[i])) {
			return false
		}
	}
	return true
}

func TestQueryTempClockCurves(t *testing.T) {
	w, _ := tempClockFile(t)
	n := math.NaN()
	r, err := QueryRange(context.Background(), []string{w.Path()}, Query{From: twall, To: twall + 3*sec, Width: 100})
	if err != nil {
		t.Fatal(err)
	}
	if r.Binned || len(r.Times) != 4 || len(r.CPUs) != 2 {
		t.Fatalf("result = %+v", r)
	}
	for _, c := range []struct {
		name string
		got  *Curve
		want Values
	}{
		{"cpu 0 temp", r.CPUs[0].Temp, Values{45, 50, n, 50}},
		{"cpu 1 temp", r.CPUs[1].Temp, Values{n, 60, n, n}},
		{"cpu 0 clock", r.CPUs[0].Clock, Values{3001, n, 2000, n}},
		{"cpu 1 clock", r.CPUs[1].Clock, Values{1000, n, 1550, n}},
		{"swap", r.Memory.Swap, Values{n, 17, 0, 0}},
		{"load1", r.System.Load1, Values{0.91, 2.5, n, 2.5}},
		{"tasks", r.System.Tasks, Values{4000, 4609, n, n}},
	} {
		if c.got == nil || !valuesEqual(c.got.Avg, c.want) || c.got.Min != nil || c.got.Max != nil {
			t.Errorf("%s = %+v, want %v", c.name, c.got, c.want)
		}
	}
	// 新增的曲線不影響既有的曲線.
	if got := r.Memory.RAM.Avg; !valuesEqual(got, Values{25, 25, 25, 25}) {
		t.Errorf("ram = %v", got)
	}

	binned, err := QueryRange(context.Background(), []string{w.Path()}, Query{From: twall, To: twall + 3*sec, Width: 1, Stats: true})
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		name               string
		got                *Curve
		avg, min, max, sum float64
		count              uint32
	}{
		{"cpu 0 temp", binned.CPUs[0].Temp, 145.0 / 3, 45, 50, 145, 3},
		{"cpu 1 clock", binned.CPUs[1].Clock, 1275, 1000, 1550, 2550, 2},
		{"swap", binned.Memory.Swap, 17.0 / 3, 0, 17, 17, 3},
		{"load1", binned.System.Load1, (0.91 + 2.5 + 2.5) / 3, 0.91, 2.5, 0.91 + 2.5 + 2.5, 3},
		{"tasks", binned.System.Tasks, 4304.5, 4000, 4609, 8609, 2},
	} {
		g := c.got
		if !binned.Binned || math.Abs(g.Avg[0]-c.avg) > 1e-9 || g.Min[0] != c.min || g.Max[0] != c.max ||
			math.Abs(g.Sum[0]-c.sum) > 1e-9 || g.Count[0] != c.count {
			t.Errorf("binned %s = %+v", c.name, g)
		}
	}

	// 加入溫度與時脈之前的協定版本 2 記錄檔, 溫度與時脈的曲線全為留空的點.
	old := newCPURec(t)
	addHost(t, old, 0, hostValues([]int32{10, 20, 30, 40}, 250, 0, 91))
	flush(t, old)
	o := query(t, []string{old.Path()}, twall, twall+sec, 10)
	if len(o.CPUs) != 2 || !valuesEqual(o.CPUs[0].Temp.Avg, Values{n}) || !valuesEqual(o.CPUs[1].Clock.Avg, Values{n}) ||
		!valuesEqual(o.CPUs[0].Util.Avg, Values{20}) {
		t.Fatalf("old file = %+v", o.CPUs)
	}
}

func TestMaximaTempClock(t *testing.T) {
	w, tm := tempClockFile(t)
	m, err := Maxima(w.Path())
	if err != nil {
		t.Fatal(err)
	}
	run := func(ts ...int64) [][2]int64 {
		var out [][2]int64
		for _, x := range ts {
			out = append(out, [2]int64{x, x})
		}
		return out
	}
	wantCPUs := []CPUMaxima{
		{ID: 0, Temp: &FieldMax{Value: 50, Runs: run(tm[1], tm[3])}, Clock: &FieldMax{Value: 3001, Runs: run(tm[0])}},
		{ID: 1, Temp: &FieldMax{Value: 60, Runs: run(tm[1])}, Clock: &FieldMax{Value: 1550, Runs: run(tm[2])}},
	}
	if !reflect.DeepEqual(m.CPUs, wantCPUs) {
		a, _ := json.Marshal(m.CPUs)
		b, _ := json.Marshal(wantCPUs)
		t.Fatalf("cpus %s\nwant %s", a, b)
	}
	if !reflect.DeepEqual(m.System.Load, &FieldMax{Value: 2.5, Runs: run(tm[1], tm[3])}) ||
		!reflect.DeepEqual(m.System.Tasks, &FieldMax{Value: 4609, Runs: run(tm[1])}) {
		t.Fatalf("system %+v %+v", m.System.Load, m.System.Tasks)
	}

	// 逐筆累計的最大值與掃描整個記錄檔的結果相同.
	f, err := recording.Open(w.Path())
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	tr := NewHostMaxTracker(f.Topology())
	empty, _ := json.Marshal(tr.Result())
	if string(empty) != `{"cpus":[{"id":0,"temp":null,"clock":null},{"id":1,"temp":null,"clock":null}],"system":{"load":null,"tasks":null}}` {
		t.Fatalf("empty tracker %s", empty)
	}
	it, err := f.SeekTime(math.MinInt64, false)
	if err != nil {
		t.Fatal(err)
	}
	for {
		recs, ok, err := it.Next()
		if err != nil {
			t.Fatal(err)
		}
		if !ok {
			break
		}
		for k := range recs {
			tr.Add(&recs[k])
		}
	}
	got, _ := json.Marshal(tr.Result())
	want := fmt.Sprintf(`{"cpus":[{"id":0,"temp":%v,"clock":%v},{"id":1,"temp":%v,"clock":%v}],"system":{"load":%v,"tasks":%v}}`,
		m.CPUs[0].Temp.Value, m.CPUs[0].Clock.Value, m.CPUs[1].Temp.Value, m.CPUs[1].Clock.Value, m.System.Load.Value, m.System.Tasks.Value)
	if string(got) != want {
		t.Fatalf("tracker %s\nwant    %s", got, want)
	}

	// 協定版本 1 的記錄檔沒有實體 CPU 與系統.
	old := newRec(t, t.TempDir(), "a@b", 0, 0)
	add(old, 0, 1000, 5, 0)
	flush(t, old)
	of, err := recording.Open(old.Path())
	if err != nil {
		t.Fatal(err)
	}
	defer of.Close()
	if b, _ := json.Marshal(NewHostMaxTracker(of.Topology()).Result()); string(b) != `{"cpus":[],"system":null}` {
		t.Fatalf("protocol 1 tracker %s", b)
	}
}

func TestSampleAtTempClock(t *testing.T) {
	w, tm := tempClockFile(t)
	r, err := SampleAt(w.Path(), tm[0])
	if err != nil || r == nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(r.CPUs)
	if string(b) != `[{"id":0,"util":null,"logical":[null,null],"temp":45,"clock":3001},{"id":1,"util":null,"logical":[null,null],"clock":1000}]` {
		t.Fatalf("cpus %s", b)
	}
}
