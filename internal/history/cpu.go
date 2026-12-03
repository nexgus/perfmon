package history

import (
	"cmp"
	"math"
	"slices"

	"perfmon/internal/recording"
)

// LogicalUtil 以一個邏輯 CPU 前後兩筆的累計值回傳其使用率百分比, 為 busy 的差值除以 total 的
// 差值, 乘以 100 後四捨五入為整數 (docs/recording-format-v2.md 5.2). total 的差值不大於 0 或
// busy 的差值小於 0 時沒有使用率, ok 為假. 監看畫面與記錄檔共用此算法.
func LogicalUtil(prevBusy, prevTotal, curBusy, curTotal uint64) (v int, ok bool) {
	if curTotal <= prevTotal || curBusy < prevBusy {
		return 0, false
	}
	return int(math.Round(float64(curBusy-prevBusy) * 100 / float64(curTotal-prevTotal))), true
}

// CPUUtil 回傳實體 CPU 的 UTIL, 為其各邏輯 CPU 整數使用率的平均, 四捨五入為整數. util 為
// 依 recording.Topology.Logical 排列的使用率 (負數表示沒有使用率), logical 為該實體 CPU 的
// 邏輯 CPU 於 util 的索引. 沒有使用率者不計入, 全部沒有時 ok 為假. 監看畫面與歷史畫面皆以
// 此函數計算, 使同一時刻在兩個畫面的數值相同.
func CPUUtil(util []int32, logical []int) (v int, ok bool) {
	return logicalMean(util, logical)
}

// CPUClock 回傳實體 CPU 的時脈, 為其各邏輯 CPU 時脈 (MHz) 的平均, 四捨五入為整數 (docs/perfmon-design.md
// 6.2 的 "CPU 小卡"). mhz 為依 recording.Topology.Logical 排列的時脈 (負數表示沒有時脈), logical 的
// 意義同 CPUUtil. 沒有時脈者不計入, 全部沒有時 ok 為假. 曲線, 讀數與最大值皆以此函數計算.
func CPUClock(mhz []int32, logical []int) (v int, ok bool) {
	return logicalMean(mhz, logical)
}

// logicalMean 回傳 vals 中 logical 所列索引的非負數值的平均, 四捨五入為整數; 沒有任何非負數值
// 時 ok 為假.
func logicalMean(vals []int32, logical []int) (v int, ok bool) {
	sum, n := int64(0), 0
	for _, i := range logical {
		if i >= 0 && i < len(vals) && vals[i] >= 0 {
			sum += int64(vals[i])
			n++
		}
	}
	if n == 0 {
		return 0, false
	}
	return int(math.Round(float64(sum) / float64(n))), true
}

// load1 回傳 1 分鐘平均負載的原值, 為記錄檔所存的乘以 100 的整數除以 100; 沒有數值時 ok 為假.
// 曲線, 讀數與最大值皆以此函數換算.
func load1(h *recording.HostValues) (v float64, ok bool) {
	x, ok := h.Value(recording.HostLoad1)
	return float64(x) / 100, ok
}

// swapPercent 回傳 swap 的佔比 (見 RAMPercent); 用量或總量沒有數值, 或總量為 0 時 ok 為假.
func swapPercent(h *recording.HostValues) (v int, ok bool) {
	used, okU := h.Value(recording.HostSwapUsed)
	total, okT := h.Value(recording.HostSwapTotal)
	if !okU || !okT {
		return 0, false
	}
	return RAMPercent(used, total)
}

// ProcCPUUtil 回傳程序的 CPU 使用率百分比, 為兩次取樣之間累計 CPU 時間 (毫秒) 的差值除以兩次
// 取樣相隔的時間, 乘以 100 後四捨五入為整數, 以一個邏輯 CPU 為 100%, 可超過 100. dtUS 為兩次
// 取樣相隔的微秒數. 累計值變小, 或相隔不為正時沒有使用率.
func ProcCPUUtil(prevMS, curMS uint64, dtUS int64) (v int, ok bool) {
	if curMS < prevMS || dtUS <= 0 {
		return 0, false
	}
	return int(math.Round(float64(curMS-prevMS) * 100000 / float64(dtUS))), true
}

