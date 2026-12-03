package host

import (
	"encoding/binary"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"testing"

	"perfmon/internal/protocol"
)

func write(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestParseStat(t *testing.T) {
	in := "cpu  100 0 0 0 0 0 0 0 0 0\n" +
		"cpu0 10 20 30 40 50 60 70 80 90 100\n" +
		"cpu3 1 2 3 4\n" +
		"intr 1 2 3\n" +
		"cpu1 x 2 3\n"
	got := parseStat([]byte(in))
	want := []protocol.LogicalCPU{
		// total = 10+20+30+40+50+60+70+80 = 360, guest 不計入.
		{ID: 0, Busy: 360 - 40 - 50, Total: 360},
		// 欄位不足八欄時缺的以 0 計.
		{ID: 3, Busy: 6, Total: 10},
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got %+v, want %+v", got, want)
	}
}

func TestParseMeminfo(t *testing.T) {
	const kb = 1024
	u := func(v uint64) *uint64 { return &v }
	cases := []struct {
		name string
		in   string
		want *protocol.Memory
	}{
		{
			"general",
			"MemTotal: 16384 kB\nMemFree: 1000 kB\nBuffers: 200 kB\nCached: 3000 kB\nShmem: 500 kB\nSReclaimable: 300 kB\nSwapTotal: 2048 kB\nSwapFree: 512 kB\n",
			&protocol.Memory{
				Total: 16384 * kb, Used: (16384 - 1000 - 200 - 3000 - 300 + 500) * kb,
				Shared: u(500 * kb), Compressed: u(0), Buffers: u(200 * kb), Cache: u((3000 + 300 - 500) * kb),
				SwapTotal: 2048 * kb, SwapUsed: 1536 * kb,
			},
		},
		{
			"sum exceeds total",
			"MemTotal: 1000 kB\nMemFree: 100 kB\nBuffers: 400 kB\nCached: 500 kB\nSReclaimable: 200 kB\nShmem: 50 kB\n",
			&protocol.Memory{
				Total: 1000 * kb, Used: (1000 - 100 + 50) * kb,
				Shared: u(50 * kb), Compressed: u(0), Buffers: u(400 * kb), Cache: u(650 * kb),
			},
		},
		{
			"zswap",
			"MemTotal: 10000 kB\nMemFree: 1000 kB\nBuffers: 100 kB\nCached: 2000 kB\nSReclaimable: 100 kB\nShmem: 300 kB\nZswap: 400 kB\n",
			&protocol.Memory{
				Total: 10000 * kb, Used: (10000 - 1000 - 100 - 2000 - 100 - 400 + 300 + 400) * kb,
				Shared: u(300 * kb), Compressed: u(400 * kb), Buffers: u(100 * kb), Cache: u(1800 * kb),
			},
		},
		{
			"underflow guards",
			"MemTotal: 1000 kB\nMemFree: 900 kB\nCached: 10 kB\nShmem: 50 kB\nZswap: 500 kB\n",
			&protocol.Memory{
				Total: 1000 * kb, Used: (0 + 50 + 500) * kb,
				Shared: u(50 * kb), Compressed: u(500 * kb), Buffers: u(0), Cache: u(0),
			},
		},
	}
	for _, c := range cases {
		if got := parseMeminfo([]byte(c.in)); !reflect.DeepEqual(got, c.want) {
			t.Errorf("%s: got %+v, want %+v", c.name, got, c.want)
		}
	}
	if parseMeminfo([]byte("MemTotal: 1 kB\nMemAvailable: 1 kB\n")) != nil {
		t.Error("meminfo without MemFree accepted")
	}
	if parseMeminfo([]byte("MemFree: 1 kB\n")) != nil {
		t.Error("meminfo without MemTotal accepted")
	}
}

func TestParseLoadAvg(t *testing.T) {
	l := parseLoadAvg([]byte("0.70 0.05 12.34 1/234 5678\n"))
	if l == nil {
		t.Fatal("nil")
	}
	b, err := json.Marshal(l)
	if err != nil || string(b) != "[0.70,0.05,12.34]" {
		t.Errorf("got %s, %v", b, err)
	}
	if parseLoadAvg([]byte("0.1 0.2")) != nil || parseLoadAvg([]byte("a b c")) != nil {
		t.Error("bad loadavg accepted")
	}
}

func TestParseTasks(t *testing.T) {
	v := parseTasks([]byte("0.70 0.05 12.34 3/4609 5678\n"))
	if v == nil || *v != 4609 {
		t.Errorf("got %v", v)
	}
	for _, bad := range []string{"0.1 0.2 0.3", "0.1 0.2 0.3 4609 1", "0.1 0.2 0.3 3/x 1", "0.1 0.2 0.3 3/-1 1"} {
		if parseTasks([]byte(bad)) != nil {
			t.Errorf("%q accepted", bad)
		}
	}
}

func TestParsePressure(t *testing.T) {
	const cpu = "some avg10=1.50 avg60=0.80 avg300=0.20 total=123456789\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n"
	if v, ok := parsePressure([]byte(cpu)); !ok || v != 123456789 {
		t.Errorf("cpu %d %v", v, ok)
	}
	// full 行在前時仍取 some 行.
	const io = "full avg10=0.00 avg60=0.00 avg300=0.00 total=5\nsome avg10=0.00 avg60=0.00 avg300=0.00 total=7\n"
	if v, ok := parsePressure([]byte(io)); !ok || v != 7 {
		t.Errorf("io %d %v", v, ok)
	}
	for _, bad := range []string{"", "full avg10=0.00 total=5\n", "some avg10=0.00\n", "some total=x\n", "some total=-1\n"} {
		if _, ok := parsePressure([]byte(bad)); ok {
			t.Errorf("%q accepted", bad)
		}
	}
}

func TestParseUptime(t *testing.T) {
	u := parseUptime([]byte("1047672.53 16409893.12\n"))
	if u == nil {
		t.Fatal("nil")
	}
	b, err := json.Marshal(u)
	if err != nil || string(b) != "1047672.53" {
		t.Errorf("got %s, %v", b, err)
	}
	u = parseUptime([]byte("5 1\n"))
	if b, _ := json.Marshal(u); string(b) != "5.00" {
		t.Errorf("got %s", b)
	}
	for _, bad := range []string{"", "x 1", "-1.00 2"} {
		if parseUptime([]byte(bad)) != nil {
			t.Errorf("%q accepted", bad)
		}
	}
}

func TestParseProcStat(t *testing.T) {
	// comm 含空白與括號; ppid 為 4, utime 為 14, stime 為 15, starttime 為 22.
	line := "42 (a b) c(d) S 7 1 1 0 -1 4194560 100 0 0 0 250 50 0 0 20 0 1 0 9876 1000 10 18446744073709551615\n"
	st, ok := parseProcStat([]byte(line))
	if !ok || st.comm != "a b) c(d" || st.startTime != 9876 || !st.hasPPID || st.ppid != 7 || !st.hasCPUTime || st.cpuTicks != 300 {
		t.Errorf("got %+v, %v", st, ok)
	}
	if _, ok := parseProcStat([]byte("42 (short) S 1 2\n")); ok {
		t.Error("short stat accepted")
	}
	if _, ok := parseProcStat([]byte("garbage")); ok {
		t.Error("garbage accepted")
	}
}

func TestParseList(t *testing.T) {
	cases := []struct {
		in   string
		want []int
		ok   bool
	}{
		{"0-3,8-11\n", []int{0, 1, 2, 3, 8, 9, 10, 11}, true},
		{"5", []int{5}, true},
		{"0-1,1-2", []int{0, 1, 2}, true},
		{"", nil, true},
		{"3-1", nil, false},
		{"a", nil, false},
	}
	for _, c := range cases {
		got, ok := parseList(c.in)
		if ok != c.ok || !reflect.DeepEqual(got, c.want) {
			t.Errorf("parseList(%q) = %v, %v", c.in, got, ok)
		}
	}
}

func TestParseClockTick(t *testing.T) {
	word := strconv.IntSize / 8
	enc := func(vals ...uint64) []byte {
		var b []byte
		for _, v := range vals {
			w := make([]byte, word)
			if word == 4 {
				binary.NativeEndian.PutUint32(w, uint32(v))
			} else {
				binary.NativeEndian.PutUint64(w, v)
			}
			b = append(b, w...)
		}
		return b
	}
	if hz, ok := parseClockTick(enc(6, 4096, 17, 250, 0, 0)); !ok || hz != 250 {
		t.Errorf("got %d, %v", hz, ok)
	}
	if _, ok := parseClockTick(enc(6, 4096, 0, 0)); ok {
		t.Error("auxv without AT_CLKTCK accepted")
	}
	if _, ok := parseClockTick(enc(17, 0)); ok {
		t.Error("zero tick accepted")
	}
}

func TestTicksToMs(t *testing.T) {
	if got := ticksToMs(300, 100); got != 3000 {
		t.Errorf("got %d", got)
	}
	if got := ticksToMs(1, 250); got != 4 {
		t.Errorf("got %d", got)
	}
	if got := ticksToMs(1<<50+3, 100); got != (1<<50)*10+30 {
		t.Errorf("got %d", got)
	}
}

func fakeRoots(t *testing.T) (proc, sys string) {
	root := t.TempDir()
	return filepath.Join(root, "proc"), filepath.Join(root, "sys")
}

func TestCPUsMultiSocketHybrid(t *testing.T) {
	proc, sys := fakeRoots(t)
	write(t, filepath.Join(proc, "stat"), "cpu 1 1 1 1\ncpu0 1 1 1 1\ncpu1 1 1 1 1\ncpu2 1 1 1 1\ncpu3 1 1 1 1\n")
	pkgs := map[int]string{0: "0", 1: "0", 2: "1", 3: "1"}
	for id, pkg := range pkgs {
		write(t, filepath.Join(sys, "devices/system/cpu/cpu"+strconv.Itoa(id)+"/topology/physical_package_id"), pkg+"\n")
	}
	write(t, filepath.Join(proc, "cpuinfo"),
		"processor\t: 0\nmodel name\t: CPU A\nphysical id\t: 0\n\n"+
			"processor\t: 1\nmodel name\t: CPU A\nphysical id\t: 0\n\n"+
			"processor\t: 2\nmodel name\t: CPU B\nphysical id\t: 1\n\n")
	write(t, filepath.Join(sys, "devices/cpu_core/cpus"), "0-1,3\n")
	write(t, filepath.Join(sys, "devices/cpu_atom/cpus"), "2\n")
	got := readCPUs(proc, sys)
	want := []protocol.CPU{
		{ID: 0, Name: "CPU A", LogicalCPUs: []int{0, 1}, PCores: []int{0, 1}},
		{ID: 1, Name: "CPU B", LogicalCPUs: []int{2, 3}, PCores: []int{3}, ECores: []int{2}},
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got %+v, want %+v", got, want)
	}
	b, _ := json.Marshal(got[0])
	if string(b) != `{"id":0,"name":"CPU A","logical_cpus":[0,1],"p_cores":[0,1]}` {
		t.Errorf("json %s", b)
	}
}

func TestCPUsNoTopology(t *testing.T) {
	proc, sys := fakeRoots(t)
	write(t, filepath.Join(proc, "stat"), "cpu 1\ncpu0 1\ncpu1 1\n")
	got := readCPUs(proc, sys)
	want := []protocol.CPU{{ID: 0, LogicalCPUs: []int{0, 1}}}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got %+v, want %+v", got, want)
	}
	c := New(proc, sys)
	if !reflect.DeepEqual(c.CPUs(), want) {
		t.Errorf("CPUs = %+v", c.CPUs())
	}
	if readCPUs(filepath.Join(proc, "none"), sys) != nil {
		t.Error("missing /proc/stat gave CPUs")
	}
}

