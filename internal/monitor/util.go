package monitor

import (
	"math"

	"perfmon/internal/history"
	"perfmon/internal/protocol"
	"perfmon/internal/recording"
)

// procKey 以 GPU 的 id 與 PID 識別一個程序.
type procKey struct {
	gpu, pid int
}

// utilTracker 以 AMD 與 Intel 的各程序累計值換算使用率 (5.4). 每次連線使用新的
// utilTracker, 不跨連線保留上一筆.
//
// 算法由 history.EngineFractions 實作, 與歷史畫面共用. 對每個程序的每個引擎 e, 與上一筆取樣相減:
//
//   - 有 cycles 與 total_cycles (xe 驅動) 時, 使用率為 Δcycles / (Δtotal_cycles * capacity).
//   - 否則以 engines 的忙碌時間計, 使用率為 Δbusy / (Δts * capacity), Δts 為兩筆
//     sample 訊息 ts 的差值, 換算為奈秒.
//
// capacity 為該類引擎的數量, 未列出時為 1. 程序的使用率為其各引擎使用率的最大值.
// 整張 GPU 某引擎的使用率為所有程序於該引擎的使用率總和, 整張 GPU 的使用率為各
// 引擎中的最大值, 即最忙碌的引擎. 結果皆四捨五入並限制於 0 至 100. 上一筆沒有的
// 程序, 以及累計值減少 (計數器重設) 的引擎, 不計入.
type utilTracker struct {
	hasPrev bool
	prevTS  float64
	prev    map[procKey]history.Counters
}

func newUtilTracker() *utilTracker {
	return &utilTracker{prev: map[procKey]history.Counters{}}
}

// utilResult 為一筆取樣換算出的使用率.
type utilResult struct {
	// gpu 為整張 GPU 的使用率, 以 GPU 的 id 為鍵; 含所有帶程序列表的 GPU, 沒有
	// 帶累計值的程序時為 0. 呼叫端只對 sample 訊息不含 util 的 GPU 採用.
	gpu map[int]int
	// proc 為各程序的使用率.
	proc map[procKey]int
}

// update 以一筆 sample 訊息更新上一筆, 回傳換算出的使用率. 第一筆取樣沒有可相減
// 的上一筆, 回傳空結果.
func (u *utilTracker) update(ts float64, gpus []protocol.GPUSample) utilResult {
	res := utilResult{gpu: map[int]int{}, proc: map[procKey]int{}}
	next := make(map[procKey]history.Counters)
	dtNS := (ts - u.prevTS) * 1e9
	for _, g := range gpus {
		if g.GPUProcs == nil {
			continue
		}
		engineSum := map[string]float64{}
		for _, p := range g.GPUProcs {
			if len(p.Engines) == 0 && len(p.Cycles) == 0 {
				continue
			}
			k := procKey{g.ID, p.PID}
			cur := history.Counters{Engines: p.Engines, Capacity: p.EngineCapacity, Cycles: p.Cycles, TotalCycles: p.TotalCycles}
			next[k] = cur
			prev, ok := u.prev[k]
			if !u.hasPrev || !ok {
				continue
			}
			procMax, procOK := 0.0, false
			for e, f := range history.EngineFractions(prev, cur, dtNS) {
				engineSum[e] += f
				procMax, procOK = math.Max(procMax, f), true
			}
			if procOK {
				res.proc[k] = history.Percent(procMax)
			}
		}
		if !u.hasPrev {
			continue
		}
		busiest := 0.0
		for _, f := range engineSum {
			busiest = math.Max(busiest, f)
		}
		res.gpu[g.ID] = history.Percent(busiest)
	}
	u.prev = next
	u.prevTS = ts
	u.hasPrev = true
	return res
}

// cpuTracker 保留一次連線上一筆 sample 訊息的邏輯 CPU 累計值與各程序的累計 CPU 時間, 換算
// 邏輯 CPU 與程序的 CPU 使用率. 每次連線使用新的 cpuTracker, 因此每次連線的第一筆取樣沒有
// 使用率. 算法由 history.LogicalUtil 與 history.ProcCPUUtil 實作, 與記錄檔及歷史畫面共用.
type cpuTracker struct {
	logical map[int]protocol.LogicalCPU
	// procs 為上一筆取樣各程序的累計 CPU 時間, hasPrev 表示已有上一筆, prevT 為其取樣時刻.
	procs   map[cpuKey]uint64
	hasPrev bool
	prevT   int64
	// pressure 為上一筆 sample 訊息 CPU, I/O 與記憶體的累計停滯時間, hasPressure 表示上一筆有該
	// 資源; hasHost 表示已有上一筆 sample 訊息, hostTS 為其 ts.
	pressure    [3]uint64
	hasPressure [3]bool
	hasHost     bool
	hostTS      float64
}

// cpuKey 以 PID 與啟動時刻識別一個 CPU 程序.
type cpuKey struct {
	pid   int
	start uint64
}

func newCPUTracker() *cpuTracker {
	return &cpuTracker{logical: map[int]protocol.LogicalCPU{}, procs: map[cpuKey]uint64{}}
}