// PressurePercent 以某資源前後兩筆的累計停滯時間 (微秒) 回傳其壓力百分比, 為累計值的差值除以
// 兩筆取樣相隔的微秒數 dtUS, 乘以 100 後四捨五入為整數, 超過 100 時取 100 (docs/perfmon-design.md
// 6.2 的 "系統小卡"). 累計值變小, 或相隔不為正時沒有數值, ok 為假.
func PressurePercent(prevUS, curUS uint64, dtUS float64) (v int, ok bool) {
	if curUS < prevUS || !(dtUS > 0) {
		return 0, false
	}
	return int(min(math.Round(float64(curUS-prevUS)*100/dtUS), 100)), true
}

// RAMPercent 回傳記憶體或 swap 的佔比, 為已使用量除以總量, 乘以 100 後四捨五入為整數; 總量
// 為 0 時 ok 為假. 記憶體小卡的曲線與讀數共用此算法.
func RAMPercent(used, total uint64) (v int, ok bool) {
	if total == 0 {
		return 0, false
	}
	return int(math.Round(float64(used) * 100 / float64(total))), true
}

// CPUReading 為一顆實體 CPU 某一筆取樣的讀數.
type CPUReading struct {
	ID int `json:"id"`
	// Util 為該實體 CPU 的 UTIL (見 CPUUtil); 沒有數值時為 null.
	Util *int `json:"util"`
	// Logical 為各邏輯 CPU 的使用率, 順序與 devices 訊息該實體 CPU 的 logical_cpus 相同,
	// 沒有使用率者為 null.
	Logical []*int `json:"logical"`
	// Temp 為封裝溫度 (攝氏度), Clock 為時脈 (MHz, 見 CPUClock); 沒有數值時自物件中省略.
	Temp  *int `json:"temp,omitempty"`
	Clock *int `json:"clock,omitempty"`
}

// MemoryReading 為記憶體與 swap 某一筆取樣的讀數, 用量與總量的單位為位元組; 取不到的數值為
// null; Shared, Compressed, Buffers 與 Cache 為記憶體已使用量的分項, 該筆取樣沒有分項 (舊記錄檔)
// 時為 null. Percent 與 SwapPercent 為記憶體與 swap 的佔比, 以 RAMPercent 算出; 用量或總量取不到,
// 或總量為 0 時為 null. 記憶體小卡的曲線即 Percent.
type MemoryReading struct {
	Total       *uint64 `json:"total"`
	Used        *uint64 `json:"used"`
	Shared      *uint64 `json:"shared"`
	Compressed  *uint64 `json:"compressed"`
	Buffers     *uint64 `json:"buffers"`
	Cache       *uint64 `json:"cache"`
	SwapTotal   *uint64 `json:"swap_total"`
	SwapUsed    *uint64 `json:"swap_used"`
	Percent     *int    `json:"percent"`
	SwapPercent *int    `json:"swap_percent"`
}

// SystemReading 為系統小卡某一筆取樣的讀數, 取不到的數值為 null. PressureCPU, PressureIO 與
// PressureMemory 為 CPU, I/O 與記憶體的壓力, 整數百分比; Tasks 為程序與執行緒總數; Uptime 為
// 開機至今的時間, 單位為秒, 精確至毫秒. 平均負載不在此列, 見 HostReading.LoadAvg.
type SystemReading struct {
	PressureCPU    *int     `json:"pressure_cpu"`
	PressureIO     *int     `json:"pressure_io"`
	PressureMemory *int     `json:"pressure_memory"`
	Tasks          *uint64  `json:"tasks"`
	Uptime         *float64 `json:"uptime"`
}

// HostReading 為主機整體某一筆取樣的讀數.
type HostReading struct {
	// CPUs 依實體 CPU 的編號遞增; 沒有 CPU 的資料 (協定版本 1 與加入 CPU 監看之前的記錄檔)
	// 時為空陣列.
	CPUs []CPUReading `json:"cpus"`
	// Memory 於沒有記憶體的資料時為 null.
	Memory *MemoryReading `json:"memory"`
	// LoadAvg 為 1, 5, 15 分鐘的平均負載, 三個元素, 取不到者為 null; 三者皆取不到時為 null.
	LoadAvg []*float64 `json:"load_avg"`
	// System 為系統小卡的其餘讀數; 資料來源的協定版本為 1 (沒有主機整體的數值) 時為 null.
	// 加入系統小卡之前的記錄檔與遠端程式照常提供, 各成員為 null.
	System *SystemReading `json:"system"`
}

