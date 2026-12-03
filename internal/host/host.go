// Package host 取得本機的 CPU, 記憶體與程序資料, 供遠端程式 perfmon 使用.
//
// 資料取自 /proc 與 /sys, 讀取根目錄可注入以便測試. 本套件只讀檔案, 不含只能
// 在 Linux 編譯的程式, 也不需要 root. 遠端程式保持無狀態, 累計值原樣回傳,
// 不保留前一筆.
package host

import (
	"math"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"

	"perfmon/internal/procfs"
	"perfmon/internal/protocol"
)

// defaultClockTick 為讀不到 AT_CLKTCK 時採用的 USER_HZ.
const defaultClockTick = 100

// Want 指定 Sample 要讀取的成員, 未指定者不讀取對應的檔案. LogicalCPUs 一併讀取各邏輯 CPU
// 的時脈.
type Want struct {
	LogicalCPUs bool
	CPUTemps    bool
	Memory      bool
	LoadAvg     bool
	Tasks       bool
	Pressure    bool
	Uptime      bool
	CPUProcs    bool
}

// Sample 為主機整體的一筆取樣. 取不到的成員為 nil.
type Sample struct {
	LogicalCPUs []protocol.LogicalCPU
	CPUTemps    []protocol.CPUTemp
	Memory      *protocol.Memory
	LoadAvg     *protocol.LoadAvg
	Tasks       *uint64
	Pressure    *protocol.Pressure
	Uptime      *protocol.Uptime
	CPUProcs    []protocol.CPUProcess
}

// Collector 讀取主機的 CPU, 記憶體與程序資料.
type Collector struct {
	procRoot string
	sysRoot  string
	clkTck   uint64
	users    *procfs.Users

	once sync.Once
	cpus []protocol.CPU
	// temps 為各實體 CPU 溫度來源的 temp<k>_input 路徑, 以實體 CPU 的編號為鍵, 與 cpus 同時
	// 決定, 之後不再搜尋.
	temps map[int]string
}

// New 建立 Collector. procRoot 與 sysRoot 通常為 /proc 與 /sys; USER_HZ 於此
// 讀取一次.
func New(procRoot, sysRoot string) *Collector {
	c := &Collector{procRoot: procRoot, sysRoot: sysRoot, clkTck: defaultClockTick, users: procfs.NewUsers()}
	if b, err := os.ReadFile(filepath.Join(procRoot, "self", "auxv")); err == nil {
		if hz, ok := parseClockTick(b); ok {
			c.clkTck = hz
		}
	}
	return c
}

// CPUs 回傳實體 CPU 列表, 內容於第一次呼叫時決定, 之後不再讀取. 讀不到
// /proc/stat 或其中沒有邏輯 CPU 時回傳 nil. 各實體 CPU 的溫度來源亦於此時搜尋, 找到者
// Temp 為真.
func (c *Collector) CPUs() []protocol.CPU {
	c.once.Do(c.discover)
	return c.cpus
}

// discover 決定實體 CPU 列表與其溫度來源. 只保留列表中有的實體 CPU 的溫度來源.
func (c *Collector) discover() {
	c.cpus = readCPUs(c.procRoot, c.sysRoot)
	found := findTempInputs(c.sysRoot)
	c.temps = map[int]string{}
	for i := range c.cpus {
		if p, ok := found[c.cpus[i].ID]; ok {
			c.temps[c.cpus[i].ID] = p
			c.cpus[i].Temp = true
		}
	}
}

// Sample 讀取 want 所指定的成員. 各成員的讀取互相獨立, 失敗的成員為 nil.
func (c *Collector) Sample(want Want) Sample {
	var s Sample
	if want.LogicalCPUs {
		if b, err := os.ReadFile(filepath.Join(c.procRoot, "stat")); err == nil {
			s.LogicalCPUs = parseStat(b)
			for i := range s.LogicalCPUs {
				s.LogicalCPUs[i].MHz = c.readMHz(s.LogicalCPUs[i].ID)
			}
		}
	}
	if want.CPUTemps {
		s.CPUTemps = c.readTemps()
	}
	if want.Memory {
		if b, err := os.ReadFile(filepath.Join(c.procRoot, "meminfo")); err == nil {
			s.Memory = parseMeminfo(b)
		}
	}
	if want.LoadAvg || want.Tasks {
		if b, err := os.ReadFile(filepath.Join(c.procRoot, "loadavg")); err == nil {
			if want.LoadAvg {
				s.LoadAvg = parseLoadAvg(b)
			}
			if want.Tasks {
				s.Tasks = parseTasks(b)
			}
		}
	}
	if want.Pressure {
		s.Pressure = c.readPressure()
	}
	if want.Uptime {
		if b, err := os.ReadFile(filepath.Join(c.procRoot, "uptime")); err == nil {
			s.Uptime = parseUptime(b)
		}
	}
	if want.CPUProcs {
		s.CPUProcs = c.readProcs()
	}
	return s
}

