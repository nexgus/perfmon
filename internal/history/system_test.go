package history

import (
	"context"
	"math"
	"reflect"
	"testing"

	"perfmon/internal/recording"
)

func TestPressurePercent(t *testing.T) {
	cases := []struct {
		prev, cur uint64
		dt        float64
		v         int
		ok        bool
	}{
		{0, 100_000, 200_000, 50, true},
		{0, 0, 200_000, 0, true},
		{0, 1_000, 200_000, 1, true},
		{0, 999, 200_000, 0, true},
		{0, 300_000, 200_000, 100, true},
		{100, 99, 200_000, 0, false},
		{0, 1, 0, 0, false},
		{0, 1, -1, 0, false},
		{0, 1, math.NaN(), 0, false},
	}
	for _, c := range cases {
		if v, ok := PressurePercent(c.prev, c.cur, c.dt); v != c.v || ok != c.ok {
			t.Errorf("PressurePercent(%d,%d,%v) = %d %v", c.prev, c.cur, c.dt, v, ok)
		}
	}
}

// sysValues 回傳含三項壓力與程序與執行緒總數的主機數值, 負數表示無值; uptime 不為 0 時另含開機
// 時間 (毫秒), 與監看畫面相同每筆皆提供, 由記錄檔決定寫入哪些取樣.
func sysValues(cpu, io, mem, tasks int64, uptime uint64) recording.HostValues {
	h := hostValues(nil, 100, 0, 50)
	for _, f := range []struct {
		m recording.HostMetric
		v int64
	}{{recording.HostPressureCPU, cpu}, {recording.HostPressureIO, io}, {recording.HostPressureMemory, mem}, {recording.HostTasks, tasks}} {
		if f.v >= 0 {
			h.Set(f.m, uint64(f.v))
		}
	}
	if uptime != 0 {
		h.Set(recording.HostUptimeMs, uptime)
	}
	return h
}

// systemFile 建立三次連線的記錄檔. 第一次連線開機時間為 10 秒起, 每筆取樣自成一個區塊; 第二次
// 連線的遠端程式沒有開機時間; 第三次連線開機時間為 500 秒起, 三筆取樣同屬一個區塊.
func systemFile(t *testing.T) *recording.Writer {
	w := newCPURec(t)
	step := func(rel float64, h recording.HostValues) {
		addHost(t, w, rel, h)
		flush(t, w)
	}
	step(0, sysValues(-1, -1, -1, 100, 10_000))
	step(0.2, sysValues(10, 0, 5, 101, 10_200))
	step(0.4, sysValues(30, 5, 5, 102, 10_400))
	step(0.6, sysValues(100, 0, 5, 101, 10_600))
	w.AddDisconnect(twall+sec, "lost")
	w.BeginConnection(twall+2*sec, ts0+2)
	step(2, sysValues(-1, -1, -1, 50, 0))
	step(2.2, sysValues(1, 1, 1, 50, 0))
	w.AddDisconnect(twall+3*sec, "lost")
	w.BeginConnection(twall+4*sec, ts0+4)
	addHost(t, w, 4, sysValues(-1, -1, -1, 60, 500_000))
	addHost(t, w, 4.2, sysValues(2, 2, 2, 60, 500_200))
	addHost(t, w, 4.4, sysValues(3, 3, 3, 61, 500_400))
	flush(t, w)
	return w
}

func TestQuerySystem(t *testing.T) {
	w := systemFile(t)
	q := func(from, to int64, width int) *Result {
		t.Helper()
		r, err := QueryRange(context.Background(), []string{w.Path()}, Query{From: from, To: to, Width: width, Readings: true})
		if err != nil {
			t.Fatal(err)
		}
		return r
	}
	nn := math.NaN()
	same := func(name string, got Values, want ...float64) {
		t.Helper()
		if len(got) != len(want) {
			t.Fatalf("%s = %v, want %v", name, got, want)
		}
		for i := range want {
			if math.IsNaN(want[i]) != nan(got[i]) || (!math.IsNaN(want[i]) && math.Abs(got[i]-want[i]) > 1e-9) {
				t.Fatalf("%s = %v, want %v", name, got, want)
			}
		}
	}

	all := q(twall, twall+5*sec, 100)
	same("cpu", all.System.PressureCPU.Avg, nn, 10, 30, 100, nn, 1, nn, 2, 3)
	same("io", all.System.PressureIO.Avg, nn, 0, 5, 0, nn, 1, nn, 2, 3)
	same("memory", all.System.PressureMemory.Avg, nn, 5, 5, 5, nn, 1, nn, 2, 3)
	r := all.Readings
	same("readings cpu", r.PressureCPU, nn, 10, 30, 100, nn, 1, nn, 2, 3)
	same("tasks", r.Tasks, 100, 101, 102, 101, 50, 50, 60, 60, 61)
	same("uptime", r.Uptime, 10, 10.2, 10.4, 10.6, nn, nn, 500, 500.2, 500.4)

	// 範圍起點位於連線中段時, 以所在區塊的錨點計算.
	same("uptime mid", q(twall+400_000, twall+600_000, 100).Readings.Uptime, 10.4, 10.6)
	same("uptime later", q(twall+4_400_000, twall+5*sec, 100).Readings.Uptime, 500.4)
	same("uptime without anchor", q(twall+2_200_000, twall+2_500_000, 100).Readings.Uptime, nn)

	// 降採樣時壓力曲線有最小值與最大值, 讀數取平均.
	binned := q(twall, twall+sec-1, 1)
	if c := binned.System.PressureCPU; c.Min[0] != 10 || c.Max[0] != 100 || math.Abs(c.Avg[0]-140.0/3) > 1e-9 {
		t.Fatalf("binned cpu %+v", c)
	}
	same("binned uptime", binned.Readings.Uptime, 10.3)
}