// NewHostReading 依記錄檔的組成把一筆取樣的主機數值轉為讀數. h 的 HostUptimeMs 須為該筆取樣
// 的開機時間; 讀自記錄檔的取樣已於讀取區塊時展開, 尚未存檔的記錄須先以 recording.ExpandUptime
// 展開.
func NewHostReading(topo recording.Topology, h *recording.HostValues) HostReading {
	r := HostReading{CPUs: make([]CPUReading, len(topo.CPUs))}
	for i, c := range topo.CPUs {
		cr := CPUReading{ID: c.ID, Logical: make([]*int, len(c.Logical))}
		if v, ok := CPUUtil(h.LogicalUtil, c.Logical); ok {
			cr.Util = &v
		}
		for k, idx := range c.Logical {
			if v, ok := h.Util(idx); ok {
				x := int(v)
				cr.Logical[k] = &x
			}
		}
		if v, ok := h.Temp(i); ok {
			x := int(v)
			cr.Temp = &x
		}
		if v, ok := CPUClock(h.LogicalMHz, c.Logical); ok {
			cr.Clock = &v
		}
		r.CPUs[i] = cr
	}
	mem := MemoryReading{}
	found := false
	for _, f := range []struct {
		m   recording.HostMetric
		dst **uint64
	}{
		{recording.HostMemTotal, &mem.Total}, {recording.HostMemUsed, &mem.Used},
		{recording.HostSwapTotal, &mem.SwapTotal}, {recording.HostSwapUsed, &mem.SwapUsed},
		{recording.HostMemShared, &mem.Shared}, {recording.HostMemCompressed, &mem.Compressed},
		{recording.HostMemBuffers, &mem.Buffers}, {recording.HostMemCache, &mem.Cache},
	} {
		if v, ok := h.Value(f.m); ok {
			*f.dst = &v
			found = true
		}
	}
	if found {
		mem.Percent = percentOf(mem.Used, mem.Total)
		mem.SwapPercent = percentOf(mem.SwapUsed, mem.SwapTotal)
		r.Memory = &mem
	}
	load := make([]*float64, 3)
	found = false
	for i, m := range []recording.HostMetric{recording.HostLoad1, recording.HostLoad5, recording.HostLoad15} {
		if v, ok := h.Value(m); ok {
			x := float64(v) / 100
			load[i] = &x
			found = true
		}
	}
	if found {
		r.LoadAvg = load
	}
	if topo.HostMetrics {
		sys := &SystemReading{}
		for _, f := range []struct {
			m   recording.HostMetric
			dst **int
		}{
			{recording.HostPressureCPU, &sys.PressureCPU}, {recording.HostPressureIO, &sys.PressureIO},
			{recording.HostPressureMemory, &sys.PressureMemory},
		} {
			if v, ok := h.Value(f.m); ok {
				x := int(min(v, math.MaxInt32))
				*f.dst = &x
			}
		}
		if v, ok := h.Value(recording.HostTasks); ok {
			sys.Tasks = &v
		}
		if v, ok := h.Value(recording.HostUptimeMs); ok {
			x := float64(v) / 1000
			sys.Uptime = &x
		}
		r.System = sys
	}
	return r
}

// percentOf 回傳 used 佔 total 的百分比; 任一個沒有數值或總量為 0 時為 nil.
func percentOf(used, total *uint64) *int {
	if used == nil || total == nil {
		return nil
	}
	if v, ok := RAMPercent(*used, *total); ok {
		return &v
	}
	return nil
}

// Process 為程序卡片的一列. 監看畫面與歷史畫面皆由 MergeProcesses 產生.
type Process struct {
	PID int64 `json:"pid"`
	// StartTime 為遠端回報的啟動時刻原值, 與 PID 一起識別程序; 只出現於 GPU 程序列表的程序
	// 為 null, 以 PID 識別.
	StartTime *int64 `json:"start_time"`
	User      string `json:"user"`
	Cmd       string `json:"cmd"`
	// CPUUtil 為 CPU 組的 UTIL, 以一個邏輯 CPU 為 100%, 可超過 100; 取不到時為 null.
	CPUUtil *int `json:"cpu_util"`
	// CPUMem 為 CPU 組的 MEM, 即常駐記憶體, 單位為位元組; 取不到時為 null.
	CPUMem *uint64 `json:"cpu_mem"`
	// GPUs 為該程序使用的各 GPU, 依 GPU 的 id 遞增; 未使用 GPU 時為空陣列.
	GPUs []ProcessGPU `json:"gpus"`
	// GPUUtil 與 GPUMem 為 GPU 組的 UTIL 與 MEM, 即各 GPU 的合計. 未使用 GPU, 或任一張 GPU
	// 的該項取不到時為 null.
	GPUUtil *int    `json:"gpu_util"`
	GPUMem  *uint64 `json:"gpu_mem"`
}