// readMHz 讀取邏輯 CPU id 目前的時脈, 將 scaling_cur_freq 的 kHz 換算為 MHz 並四捨五入. 檔案
// 不存在, 讀不到或無法解析時回傳 nil.
func (c *Collector) readMHz(id int) *int {
	b, err := os.ReadFile(filepath.Join(c.sysRoot, "devices", "system", "cpu", "cpu"+strconv.Itoa(id), "cpufreq", "scaling_cur_freq"))
	if err != nil {
		return nil
	}
	khz, err := strconv.ParseUint(strings.TrimSpace(string(b)), 10, 64)
	if err != nil {
		return nil
	}
	mhz := int(min((khz+500)/1000, math.MaxInt32))
	return &mhz
}

// readTemps 讀取啟動時找到溫度來源的各實體 CPU 的封裝溫度, 依實體 CPU 的編號遞增. 讀不到或
// 無法解析的實體 CPU 不列入; 全部取不到時回傳 nil.
func (c *Collector) readTemps() []protocol.CPUTemp {
	c.once.Do(c.discover)
	var out []protocol.CPUTemp
	for _, cpu := range c.cpus {
		p, ok := c.temps[cpu.ID]
		if !ok {
			continue
		}
		b, err := os.ReadFile(p)
		if err != nil {
			continue
		}
		if v, ok := parseMilliCelsius(b); ok {
			out = append(out, protocol.CPUTemp{ID: cpu.ID, Temp: v})
		}
	}
	return out
}

// readPressure 讀取 /proc/pressure 下 CPU, I/O 與記憶體三個檔案 some 行的 total. 讀不到或
// 無法解析的資源為 nil; 三者皆讀不到時回傳 nil.
func (c *Collector) readPressure() *protocol.Pressure {
	var p protocol.Pressure
	found := false
	for _, r := range []struct {
		name string
		dst  **uint64
	}{{"cpu", &p.CPU}, {"io", &p.IO}, {"memory", &p.Memory}} {
		b, err := os.ReadFile(filepath.Join(c.procRoot, "pressure", r.name))
		if err != nil {
			continue
		}
		if v, ok := parsePressure(b); ok {
			*r.dst = &v
			found = true
		}
	}
	if !found {
		return nil
	}
	return &p
}

// readProcs 讀取 procRoot 下所有程序. 目錄無法讀取時回傳 nil.
func (c *Collector) readProcs() []protocol.CPUProcess {
	entries, err := os.ReadDir(c.procRoot)
	if err != nil {
		return nil
	}
	procs := []protocol.CPUProcess{}
	for _, e := range entries {
		pid, err := strconv.Atoi(e.Name())
		if err != nil || pid <= 0 || !e.IsDir() {
			continue
		}
		if p, ok := c.readProc(pid); ok {
			procs = append(procs, p)
		}
	}
	return procs
}

// readProc 讀取一個程序; stat 讀不到 (程序已結束) 或解析失敗時 ok 為 false.
func (c *Collector) readProc(pid int) (protocol.CPUProcess, bool) {
	dir := filepath.Join(c.procRoot, strconv.Itoa(pid))
	b, err := os.ReadFile(filepath.Join(dir, "stat"))
	if err != nil {
		return protocol.CPUProcess{}, false
	}
	st, ok := parseProcStat(b)
	if !ok {
		return protocol.CPUProcess{}, false
	}
	p := protocol.CPUProcess{PID: pid, StartTime: st.startTime}
	if st.hasPPID {
		ppid := st.ppid
		p.PPID = &ppid
	}
	if st.hasCPUTime {
		ms := ticksToMs(st.cpuTicks, c.clkTck)
		p.CPUTimeMs = &ms
	}
	if cmdline, err := os.ReadFile(filepath.Join(dir, "cmdline")); err == nil {
		p.Cmd = procfs.FormatCmdline(cmdline)
	}
	if p.Cmd == "" && st.comm != "" {
		p.Cmd = "[" + st.comm + "]"
	}
	if status, err := procfs.ReadStatus(filepath.Join(dir, "status")); err == nil {
		if status.HasUID {
			p.User = c.users.Name(status.UID)
		}
		if status.HasRSS {
			mem := status.RSSKB * 1024
			p.Mem = &mem
		}
	}
	return p, true
}

// ticksToMs 將 USER_HZ 的 tick 數換算為毫秒, 以整數運算避免誤差與溢位.
func ticksToMs(ticks, hz uint64) uint64 {
	return ticks/hz*1000 + ticks%hz*1000/hz
}

// parseList 解析範圍列表, 例如 "0-3,8-11", 回傳遞增且不重複的編號. 內容不合法
// 時 ok 為 false.
func parseList(s string) (ids []int, ok bool) {
	s = strings.TrimSpace(s)
	if s == "" {
		return nil, true
	}
	seen := map[int]bool{}
	for _, part := range strings.Split(s, ",") {
		lo, hi, isRange := strings.Cut(strings.TrimSpace(part), "-")
		a, err := strconv.Atoi(lo)
		if err != nil || a < 0 {
			return nil, false
		}
		b := a
		if isRange {
			if b, err = strconv.Atoi(hi); err != nil || b < a {
				return nil, false
			}
		}
		for i := a; i <= b; i++ {
			seen[i] = true
		}
	}
	ids = make([]int, 0, len(seen))
	for i := range seen {
		ids = append(ids, i)
	}
	sort.Ints(ids)
	return ids, true
}
