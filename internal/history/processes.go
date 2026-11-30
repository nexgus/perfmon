package history

import (
	"encoding/json"
	"fmt"
	"slices"

	"perfmon/internal/recording"
)

// ProcessList 為某次取樣的程序卡片內容. Time 為該次取樣的時刻 (Unix 微秒), Processes 為
// 合併後的各列, 見 MergeProcesses.
type ProcessList struct {
	Time      int64     `json:"time"`
	Processes []Process `json:"processes"`
}

// ProcessesAt 回傳記錄檔中時刻不晚於 t 的最近一次取樣 (含 t) 的程序列表; 沒有, 或該次取樣的
// 程序列表因檔案損壞而無法還原時回傳 nil.
//
// GPU 程序帶有整數成員 util 時原樣採用; 沒有 util 而有累計值 (Intel 與 AMD) 者, 以該次與前一次
// 取樣的列表相減算出 (5.4). CPU 程序的 CPU 使用率以兩次取樣的累計 CPU 時間相減算出, 見
// ProcCPUUtil. 兩者皆與監看畫面的算法相同; 沒有前一次取樣, 兩次之間有斷線記錄, 該程序不在
// 前一次的列表內, 或累計值減少時沒有使用率.
func ProcessesAt(path string, t int64) (*ProcessList, error) {
	f, err := recording.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	cur, prev, err := f.ProcessesAt(t)
	if err != nil || cur == nil {
		return nil, err
	}
	gpuJSON := cur.Procs
	var prevCPU map[cpuKey]uint64
	if prev != nil {
		gpuJSON = addComputedUtil(gpuJSON, prev.Procs, cur.Time-prev.Time)
		prevCPU = cpuTimes(prev.CPUProcs)
	}
	cpu := make([]CPUProcInput, len(cur.CPUProcs))
	for i, p := range cur.CPUProcs {
		in := CPUProcInput{PID: p.PID, StartTime: p.StartTime, User: p.User, Cmd: p.Cmd, Mem: p.Mem}
		if prev != nil && p.CPUTimeMS != nil {
			if ms, ok := prevCPU[cpuKey{p.PID, p.StartTime}]; ok {
				if v, ok := ProcCPUUtil(ms, *p.CPUTimeMS, cur.Time-prev.Time); ok {
					in.Util = &v
				}
			}
		}
		cpu[i] = in
	}
	return &ProcessList{Time: cur.Time, Processes: MergeProcesses(cpu, gpuInputs(gpuJSON))}, nil
}

// cpuKey 以程序編號與啟動時刻識別 CPU 程序.
type cpuKey struct{ pid, start int64 }

// cpuTimes 回傳各 CPU 程序有值的累計 CPU 時間.
func cpuTimes(procs []recording.CPUProc) map[cpuKey]uint64 {
	out := make(map[cpuKey]uint64, len(procs))
	for _, p := range procs {
		if p.CPUTimeMS != nil {
			out[cpuKey{p.PID, p.StartTime}] = *p.CPUTimeMS
		}
	}
	return out
}

// gpuInputs 把還原出的 GPU 程序列表 (JSON 陣列) 轉為合併的輸入. 成員型別不符者視為取不到.
func gpuInputs(list json.RawMessage) []GPUProcInput {
	var elems []json.RawMessage
	if json.Unmarshal(list, &elems) != nil {
		return nil
	}
	out := make([]GPUProcInput, 0, len(elems))
	for _, raw := range elems {
		var e struct {
			GPU  int             `json:"gpu"`
			PID  int64           `json:"pid"`
			User json.RawMessage `json:"user"`
			Cmd  json.RawMessage `json:"cmd"`
			Util json.RawMessage `json:"util"`
			Mem  json.RawMessage `json:"mem"`
		}
		if json.Unmarshal(raw, &e) != nil {
			continue
		}
		in := GPUProcInput{GPU: e.GPU, PID: e.PID}
		_ = json.Unmarshal(e.User, &in.User)
		_ = json.Unmarshal(e.Cmd, &in.Cmd)
		var util int
		if json.Unmarshal(e.Util, &util) == nil && e.Util != nil {
			in.Util = &util
		}
		var mem uint64
		if json.Unmarshal(e.Mem, &mem) == nil && e.Mem != nil {
			in.Mem = &mem
		}
		out = append(out, in)
	}
	return out
}

// procElem 為程序記錄中一個元素供換算使用率的成員.
type procElem struct {
	GPU            int               `json:"gpu"`
	PID            int               `json:"pid"`
	Util           *int              `json:"util"`
	Engines        map[string]uint64 `json:"engines"`
	EngineCapacity map[string]uint64 `json:"engine_capacity"`
	Cycles         map[string]uint64 `json:"cycles"`
	TotalCycles    map[string]uint64 `json:"total_cycles"`
}

func (e procElem) counters() Counters {
	return Counters{Engines: e.Engines, Capacity: e.EngineCapacity, Cycles: e.Cycles, TotalCycles: e.TotalCycles}
}

// addComputedUtil 對 cur 中沒有 util 而有累計值的元素, 以 prev 中同一個程序相減算出
// util 並加入. dtUS 為兩筆程序記錄相隔的微秒數. 沒有元素需要變更時回傳原內容.
func addComputedUtil(cur, prev json.RawMessage, dtUS int64) json.RawMessage {
	var curElems, prevElems []json.RawMessage
	if json.Unmarshal(cur, &curElems) != nil || json.Unmarshal(prev, &prevElems) != nil {
		return cur
	}
	type key struct{ gpu, pid int }
	prevByKey := map[key]Counters{}
	for _, raw := range prevElems {
		var e procElem
		if json.Unmarshal(raw, &e) == nil {
			prevByKey[key{e.GPU, e.PID}] = e.counters()
		}
	}
	changed := false
	for i, raw := range curElems {
		var e procElem
		if json.Unmarshal(raw, &e) != nil || e.Util != nil || (len(e.Engines) == 0 && len(e.Cycles) == 0) {
			continue
		}
		p, ok := prevByKey[key{e.GPU, e.PID}]
		if !ok {
			continue
		}
		v, ok := ProcUtil(p, e.counters(), float64(dtUS)*1000)
		if !ok || len(raw) < 2 || raw[len(raw)-1] != '}' {
			continue
		}
		withUtil := append(slices.Clone(raw[:len(raw)-1]), fmt.Sprintf(`,"util":%d}`, v)...)
		curElems[i] = withUtil
		changed = true
	}
	if !changed {
		return cur
	}
	out := []byte{'['}
	for i, e := range curElems {
		if i > 0 {
			out = append(out, ',')
		}
		out = append(out, e...)
	}
	return append(out, ']')
}
