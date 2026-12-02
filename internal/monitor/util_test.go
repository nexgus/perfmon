package monitor

import (
	"testing"

	"perfmon/internal/protocol"
	"perfmon/internal/recording"
)

func proc(pid int, engines map[string]uint64) protocol.Process {
	return protocol.Process{PID: pid, Engines: engines}
}

func TestUtilTrackerEngines(t *testing.T) {
	u := newUtilTracker()
	first := u.update(100, []protocol.GPUSample{{ID: 0, GPUProcs: []protocol.Process{
		proc(1, map[string]uint64{"render": 0, "video": 0}),
		proc(2, map[string]uint64{"render": 1000}),
	}}})
	if len(first.gpu) != 0 || len(first.proc) != 0 {
		t.Fatalf("first sample %+v", first)
	}
	// 0.5 秒內程序 1 的 render 忙碌 0.15 秒, video 0.1 秒; 程序 2 的 render 忙碌 0.2 秒.
	r := u.update(100.5, []protocol.GPUSample{{ID: 0, GPUProcs: []protocol.Process{
		proc(1, map[string]uint64{"render": 150_000_000, "video": 100_000_000}),
		proc(2, map[string]uint64{"render": 200_001_000}),
		proc(3, map[string]uint64{"render": 999_000_000}),
	}}})
	if r.gpu[0] != 70 {
		t.Fatalf("GPU utilization %d, want 70 (busiest engine)", r.gpu[0])
	}
	if r.proc[procKey{0, 1}] != 30 || r.proc[procKey{0, 2}] != 40 {
		t.Fatalf("process utilization %+v", r.proc)
	}
	if _, ok := r.proc[procKey{0, 3}]; ok {
		t.Fatal("a new process has no previous sample")
	}
	// 累計值減少 (計數器重設) 的引擎不計入, 上限為 100.
	r = u.update(101.5, []protocol.GPUSample{{ID: 0, GPUProcs: []protocol.Process{
		proc(1, map[string]uint64{"render": 0}),
		proc(3, map[string]uint64{"render": 3_000_000_000}),
	}}})
	if r.gpu[0] != 100 || r.proc[procKey{0, 3}] != 100 {
		t.Fatalf("clamped %+v", r)
	}
	if _, ok := r.proc[procKey{0, 1}]; ok {
		t.Fatal("reset counter counted")
	}
}

func TestUtilTrackerCapacityAndCycles(t *testing.T) {
	u := newUtilTracker()
	cap2 := map[string]uint64{"compute": 2}
	u.update(0, []protocol.GPUSample{
		{ID: 0, GPUProcs: []protocol.Process{{PID: 1, Engines: map[string]uint64{"compute": 0}, EngineCapacity: cap2}}},
		{ID: 1, GPUProcs: []protocol.Process{{PID: 1, Cycles: map[string]uint64{"rcs": 100}, TotalCycles: map[string]uint64{"rcs": 1000}}}},
		{ID: 2, GPUProcs: []protocol.Process{}},
	})
	r := u.update(1, []protocol.GPUSample{
		{ID: 0, GPUProcs: []protocol.Process{{PID: 1, Engines: map[string]uint64{"compute": 1_000_000_000}, EngineCapacity: cap2}}},
		{ID: 1, GPUProcs: []protocol.Process{{PID: 1, Cycles: map[string]uint64{"rcs": 400}, TotalCycles: map[string]uint64{"rcs": 2000}}}},
		{ID: 2, GPUProcs: []protocol.Process{}},
		{ID: 3},
	})
	if r.gpu[0] != 50 {
		t.Fatalf("capacity 2: %d, want 50", r.gpu[0])
	}
	if r.gpu[1] != 30 {
		t.Fatalf("xe cycles: %d, want 30", r.gpu[1])
	}
	if v, ok := r.gpu[2]; !ok || v != 0 {
		t.Fatalf("GPU without own processes: %d %v, want 0", v, ok)
	}
	if _, ok := r.gpu[3]; ok {
		t.Fatal("GPU without a process list must stay unknown")
	}
}

func TestCPUTrackerSystem(t *testing.T) {
	c := newCPUTracker()
	var topo recording.Topology
	smp := func(ts float64, cpu, io, mem *uint64) *protocol.Sample {
		s := &protocol.Sample{TS: protocol.Timestamp(ts)}
		if cpu != nil || io != nil || mem != nil {
			s.Pressure = &protocol.Pressure{CPU: cpu, IO: io, Memory: mem}
		}
		return s
	}
	type want struct{ cpu, io, mem any }
	check := func(step string, h recording.HostValues, w want) {
		t.Helper()
		got := want{}
		for i, m := range []recording.HostMetric{recording.HostPressureCPU, recording.HostPressureIO, recording.HostPressureMemory} {
			var x any
			if v, ok := h.Value(m); ok {
				x = int(v)
			}
			switch i {
			case 0:
				got.cpu = x
			case 1:
				got.io = x
			default:
				got.mem = x
			}
		}
		if got != w {
			t.Errorf("%s: pressure %+v, want %+v", step, got, w)
		}
	}
	// 每次連線的第一筆沒有數值.
	check("first", c.hostValues(topo, smp(100, u64p(0), u64p(0), nil)), want{nil, nil, nil})
	// 0.2 秒內 CPU 停滯 0.1 秒為 50%, I/O 停滯 0.3 秒超過 100 取 100; 上一筆沒有記憶體壓力.
	check("second", c.hostValues(topo, smp(100.2, u64p(100_000), u64p(300_000), u64p(5))), want{50, 100, nil})
	// 累計值變小時沒有數值, 差值為 0 時為 0%; 0.0003 / 0.2 = 0.15% 四捨五入為 0.
	check("decrease", c.hostValues(topo, smp(100.4, u64p(50_000), u64p(300_000), u64p(305))), want{nil, 0, 0})
	// ts 的差值不大於 0 時沒有數值.
	check("same ts", c.hostValues(topo, smp(100.4, u64p(60_000), u64p(300_001), u64p(400))), want{nil, nil, nil})
	check("earlier ts", c.hostValues(topo, smp(100.3, u64p(70_000), u64p(300_002), u64p(500))), want{nil, nil, nil})
	// 本筆缺少某資源時該項沒有數值, 下一筆亦因上一筆缺少而沒有數值.
	check("missing", c.hostValues(topo, smp(100.5, u64p(70_000), nil, u64p(500))), want{0, nil, 0})
	check("after missing", c.hostValues(topo, smp(100.6, u64p(71_000), u64p(1), u64p(1500))), want{1, nil, 1})
	check("no pressure", c.hostValues(topo, smp(100.8, nil, nil, nil)), want{nil, nil, nil})
	check("after none", c.hostValues(topo, smp(101, u64p(72_000), u64p(1), u64p(1500))), want{nil, nil, nil})

	// 程序與執行緒總數與開機時間每筆皆照原值轉入.
	s := smp(102, nil, nil, nil)
	s.Tasks = u64p(4609)
	u := protocol.Uptime(1047672.53)
	s.Uptime = &u
	h := c.hostValues(topo, s)
	if v, ok := h.Value(recording.HostTasks); !ok || v != 4609 {
		t.Errorf("tasks %d %v", v, ok)
	}
	if v, ok := h.Value(recording.HostUptimeMs); !ok || v != 1047672530 {
		t.Errorf("uptime %d %v", v, ok)
	}
}
