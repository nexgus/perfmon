package protocol

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func mustJSON(t *testing.T, v any) string {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	return string(b)
}

func TestDevicesEmptyGPUs(t *testing.T) {
	got := mustJSON(t, Devices{Type: TypeDevices, Protocol: Version, Version: "0.1.0", Hostname: "h", GPUs: []Device{}})
	want := `{"type":"devices","protocol":2,"version":"0.1.0","hostname":"h","gpus":[]}`
	if got != want {
		t.Errorf("got %s\nwant %s", got, want)
	}
}

func TestDeviceOmitsMissingFields(t *testing.T) {
	clock := 1650
	got := mustJSON(t, Device{ID: 2, Vendor: VendorIntel, Name: "x", ClockGPUMax: &clock, PCIVendor: "8086"})
	want := `{"id":2,"vendor":"intel","name":"x","clock_gpu_max":1650,"pci_vendor":"8086","pci_device":"","pci_subsys_vendor":"","pci_subsys_device":""}`
	if got != want {
		t.Errorf("got %s\nwant %s", got, want)
	}
}

func TestDeviceGPM(t *testing.T) {
	got := mustJSON(t, Device{ID: 0, Vendor: VendorNVIDIA, Name: "H100", GPM: true})
	want := `{"id":0,"vendor":"nvidia","name":"H100","gpm":true,"pci_vendor":"","pci_device":"","pci_subsys_vendor":"","pci_subsys_device":""}`
	if got != want {
		t.Errorf("got %s\nwant %s", got, want)
	}
	var d Device
	if err := json.Unmarshal([]byte(`{"id":1,"vendor":"nvidia","name":"x"}`), &d); err != nil || d.GPM {
		t.Errorf("device without gpm: GPM = %v, err %v", d.GPM, err)
	}
}

func TestSampleGPMFields(t *testing.T) {
	a, b, c := 12, 34, 5
	got := mustJSON(t, GPUSample{ID: 0, SMUtil: &a, SMOccupancy: &b, TensorUtil: &c})
	want := `{"id":0,"sm_util":12,"sm_occupancy":34,"tensor_util":5}`
	if got != want {
		t.Errorf("got %s\nwant %s", got, want)
	}
	if got := mustJSON(t, GPUSample{ID: 1}); got != `{"id":1}` {
		t.Errorf("missing GPM fields not omitted: %s", got)
	}
}

func TestSampleProcsNilVersusEmpty(t *testing.T) {
	zero := 0
	s := Sample{Type: TypeSample, TS: 1730700000.123, GPUs: []GPUSample{
		{ID: 0, Util: &zero},
		{ID: 1, GPUProcs: []Process{}},
	}}
	got := mustJSON(t, s)
	want := `{"type":"sample","ts":1730700000.123,"gpus":[{"id":0,"util":0},{"id":1,"gpu_procs":[]}]}`
	if got != want {
		t.Errorf("got %s\nwant %s", got, want)
	}
}

func TestProcessRawCounters(t *testing.T) {
	mem := uint64(4194304)
	p := Process{PID: 7, User: "alice", Mem: &mem, Cmd: "glxgears",
		Engines: map[string]uint64{"render": 10, "copy": 0}, EngineCapacity: map[string]uint64{"video": 2}}
	got := mustJSON(t, p)
	want := `{"pid":7,"user":"alice","mem":4194304,"cmd":"glxgears","engines":{"copy":0,"render":10},"engine_capacity":{"video":2}}`
	if got != want {
		t.Errorf("got %s\nwant %s", got, want)
	}
}

func TestTimestamp(t *testing.T) {
	cases := map[Timestamp]string{
		1730700000.123: "1730700000.123",
		1730700000:     "1730700000.000",
		1730700000.1:   "1730700000.100",
	}
	for ts, want := range cases {
		if got := mustJSON(t, ts); got != want {
			t.Errorf("Timestamp(%v) = %s, want %s", float64(ts), got, want)
		}
	}
	tm := time.UnixMilli(1730700000123)
	if got := NewTimestamp(tm); got.Time() != tm {
		t.Errorf("round trip: got %v, want %v", got.Time(), tm)
	}
	var back Error
	if err := json.Unmarshal([]byte(`{"type":"error","ts":1730700000.123,"msg":"m"}`), &back); err != nil {
		t.Fatal(err)
	}
	if back.TS.Time() != tm {
		t.Errorf("decoded ts = %v, want %v", back.TS.Time(), tm)
	}
}

func TestAckAndErrorAndPong(t *testing.T) {
	ms := 500
	cases := []struct {
		v    any
		want string
	}{
		{Ack{Type: TypeAck, Cmd: CmdSetInterval, Ms: &ms}, `{"type":"ack","cmd":"set_interval","ms":500}`},
		{Ack{Type: TypeAck, Cmd: CmdSetFields, Fields: []string{}}, `{"type":"ack","cmd":"set_fields","fields":[]}`},
		{Error{Type: TypeError, TS: 1730700000.123, Msg: "nvml timeout"}, `{"type":"error","ts":1730700000.123,"msg":"nvml timeout"}`},
		{Pong{Type: TypePong}, `{"type":"pong"}`},
	}
	for _, c := range cases {
		if got := mustJSON(t, c.v); got != c.want {
			t.Errorf("got %s\nwant %s", got, c.want)
		}
	}
}