// ProcessGPU 為一個程序在一張 GPU 上的用量.
type ProcessGPU struct {
	GPU int `json:"gpu"`
	// Util 為使用率百分比, Mem 為記憶體用量 (位元組), 取不到時為 null.
	Util *int    `json:"util"`
	Mem  *uint64 `json:"mem"`
}

// CPUProcInput 為合併前 CPU 程序列表的一個程序.
type CPUProcInput struct {
	PID       int64
	StartTime int64
	User      *string
	Cmd       *string
	// Util 為已算出的 CPU 使用率, 見 ProcCPUUtil.
	Util *int
	Mem  *uint64
}

// GPUProcInput 為合併前 GPU 程序列表的一個程序. User 與 Cmd 為空字串表示取不到.
type GPUProcInput struct {
	GPU  int
	PID  int64
	User string
	Cmd  string
	Util *int
	Mem  *uint64
}

// MergeProcesses 依 6.2 的 "程序卡片" 合併同一次取樣的 CPU 與 GPU 程序列表. 每個 CPU 程序一列;
// GPU 程序依 PID 對應至 CPU 程序, 同一 PID 有多個 CPU 程序時對應至第一個. GPU 程序列表中有而
// CPU 程序列表中沒有的 PID 另成一列, CPU 組沒有數值, 使用者與指令取自 GPU 程序列表. CPU 程序的
// 使用者或指令取不到時, 改用 GPU 程序列表的值. 結果依 PID 與啟動時刻遞增排列.
func MergeProcesses(cpu []CPUProcInput, gpu []GPUProcInput) []Process {
	out := make([]Process, 0, len(cpu))
	byPID := make(map[int64]int, len(cpu))
	for _, c := range cpu {
		p := Process{PID: c.PID, StartTime: &c.StartTime, CPUUtil: c.Util, CPUMem: c.Mem, GPUs: []ProcessGPU{}}
		if c.User != nil {
			p.User = *c.User
		}
		if c.Cmd != nil {
			p.Cmd = *c.Cmd
		}
		if _, dup := byPID[c.PID]; !dup {
			byPID[c.PID] = len(out)
		}
		out = append(out, p)
	}
	for _, g := range gpu {
		i, ok := byPID[g.PID]
		if !ok {
			i = len(out)
			byPID[g.PID] = i
			out = append(out, Process{PID: g.PID, GPUs: []ProcessGPU{}})
		}
		p := &out[i]
		if p.User == "" {
			p.User = g.User
		}
		if p.Cmd == "" {
			p.Cmd = g.Cmd
		}
		p.GPUs = append(p.GPUs, ProcessGPU{GPU: g.GPU, Util: g.Util, Mem: g.Mem})
	}
	for i := range out {
		p := &out[i]
		if len(p.GPUs) == 0 {
			continue
		}
		slices.SortStableFunc(p.GPUs, func(a, b ProcessGPU) int { return cmp.Compare(a.GPU, b.GPU) })
		util, mem := 0, uint64(0)
		utilOK, memOK := true, true
		for _, g := range p.GPUs {
			if g.Util == nil {
				utilOK = false
			} else {
				util += *g.Util
			}
			if g.Mem == nil {
				memOK = false
			} else {
				mem += *g.Mem
			}
		}
		if utilOK {
			p.GPUUtil = &util
		}
		if memOK {
			p.GPUMem = &mem
		}
	}
	slices.SortStableFunc(out, func(a, b Process) int {
		return cmp.Or(cmp.Compare(a.PID, b.PID), cmp.Compare(startOf(a), startOf(b)))
	})
	return out
}

// startOf 回傳排序所用的啟動時刻; 沒有啟動時刻者排在同 PID 的程序之前.
func startOf(p Process) int64 {
	if p.StartTime == nil {
		return math.MinInt64
	}
	return *p.StartTime
}