// 尚未存檔的記錄於存檔後成為一個區塊, 查詢時以其中的錨點展開, 不沿用已存檔區塊的錨點.
func TestQuerySystemPending(t *testing.T) {
	w := newCPURec(t)
	addHost(t, w, 0, sysValues(-1, -1, -1, 1, 7_000))
	flush(t, w)
	rec := func(rel float64, uptime uint64) recording.Record {
		return recording.Record{Kind: recording.KindSample, Time: twall + int64(rel*1e6), IntervalMS: 200, Host: sysValues(2, 2, 2, 2, uptime)}
	}
	pending := []Pending{{Path: w.Path(), Records: []recording.Record{
		rec(0.4, 7_400), rec(0.6, 0),
		{Kind: recording.KindDisconnect, Time: twall + sec},
		rec(2, 900_000), rec(2.2, 0),
	}}}
	r, err := QueryRangePending(context.Background(), []string{w.Path()}, pending, Query{From: twall + 500_000, To: twall + 3*sec, Width: 100, Readings: true})
	if err != nil {
		t.Fatal(err)
	}
	if got := r.Readings.Uptime; !reflect.DeepEqual(got, Values{7.6, 900, 900.2}) {
		t.Fatalf("uptime %v", got)
	}
	// 展開於副本進行, 呼叫端的記錄維持只有錨點.
	if _, ok := pending[0].Records[1].Host.Value(recording.HostUptimeMs); ok {
		t.Fatal("pending records modified")
	}
	// 尚未存檔的區塊沒有錨點時無值.
	pending[0].Records = []recording.Record{rec(0.4, 0)}
	r, _ = QueryRangePending(context.Background(), []string{w.Path()}, pending, Query{From: twall + 300_000, To: twall + sec, Width: 100, Readings: true})
	if got := r.Readings.Uptime; len(got) != 1 || !nan(got[0]) {
		t.Fatalf("pending without anchor %v", got)
	}
}

func TestSampleAtSystem(t *testing.T) {
	w := systemFile(t)
	at := func(tm int64) *SystemReading {
		t.Helper()
		r, err := SampleAt(w.Path(), tm)
		if err != nil || r == nil {
			t.Fatalf("SampleAt(%d) = %v %v", tm, r, err)
		}
		return r.System
	}
	f := func(p *float64) any {
		if p == nil {
			return nil
		}
		return *p
	}
	if s := at(twall + 400_000); f(s.Uptime) != 10.4 || intOf(s.PressureCPU) != 30 || intOf(s.PressureIO) != 5 || *s.Tasks != 102 {
		t.Fatalf("mid connection %+v", s)
	}
	if s := at(twall); f(s.Uptime) != 10.0 || s.PressureCPU != nil {
		t.Fatalf("anchor sample %+v", s)
	}
	if s := at(twall + 2_200_000); s.Uptime != nil || intOf(s.PressureMemory) != 1 {
		t.Fatalf("connection without anchor %+v", s)
	}
	if s := at(twall + 4_400_000); f(s.Uptime) != 500.4 {
		t.Fatalf("after reconnecting %+v", s)
	}
}

func TestMaximaSystem(t *testing.T) {
	w := systemFile(t)
	m, err := Maxima(w.Path())
	if err != nil {
		t.Fatal(err)
	}
	ts := func(rel float64) int64 { return twall + int64(rel*1e6) }
	want := &SystemMaxima{
		PressureCPU:    &FieldMax{Value: 100, Runs: [][2]int64{{ts(0.6), ts(0.6)}}},
		PressureIO:     &FieldMax{Value: 5, Runs: [][2]int64{{ts(0.4), ts(0.4)}}},
		PressureMemory: &FieldMax{Value: 5, Runs: [][2]int64{{ts(0.2), ts(0.6)}}},
		Load:           &FieldMax{Value: 0.5, Runs: [][2]int64{{ts(0), ts(0.6)}, {ts(2), ts(2.2)}, {ts(4), ts(4.4)}}},
		Tasks:          &FieldMax{Value: 102, Runs: [][2]int64{{ts(0.4), ts(0.4)}}},
	}
	if !reflect.DeepEqual(m.System, want) {
		t.Fatalf("system %+v", m.System)
	}
	if m.Memory == nil || m.Memory.Mem == nil {
		t.Fatalf("memory %+v", m.Memory)
	}

	// 協定版本 1 的記錄檔沒有系統.
	old := newRec(t, t.TempDir(), "a@b", 0, 0)
	add(old, 0, 1000, 5, 0)
	flush(t, old)
	if m, _ := Maxima(old.Path()); m.System != nil || m.Memory != nil {
		t.Fatalf("protocol 1 %+v", m)
	}
}
