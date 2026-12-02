package monitor

import (
	"context"
	"encoding/json"
	"reflect"
	"testing"

	"perfmon/internal/history"
	"perfmon/internal/protocol"
	"perfmon/internal/recording"
)

// cpuDevices 回傳協定版本 2 的 devices 訊息, 含 GPU ids 與兩顆實體 CPU; cpus[i] 為第 i 顆
// 實體 CPU 的邏輯 CPU.
func cpuDevices(cpus [][]int, ids ...int) protocol.Devices {
	d := nvidiaDevices(ids...)
	for i, l := range cpus {
		d.CPUs = append(d.CPUs, protocol.CPU{ID: i, Name: "CPU", LogicalCPUs: l})
	}
	return d
}

func u64p(v uint64) *uint64 { return &v }

// cpuSample 回傳含邏輯 CPU 累計值 (以全域編號為鍵, 值為 busy 與 total), 記憶體, 平均負載與
// CPU 程序列表的 sample 訊息.
func cpuSample(ts float64, logical map[int][2]uint64, procs []protocol.CPUProcess, gpus ...protocol.GPUSample) protocol.Sample {
	s := protocol.Sample{Type: "sample", TS: protocol.Timestamp(ts), GPUs: gpus,
		Memory:  &protocol.Memory{Total: 1000, Used: 333, SwapTotal: 0, SwapUsed: 0},
		LoadAvg: &protocol.LoadAvg{0.91, 1.5, 0}, CPUProcs: procs}
	if s.GPUs == nil {
		s.GPUs = []protocol.GPUSample{}
	}
	for id := 0; id < 8; id++ {
		if v, ok := logical[id]; ok {
			s.LogicalCPUs = append(s.LogicalCPUs, protocol.LogicalCPU{ID: id, Busy: v[0], Total: v[1]})
		}
	}
	return s
}

func intOrNil(p *int) any {
	if p == nil {
		return nil
	}
	return *p
}