func TestCommandEncoding(t *testing.T) {
	ms := 500
	cases := []struct {
		c    Command
		want string
	}{
		{Command{Cmd: CmdSetInterval, Ms: &ms}, `{"cmd":"set_interval","ms":500}`},
		{Command{Cmd: CmdSetInterval}, `{"cmd":"set_interval"}`},
		{Command{Cmd: CmdSetFields, Fields: []string{"util", "mem_used"}}, `{"cmd":"set_fields","fields":["util","mem_used"]}`},
		{Command{Cmd: CmdSetFields}, `{"cmd":"set_fields"}`},
		{Command{Cmd: CmdSampleNow}, `{"cmd":"sample_now"}`},
		{Command{Cmd: CmdPing}, `{"cmd":"ping"}`},
	}
	for _, c := range cases {
		if got := mustJSON(t, c.c); got != c.want {
			t.Errorf("got %s\nwant %s", got, c.want)
		}
	}
}

func TestMessageTypeIgnoresUnknownFields(t *testing.T) {
	typ, err := MessageType([]byte(`{"type":"sample","future":true,"ts":1.5,"gpus":[]}`))
	if err != nil || typ != TypeSample {
		t.Fatalf("MessageType = %q, %v", typ, err)
	}
	if _, err := MessageType([]byte(`not json`)); err == nil {
		t.Error("expected error for invalid JSON")
	}
}

func TestSampleFields(t *testing.T) {
	if strings.Join(SampleFields, ",") != "util,sm_util,sm_occupancy,tensor_util,mem_used,temp,power_w,clock_gpu,clock_mem,fan,enc,dec,gpu_procs,logical_cpus,cpu_temps,memory,load_avg,tasks,pressure,uptime,cpu_procs" {
		t.Errorf("unexpected SampleFields %v", SampleFields)
	}
	if !IsSampleField("gpu_procs") || !IsSampleField("cpu_procs") || !IsSampleField("tasks") || !IsSampleField("pressure") || !IsSampleField("uptime") || !IsSampleField("cpu_temps") || IsSampleField("mhz") || IsSampleField("procs") || IsSampleField("id") || IsSampleField("bogus") {
		t.Error("IsSampleField mismatch")
	}
	if !ValidInterval(200) || !ValidInterval(10000) || ValidInterval(199) || ValidInterval(10001) {
		t.Error("ValidInterval bounds mismatch")
	}
}

func TestHostMembersEncoding(t *testing.T) {
	ppid, ms := 4300, uint64(5234870)
	tasks, cpu, mem := uint64(4609), uint64(123), uint64(0)
	up := Uptime(1047672.5)
	s := Sample{Type: TypeSample, TS: 1730700000.123,
		LogicalCPUs: []LogicalCPU{{ID: 0, Busy: 81235, Total: 912345}},
		Memory:      &Memory{Total: 8, Used: 4, SwapTotal: 2, SwapUsed: 0},
		LoadAvg:     &LoadAvg{0.7, 0.74, 12.1},
		Tasks:       &tasks,
		Pressure:    &Pressure{CPU: &cpu, Memory: &mem},
		Uptime:      &up,
		CPUProcs:    []CPUProcess{{PID: 1, StartTime: 9, PPID: &ppid, User: "alice", Cmd: "x", CPUTimeMs: &ms}, {PID: 2, StartTime: 3}},
		GPUs:        []GPUSample{}}
	want := `{"type":"sample","ts":1730700000.123,` +
		`"logical_cpus":[{"id":0,"busy":81235,"total":912345}],` +
		`"memory":{"total":8,"used":4,"swap_total":2,"swap_used":0},` +
		`"load_avg":[0.70,0.74,12.10],` +
		`"tasks":4609,"pressure":{"cpu":123,"memory":0},"uptime":1047672.50,` +
		`"cpu_procs":[{"pid":1,"start_time":9,"ppid":4300,"user":"alice","cmd":"x","cpu_time_ms":5234870},{"pid":2,"start_time":3}],` +
		`"gpus":[]}`
	if got := mustJSON(t, s); got != want {
		t.Errorf("got %s\nwant %s", got, want)
	}
	if got := mustJSON(t, Sample{Type: TypeSample, TS: 1, GPUs: []GPUSample{}}); got != `{"type":"sample","ts":1.000,"gpus":[]}` {
		t.Errorf("empty host members not omitted: %s", got)
	}
	if got := mustJSON(t, Sample{Type: TypeSample, TS: 1, CPUProcs: []CPUProcess{}, GPUs: []GPUSample{}}); got != `{"type":"sample","ts":1.000,"cpu_procs":[],"gpus":[]}` {
		t.Errorf("empty cpu_procs: %s", got)
	}
	// 浮點誤差不得出現在輸出中.
	if got := mustJSON(t, LoadAvg{0.1 + 0.2, 0.7, 0.29}); got != "[0.30,0.70,0.29]" {
		t.Errorf("load_avg %s", got)
	}
}