// hostValues 以一筆 sample 訊息更新邏輯 CPU 與壓力的上一筆, 回傳記錄檔取樣記錄所用的主機數值:
// 依 topo 排列的邏輯 CPU 使用率與時脈, 實體 CPU 的溫度, 記憶體, swap, 平均負載, 壓力, 程序與執行緒
// 總數與開機時間. 同一個邏輯 CPU 或實體 CPU 列出多次時只取第一個.
// 上一筆與本筆任一筆沒有某個邏輯 CPU 時, 該邏輯 CPU 沒有使用率. 壓力以本筆與上一筆的累計停滯
// 時間及 ts 算出, 算法見 history.PressurePercent; 上一筆或本筆沒有該資源時沒有數值. 開機時間
// 每筆皆設定, 寫入記錄檔時由 recording.Writer 決定保留為錨點的取樣記錄.
func (c *cpuTracker) hostValues(topo recording.Topology, smp *protocol.Sample) recording.HostValues {
	util, mhz := map[int]int{}, map[int]int{}
	next := make(map[int]protocol.LogicalCPU, len(smp.LogicalCPUs))
	for _, l := range smp.LogicalCPUs {
		if _, dup := next[l.ID]; dup {
			continue
		}
		next[l.ID] = l
		if l.MHz != nil {
			mhz[l.ID] = *l.MHz
		}
		if p, ok := c.logical[l.ID]; ok {
			if v, ok := history.LogicalUtil(p.Busy, p.Total, l.Busy, l.Total); ok {
				util[l.ID] = v
			}
		}
	}
	c.logical = next
	temps := make(map[int]int, len(smp.CPUTemps))
	for _, ct := range smp.CPUTemps {
		if _, dup := temps[ct.ID]; !dup {
			temps[ct.ID] = ct.Temp
		}
	}
	h := recording.HostValues{LogicalUtil: topo.LogicalUtil(util), LogicalMHz: topo.LogicalMHz(mhz), CPUTemp: topo.CPUTemps(temps)}
	if m := smp.Memory; m != nil {
		h.Set(recording.HostMemTotal, m.Total)
		h.Set(recording.HostMemUsed, m.Used)
		h.Set(recording.HostSwapTotal, m.SwapTotal)
		h.Set(recording.HostSwapUsed, m.SwapUsed)
		for _, f := range []struct {
			m recording.HostMetric
			v *uint64
		}{
			{recording.HostMemShared, m.Shared}, {recording.HostMemCompressed, m.Compressed},
			{recording.HostMemBuffers, m.Buffers}, {recording.HostMemCache, m.Cache},
		} {
			if f.v != nil {
				h.Set(f.m, *f.v)
			}
		}
	}
	if l := smp.LoadAvg; l != nil {
		for i, m := range []recording.HostMetric{recording.HostLoad1, recording.HostLoad5, recording.HostLoad15} {
			h.Set(m, uint64(max(math.Round(l[i]*100), 0)))
		}
	}
	ts := float64(smp.TS)
	var cur [3]*uint64
	if p := smp.Pressure; p != nil {
		cur = [3]*uint64{p.CPU, p.IO, p.Memory}
	}
	for i, m := range []recording.HostMetric{recording.HostPressureCPU, recording.HostPressureIO, recording.HostPressureMemory} {
		if cur[i] == nil {
			c.hasPressure[i] = false
			continue
		}
		if c.hasHost && c.hasPressure[i] {
			if v, ok := history.PressurePercent(c.pressure[i], *cur[i], (ts-c.hostTS)*1e6); ok {
				h.Set(m, uint64(v))
			}
		}
		c.pressure[i], c.hasPressure[i] = *cur[i], true
	}
	c.hasHost, c.hostTS = true, ts
	if smp.Tasks != nil {
		h.Set(recording.HostTasks, *smp.Tasks)
	}
	if u := smp.Uptime; u != nil {
		h.Set(recording.HostUptimeMs, uint64(max(math.Round(float64(*u)*1000), 0)))
	}
	return h
}

// processes 以一筆 sample 訊息的 CPU 程序列表更新上一筆, 回傳合併所用的各程序, 含算出的
// CPU 使用率. t 為該筆取樣的時刻 (Unix 微秒), 與記錄檔所用者相同. 識別相同的程序只取第一個,
// 與記錄檔的規則相同.
func (c *cpuTracker) processes(t int64, procs []protocol.CPUProcess) []history.CPUProcInput {
	out := make([]history.CPUProcInput, 0, len(procs))
	seen := make(map[cpuKey]bool, len(procs))
	next := make(map[cpuKey]uint64, len(procs))
	for _, p := range procs {
		k := cpuKey{p.PID, p.StartTime}
		if seen[k] {
			continue
		}
		seen[k] = true
		in := history.CPUProcInput{PID: int64(p.PID), StartTime: int64(p.StartTime), Mem: p.Mem}
		if p.User != "" {
			in.User = &p.User
		}
		if p.Cmd != "" {
			in.Cmd = &p.Cmd
		}
		if p.CPUTimeMs != nil {
			next[k] = *p.CPUTimeMs
			if prev, ok := c.procs[k]; ok && c.hasPrev {
				if v, ok := history.ProcCPUUtil(prev, *p.CPUTimeMs, t-c.prevT); ok {
					in.Util = &v
				}
			}
		}
		out = append(out, in)
	}
	c.procs, c.hasPrev, c.prevT = next, true, t
	return out
}