func TestSample(t *testing.T) {
	proc, sys := fakeRoots(t)
	write(t, filepath.Join(proc, "stat"), "cpu 4 0 0 0\ncpu0 4 0 0 0\n")
	write(t, filepath.Join(proc, "meminfo"), "MemTotal: 10 kB\nMemFree: 4 kB\n")
	write(t, filepath.Join(proc, "loadavg"), "1.00 2.00 3.00 1/1 1\n")
	write(t, filepath.Join(proc, "uptime"), "12.34 56.78\n")
	write(t, filepath.Join(proc, "pressure/cpu"), "some avg10=0.00 avg60=0.00 avg300=0.00 total=100\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n")
	write(t, filepath.Join(proc, "pressure/memory"), "some avg10=0.00 avg60=0.00 avg300=0.00 total=300\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n")
	write(t, filepath.Join(proc, "self/auxv"), "")
	// 一般程序.
	write(t, filepath.Join(proc, "100/stat"), "100 (py thon) S 1 0 0 0 0 0 0 0 0 0 200 100 0 0 0 0 0 0 555 0\n")
	write(t, filepath.Join(proc, "100/cmdline"), "python\x00train.py\x00")
	write(t, filepath.Join(proc, "100/status"), "Uid:\t4242424\t0\t0\t0\nVmRSS:\t10 kB\n")
	// 核心執行緒: cmdline 為空, 沒有 VmRSS.
	write(t, filepath.Join(proc, "2/stat"), "2 (kthreadd) S 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 7 0\n")
	write(t, filepath.Join(proc, "2/cmdline"), "")
	write(t, filepath.Join(proc, "2/status"), "Uid:\t4242424\t0\t0\t0\n")
	// 已結束 (沒有 stat) 與非程序目錄.
	write(t, filepath.Join(proc, "300/cmdline"), "gone")
	write(t, filepath.Join(proc, "sys/x"), "")

	c := New(proc, sys)
	if c.clkTck != 100 {
		t.Errorf("clkTck = %d", c.clkTck)
	}
	if s := c.Sample(Want{}); s.LogicalCPUs != nil || s.Memory != nil || s.LoadAvg != nil || s.Tasks != nil ||
		s.Pressure != nil || s.Uptime != nil || s.CPUProcs != nil {
		t.Errorf("unrequested members read: %+v", s)
	}
	if s := c.Sample(Want{Tasks: true}); s.LoadAvg != nil || s.Tasks == nil || *s.Tasks != 1 {
		t.Errorf("tasks only: %+v", s)
	}
	s := c.Sample(Want{LogicalCPUs: true, Memory: true, LoadAvg: true, Tasks: true, Pressure: true, Uptime: true, CPUProcs: true})
	if len(s.LogicalCPUs) != 1 || s.Memory == nil || s.Memory.Used != 6*1024 || s.LoadAvg == nil || s.LoadAvg[2] != 3 {
		t.Errorf("sample %+v", s)
	}
	if s.Tasks == nil || *s.Tasks != 1 || s.Uptime == nil || *s.Uptime != 12.34 {
		t.Errorf("tasks %v uptime %v", s.Tasks, s.Uptime)
	}
	// 沒有 io 檔案時自物件中省略.
	if b, _ := json.Marshal(s.Pressure); string(b) != `{"cpu":100,"memory":300}` {
		t.Errorf("pressure %s", b)
	}
	if len(s.CPUProcs) != 2 {
		t.Fatalf("procs %+v", s.CPUProcs)
	}
	byPID := map[int]protocol.CPUProcess{}
	for _, p := range s.CPUProcs {
		byPID[p.PID] = p
	}
	p := byPID[100]
	if p.StartTime != 555 || p.PPID == nil || *p.PPID != 1 || p.User != "4242424" || p.Cmd != "python train.py" ||
		p.CPUTimeMs == nil || *p.CPUTimeMs != 3000 || p.Mem == nil || *p.Mem != 10*1024 {
		t.Errorf("proc 100 = %+v", p)
	}
	k := byPID[2]
	if k.Cmd != "[kthreadd]" || k.Mem != nil || k.PPID == nil || *k.PPID != 0 {
		t.Errorf("proc 2 = %+v", k)
	}
	b, _ := json.Marshal(k)
	if !strings.Contains(string(b), `"ppid":0`) || strings.Contains(string(b), `"mem"`) {
		t.Errorf("json %s", b)
	}
}