func TestLiveCPU(t *testing.T) {
	e := newEnv(t, testTiming())
	id := e.addHost("alice", "cpu01")
	ls := newLinks()
	e.dialer.set(okDialer(ls, "alice", cpuDevices([][]int{{0, 2}, {1, 3}}, 0)))
	t0 := e.clock.now().UnixMicro()
	e.m.Connect(id)
	l := ls.next(t)
	e.waitState(id, StateConnected)

	gpu := protocol.GPUSample{ID: 0, Util: ip(9), GPUProcs: []protocol.Process{
		{PID: 5, User: "bob", Cmd: "train", Util: ip(70), Mem: u64p(100)},
		{PID: 77, User: "carol", Cmd: "hidden", Util: ip(3)},
	}}
	procs := func(cpu5 uint64) []protocol.CPUProcess {
		return []protocol.CPUProcess{
			{PID: 1, StartTime: 10, User: "root", Cmd: "init", CPUTimeMs: u64p(100), Mem: u64p(10)},
			{PID: 5, StartTime: 50, User: "bob", Cmd: "train", CPUTimeMs: u64p(cpu5), Mem: u64p(4096)},
		}
	}
	l.send(cpuSample(1000, map[int][2]uint64{0: {0, 0}, 1: {0, 0}, 2: {0, 0}}, procs(1000), gpu))
	e.waitLiveTime(id, t0)
	lv, _ := e.m.Live(id)
	if len(lv.CPUs) != 2 || lv.CPUs[0].Util != nil || lv.CPUs[0].Logical[0] != nil || lv.Memory == nil {
		t.Fatalf("first sample has no utilization: %+v", lv.HostReading)
	}
	if p := lv.Processes; len(p) != 3 || p[1].CPUUtil != nil {
		t.Fatalf("first sample processes %+v", p)
	}

	// 邏輯 CPU 0 與 2 的使用率為 30% 與 41%, 邏輯 CPU 1 本筆缺, 邏輯 CPU 3 上一筆缺.
	l.send(cpuSample(1000.2, map[int][2]uint64{0: {30, 100}, 2: {41, 100}, 3: {5, 10}}, procs(1140), gpu))
	t1 := t0 + 200_000
	e.waitLiveTime(id, t1)
	lv, _ = e.m.Live(id)
	b, _ := json.Marshal(lv.HostReading)
	want := `{"cpus":[{"id":0,"util":36,"logical":[30,41]},{"id":1,"util":null,"logical":[null,null]}],` +
		`"memory":{"total":1000,"used":333,"shared":null,"compressed":null,"buffers":null,"cache":null,"swap_total":0,"swap_used":0,"percent":33,"swap_percent":null},"load_avg":[0.91,1.5,0]}`
	if string(b) != want {
		t.Fatalf("readings %s\nwant     %s", b, want)
	}
	p := lv.Processes
	if len(p) != 3 || p[0].PID != 1 || intOrNil(p[0].CPUUtil) != 0 || p[1].PID != 5 || intOrNil(p[1].CPUUtil) != 70 ||
		*p[1].CPUMem != 4096 || *p[1].GPUUtil != 70 || p[1].GPUs[0].GPU != 0 {
		t.Fatalf("processes %+v", p)
	}
	if g := p[2]; g.PID != 77 || g.StartTime != nil || g.CPUUtil != nil || g.CPUMem != nil || g.User != "carol" || *g.GPUUtil != 3 {
		t.Fatalf("GPU-only process %+v", g)
	}

	// 監看畫面的曲線查詢合併尚未存檔的取樣, 數值與讀數相同.
	res, err := e.m.Query(context.Background(), id, history.Query{From: t0, To: t1, Width: 100, LogicalCPUs: []int{2}})
	if err != nil {
		t.Fatal(err)
	}
	if len(res.CPUs) != 2 || res.CPUs[0].Util.Avg[1] != 36 || res.LogicalCPUs[2].Avg[1] != 41 || res.Memory.RAM.Avg[1] != 33 {
		t.Fatalf("query %+v", res)
	}

	// 歷史畫面讀取同一時刻, 讀數與程序的 CPU 使用率與監看畫面相同.
	path := e.status(id).Recording
	e.m.Disconnect(id)
	s, err := history.SampleAt(path, t1)
	if err != nil || s == nil {
		t.Fatal(err)
	}
	if hb, _ := json.Marshal(s.HostReading); string(hb) != want {
		t.Fatalf("history readings %s", hb)
	}
	hp, err := history.ProcessesAt(path, t1)
	if err != nil || hp == nil || !reflect.DeepEqual(hp.Processes, lv.Processes) {
		a, _ := json.Marshal(hp)
		b, _ := json.Marshal(lv.Processes)
		t.Fatalf("history processes %s\nlive %s", a, b)
	}
	_, recs := readAll(t, path)
	if got := kinds(recs); !reflect.DeepEqual(got, []recording.Kind{kS, kP, recording.KindCPUProcs, kS, recording.KindCPUProcs}) {
		t.Fatalf("records %v", got)
	}
	if !reflect.DeepEqual(recs[3].Host.LogicalUtil, []int32{30, -1, 41, -1}) {
		t.Fatalf("recorded logical util %v", recs[3].Host.LogicalUtil)
	}
}

// TestLiveProtocol1 確認協定版本 1 的遠端程式沒有 CPU 與記憶體的讀數, 程序卡片的 CPU 組無值.
func TestLiveProtocol1(t *testing.T) {
	e := newEnv(t, testTiming())
	id := e.addHost("alice", "gpu01")
	ls := newLinks()
	dev := nvidiaDevices(0)
	dev.Protocol = 1
	e.dialer.set(okDialerProto(ls, "alice", dev, 1))
	t0 := e.clock.now().UnixMicro()
	e.m.Connect(id)
	l := ls.next(t)
	e.waitState(id, StateConnected)
	l.sendLine(`{"type":"sample","ts":1000,"gpus":[{"id":0,"util":5,"procs":[{"pid":4,"user":"u","cmd":"c","util":2}]}]}`)
	e.waitLiveTime(id, t0)
	lv, _ := e.m.Live(id)
	if b, _ := json.Marshal(lv.HostReading); string(b) != `{"cpus":[],"memory":null,"load_avg":null}` {
		t.Fatalf("readings %s", b)
	}
	if p := lv.Processes; len(p) != 1 || p[0].PID != 4 || p[0].StartTime != nil || p[0].CPUUtil != nil || *p[0].GPUUtil != 2 || p[0].Cmd != "c" {
		t.Fatalf("processes %+v", p)
	}
	res, err := e.m.Query(context.Background(), id, history.Query{From: t0, To: t0 + 1, Width: 10})
	if err != nil || len(res.CPUs) != 0 || res.Memory != nil {
		t.Fatalf("query %+v %v", res, err)
	}
}