func TestDevicesCPUs(t *testing.T) {
	d := Devices{Type: TypeDevices, Protocol: Version, Version: "0.1.0", Hostname: "h",
		CPUs: []CPU{{ID: 0, Name: "X", LogicalCPUs: []int{0, 1}, PCores: []int{0}, ECores: []int{1}}}, GPUs: []Device{}}
	want := `{"type":"devices","protocol":2,"version":"0.1.0","hostname":"h",` +
		`"cpus":[{"id":0,"name":"X","logical_cpus":[0,1],"p_cores":[0],"e_cores":[1]}],"gpus":[]}`
	if got := mustJSON(t, d); got != want {
		t.Errorf("got %s\nwant %s", got, want)
	}
	d.CPUs = nil
	if strings.Contains(mustJSON(t, d), `"cpus"`) {
		t.Error("nil cpus encoded")
	}
	d.CPUs = []CPU{{ID: 1, LogicalCPUs: []int{2}, Temp: true}}
	if got := mustJSON(t, d); !strings.Contains(got, `"cpus":[{"id":1,"logical_cpus":[2],"temp":true}]`) {
		t.Errorf("temp source: %s", got)
	}
}

// TestCPUTempAndClockEncoding 確認時脈與溫度取不到時自訊息中省略, 取得時依協定的名稱輸出.
func TestCPUTempAndClockEncoding(t *testing.T) {
	mhz := 3401
	s := Sample{Type: TypeSample, TS: 1,
		LogicalCPUs: []LogicalCPU{{ID: 0, Busy: 1, Total: 2, MHz: &mhz}, {ID: 1, Busy: 3, Total: 4}},
		CPUTemps:    []CPUTemp{{ID: 0, Temp: 46}},
		GPUs:        []GPUSample{}}
	want := `{"type":"sample","ts":1.000,` +
		`"logical_cpus":[{"id":0,"busy":1,"total":2,"mhz":3401},{"id":1,"busy":3,"total":4}],` +
		`"cpu_temps":[{"id":0,"temp":46}],"gpus":[]}`
	if got := mustJSON(t, s); got != want {
		t.Errorf("got %s\nwant %s", got, want)
	}
	var back Sample
	if err := json.Unmarshal([]byte(want), &back); err != nil {
		t.Fatal(err)
	}
	if back.LogicalCPUs[0].MHz == nil || *back.LogicalCPUs[0].MHz != 3401 || back.LogicalCPUs[1].MHz != nil ||
		len(back.CPUTemps) != 1 || back.CPUTemps[0] != (CPUTemp{ID: 0, Temp: 46}) {
		t.Errorf("decoded %+v", back)
	}
}

func TestGPUSampleDecodeLegacyProcs(t *testing.T) {
	cases := []struct {
		in   string
		nil_ bool
		n    int
	}{
		{`{"id":0,"gpu_procs":[{"pid":1}]}`, false, 1},
		{`{"id":0,"procs":[{"pid":1},{"pid":2}]}`, false, 2},
		{`{"id":0,"procs":[]}`, false, 0},
		{`{"id":0,"gpu_procs":[{"pid":9}],"procs":[{"pid":1},{"pid":2}]}`, false, 1},
		{`{"id":0,"util":3}`, true, 0},
	}
	for _, c := range cases {
		var g GPUSample
		if err := json.Unmarshal([]byte(c.in), &g); err != nil {
			t.Fatalf("%s: %v", c.in, err)
		}
		if (g.GPUProcs == nil) != c.nil_ || len(g.GPUProcs) != c.n {
			t.Errorf("%s -> %+v", c.in, g.GPUProcs)
		}
	}
	var s Sample
	in := `{"type":"sample","ts":1.5,"gpus":[{"id":2,"util":7,"procs":[{"pid":4,"cmd":"a"}]}]}`
	if err := json.Unmarshal([]byte(in), &s); err != nil || len(s.GPUs) != 1 || *s.GPUs[0].Util != 7 ||
		s.GPUs[0].ID != 2 || s.GPUs[0].GPUProcs[0].PID != 4 || s.GPUs[0].GPUProcs[0].Cmd != "a" {
		t.Errorf("decoded %+v, %v", s, err)
	}
	if got := mustJSON(t, GPUSample{ID: 1, GPUProcs: []Process{}}); got != `{"id":1,"gpu_procs":[]}` {
		t.Errorf("encoding must use gpu_procs: %s", got)
	}
}