func TestSampleMissingFiles(t *testing.T) {
	proc, sys := fakeRoots(t)
	s := New(proc, sys).Sample(Want{LogicalCPUs: true, Memory: true, LoadAvg: true, Tasks: true, Pressure: true, Uptime: true, CPUProcs: true})
	if s.LogicalCPUs != nil || s.Memory != nil || s.LoadAvg != nil || s.Tasks != nil || s.Pressure != nil || s.Uptime != nil || s.CPUProcs != nil {
		t.Errorf("sample %+v", s)
	}
}

func TestNewClockTickFromAuxv(t *testing.T) {
	proc, sys := fakeRoots(t)
	word := strconv.IntSize / 8
	b := make([]byte, 4*word)
	if word == 8 {
		binary.NativeEndian.PutUint64(b, 17)
		binary.NativeEndian.PutUint64(b[8:], 1000)
	} else {
		binary.NativeEndian.PutUint32(b, 17)
		binary.NativeEndian.PutUint32(b[4:], 1000)
	}
	write(t, filepath.Join(proc, "self/auxv"), string(b))
	if c := New(proc, sys); c.clkTck != 1000 {
		t.Errorf("clkTck = %d", c.clkTck)
	}
}

// writeCoretemp 於 sys/devices 下建立一個 hwmon 裝置, 並如實際的 sysfs 以符號連結自
// sys/class/hwmon/<link> 指向它. labels 以 temp<k> 的 k 為鍵, 值為標籤與千分之一攝氏度.
func writeCoretemp(t *testing.T, sys, link, name string, labels map[int][2]string) {
	t.Helper()
	dir := filepath.Join(sys, "devices", "platform", link+"-dev", "hwmon", link)
	write(t, filepath.Join(dir, "name"), name+"\n")
	for k, l := range labels {
		write(t, filepath.Join(dir, "temp"+strconv.Itoa(k)+"_label"), l[0]+"\n")
		if l[1] != "" {
			write(t, filepath.Join(dir, "temp"+strconv.Itoa(k)+"_input"), l[1]+"\n")
		}
	}
	if err := os.MkdirAll(filepath.Join(sys, "class", "hwmon"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(dir, filepath.Join(sys, "class", "hwmon", link)); err != nil {
		t.Fatal(err)
	}
}

func TestCPUTempsTwoPackages(t *testing.T) {
	proc, sys := fakeRoots(t)
	write(t, filepath.Join(proc, "stat"), "cpu 1\ncpu0 1\ncpu1 1\ncpu2 1\ncpu3 1\ncpu4 1\n")
	for id, pkg := range map[int]string{0: "0", 1: "0", 2: "1", 3: "1", 4: "2"} {
		write(t, filepath.Join(sys, "devices/system/cpu/cpu"+strconv.Itoa(id)+"/topology/physical_package_id"), pkg+"\n")
	}
	// 每顆實體 CPU 各有一個 coretemp 裝置; 核心溫度與其他名稱的裝置不採用. 編號 2 的標籤沒有
	// 對應的 input 檔案, 視為沒有溫度來源.
	writeCoretemp(t, sys, "hwmon0", "acpitz", map[int][2]string{1: {"Package id 0", "99000"}})
	writeCoretemp(t, sys, "hwmon1", "coretemp", map[int][2]string{1: {"Package id 0", "45500"}, 2: {"Core 0", "40000"}})
	writeCoretemp(t, sys, "hwmon2", "coretemp", map[int][2]string{1: {"Package id 1", "-1400"}, 3: {"Package id 7", "50000"}})
	writeCoretemp(t, sys, "hwmon3", "coretemp", map[int][2]string{1: {"Package id 2", ""}})

	c := New(proc, sys)
	cpus := c.CPUs()
	if len(cpus) != 3 || !cpus[0].Temp || !cpus[1].Temp || cpus[2].Temp {
		t.Fatalf("CPUs = %+v", cpus)
	}
	s := c.Sample(Want{CPUTemps: true})
	want := []protocol.CPUTemp{{ID: 0, Temp: 46}, {ID: 1, Temp: -1}}
	if !reflect.DeepEqual(s.CPUTemps, want) {
		t.Errorf("temps %+v, want %+v", s.CPUTemps, want)
	}
	if s := c.Sample(Want{LogicalCPUs: true}); s.CPUTemps != nil {
		t.Errorf("unrequested temps read: %+v", s.CPUTemps)
	}
	// 溫度檔案讀不到時省略該實體 CPU, 不影響其他成員.
	if err := os.Remove(filepath.Join(sys, "devices/platform/hwmon1-dev/hwmon/hwmon1/temp1_input")); err != nil {
		t.Fatal(err)
	}
	s = c.Sample(Want{CPUTemps: true, LogicalCPUs: true})
	if !reflect.DeepEqual(s.CPUTemps, []protocol.CPUTemp{{ID: 1, Temp: -1}}) || len(s.LogicalCPUs) != 5 {
		t.Errorf("after removal %+v", s)
	}
	write(t, filepath.Join(sys, "devices/platform/hwmon2-dev/hwmon/hwmon2/temp1_input"), "garbage\n")
	if s := c.Sample(Want{CPUTemps: true}); s.CPUTemps != nil {
		t.Errorf("all unreadable gave %+v", s.CPUTemps)
	}
	b, _ := json.Marshal(cpus[2])
	if strings.Contains(string(b), "temp") {
		t.Errorf("json %s", b)
	}
}

func TestCPUTempsNoHwmon(t *testing.T) {
	proc, sys := fakeRoots(t)
	write(t, filepath.Join(proc, "stat"), "cpu 1\ncpu0 1\n")
	c := New(proc, sys)
	if s := c.Sample(Want{CPUTemps: true}); s.CPUTemps != nil {
		t.Errorf("temps %+v", s.CPUTemps)
	}
	if c.CPUs()[0].Temp {
		t.Error("temp source without hwmon")
	}
}

func TestLogicalCPUClock(t *testing.T) {
	proc, sys := fakeRoots(t)
	write(t, filepath.Join(proc, "stat"), "cpu 1\ncpu0 1\ncpu1 1\ncpu2 1\ncpu3 1\n")
	freq := func(id int) string {
		return filepath.Join(sys, "devices/system/cpu/cpu"+strconv.Itoa(id)+"/cpufreq/scaling_cur_freq")
	}
	write(t, freq(0), "3400500\n")
	write(t, freq(1), "799499\n")
	write(t, freq(3), "abc\n")
	s := New(proc, sys).Sample(Want{LogicalCPUs: true})
	if len(s.LogicalCPUs) != 4 {
		t.Fatalf("logical %+v", s.LogicalCPUs)
	}
	got := make([]any, 4)
	for i, l := range s.LogicalCPUs {
		if l.MHz != nil {
			got[i] = *l.MHz
		}
	}
	// kHz 四捨五入為 MHz; 檔案不存在或無法解析時沒有時脈.
	if want := []any{3401, 799, nil, nil}; !reflect.DeepEqual(got, want) {
		t.Errorf("mhz %v, want %v", got, want)
	}
}