// TestRecordingWithoutGPU 確認沒有 GPU 而有 CPU 與記憶體的主機照常建立記錄檔.
func TestRecordingWithoutGPU(t *testing.T) {
	e := newEnv(t, testTiming())
	id := e.addHost("alice", "cpu01")
	ls := newLinks()
	e.dialer.set(okDialer(ls, "alice", cpuDevices([][]int{{0}})))
	t0 := e.clock.now().UnixMicro()
	e.m.Connect(id)
	l := ls.next(t)
	e.waitState(id, StateConnected)
	l.send(cpuSample(1000, map[int][2]uint64{0: {0, 0}}, nil))
	l.send(cpuSample(1001, map[int][2]uint64{0: {10, 20}}, nil))
	e.waitLiveTime(id, t0+1_000_000)
	path := e.status(id).Recording
	if path == "" {
		t.Fatal("no recording")
	}
	res, err := e.m.Query(context.Background(), id, history.Query{From: t0, To: t0 + 1_000_000, Width: 10})
	if err != nil || len(res.CPUs) != 1 || res.CPUs[0].Util.Avg[1] != 50 {
		t.Fatalf("query %+v %v", res, err)
	}
	e.m.Disconnect(id)
	if _, recs := readAll(t, path); len(recs) != 2 {
		t.Fatalf("records %v", kinds(recs))
	}
}

// TestRecordingNewFileOnCPUChange 確認自動重新連線後邏輯 CPU 的數目或其所屬的實體 CPU 改變時
// 另開新檔, 組成相同時接續原記錄檔.
func TestRecordingNewFileOnCPUChange(t *testing.T) {
	base := [][]int{{0, 1}, {2, 3}}
	cases := []struct {
		name string
		cpus [][]int
		same bool
	}{
		{"same", [][]int{{0, 1}, {2, 3}}, true},
		{"fewer logical CPUs", [][]int{{0, 1}, {2}}, false},
		{"moved logical CPU", [][]int{{0, 1, 2}, {3}}, false},
		{"fewer physical CPUs", [][]int{{0, 1, 2, 3}}, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			e := newEnv(t, testTiming())
			id := e.addHost("alice", "cpu01")
			ls := newLinks()
			devs := []protocol.Devices{cpuDevices(base, 0), cpuDevices(tc.cpus, 0)}
			e.dialer.set(func(ctx context.Context, n int, tg Target, a Auth) (Link, error) {
				return okDialer(ls, "alice", devs[min(n, 2)-1])(ctx, n, tg, a)
			})
			t0 := e.clock.now().UnixMicro()
			e.m.Connect(id)
			l := ls.next(t)
			e.waitState(id, StateConnected)
			l.send(cpuSample(1000, nil, nil, protocol.GPUSample{ID: 0}))
			e.waitLiveTime(id, t0)
			first := e.status(id).Recording
			l.die(nil)
			l2 := ls.next(t)
			e.waitState(id, StateConnected)
			t1 := t0 + 20_000_000
			e.clock.set(t1)
			l2.send(cpuSample(3, nil, nil, protocol.GPUSample{ID: 0}))
			e.waitLiveTime(id, t1)
			second := e.status(id).Recording
			e.m.Disconnect(id)
			if (second == first) != tc.same || second == "" {
				t.Fatalf("first %q second %q", first, second)
			}
		})
	}
}
