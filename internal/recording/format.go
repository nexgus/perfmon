// Package recording 實作記錄檔 (.perfrec) 的寫入與讀取. 格式定義見 docs/recording-format-v2.md,
// 只支援版本 2.
package recording

import (
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"slices"
)

const (
	magic     = "PERFMONR"
	fixedSize = 16

	// version2 為固定區位移 8 的格式版本.
	version2 = 2
)

// Kind 為記錄的種類.
type Kind uint8

const (
	// KindSample 為取樣記錄.
	KindSample Kind = 1
	// KindError 為錯誤記錄, Text 為 error 訊息的文字.
	KindError Kind = 2
	// KindDisconnect 為斷線記錄, Text 為斷線原因.
	KindDisconnect Kind = 5
	// KindGPUProcs 為版本 2 的 GPU 程序變動記錄, 內容在 GPUProcs.
	KindGPUProcs Kind = 6
	// KindCPUProcs 為版本 2 的 CPU 程序變動記錄, 內容在 CPUProcs.
	KindCPUProcs Kind = 7
)

var (
	// ErrNotRecording 表示檔案的識別字串不符.
	ErrNotRecording = errors.New("recording: not a perfrec file (bad magic)")
	// ErrNoDevices 表示 devices 訊息既沒有 GPU, 也沒有 CPU 與記憶體的資料 (協定版本 1),
	// 此時沒有可記錄的裝置, 不建立記錄檔.
	ErrNoDevices = errors.New("recording: devices message has no device to record")
)

// UnsupportedVersionError 表示記錄檔的格式版本不認得.
type UnsupportedVersionError struct {
	Version uint16
}

func (e *UnsupportedVersionError) Error() string {
	return fmt.Sprintf("recording: unsupported format version %d", e.Version)
}

// Header 為說明區的內容.
type Header struct {
	// Host 為該主機的識別, 連接埠為 22 時為 user@addr, 其他連接埠為 user@addr:port.
	Host string
	// TWall0 為本機收到第一次連線第一筆 sample 訊息的時刻, 單位為微秒.
	TWall0 int64
	// TS0 為該筆 sample 訊息的 ts 原值.
	TS0 float64
	// Devices 為第一次連線收到的 devices 訊息原始 JSON.
	Devices json.RawMessage
	// Description 為記錄檔的描述, 空字串表示沒有描述. 寫入時為空字串則不寫入 description 成員.
	Description string
}

type headerJSON struct {
	Host    string          `json:"host"`
	TWall0  int64           `json:"t_wall_0"`
	TS0     float64         `json:"ts_0"`
	Devices json.RawMessage `json:"devices"`
	// Description 為字串; 型別不符時視為沒有描述, 不使檔案無法開啟.
	Description json.RawMessage `json:"description,omitempty"`
}

// description 回傳說明區的描述, 沒有此成員或型別不符時為空字串.
func (h *headerJSON) description() string {
	var s string
	if json.Unmarshal(h.Description, &s) != nil {
		return ""
	}
	return s
}

// GPUSample 為寫入時單張 GPU 的取樣數值, 欄位為 nil 表示該欄位在 sample 訊息中被省略.
type GPUSample struct {
	ID       int
	Util     *int64
	Fan      *int64
	Enc      *int64
	Dec      *int64
	Temp     *int64
	PowerW   *int64
	ClockGPU *int64
	ClockMem *int64
	MemUsed  *uint64
	// SMUtil, SMOccupancy 與 TensorUtil 為 GPM 指標, 只有支援 GPM 的 NVIDIA GPU 有值.
	SMUtil      *int64
	SMOccupancy *int64
	TensorUtil  *int64
}

// Metric 為取樣記錄中單張 GPU 的數值欄位, 其值加 1 即為 GPUValues 訊息的欄位編號.
type Metric uint8

const (
	MetricUtil Metric = iota
	MetricFan
	MetricEnc
	MetricDec
	MetricTemp
	MetricPowerW
	MetricClockGPU
	MetricClockMem
	MetricMemUsed
	MetricSMUtil
	MetricSMOccupancy
	MetricTensorUtil
	numMetrics
)

// GPUValues 為讀取時單張 GPU 的取樣數值. Has 的第 m 個位元為 1 表示 Metric m 有值,
// 無值的欄位其數值為 0.
type GPUValues struct {
	ID       int
	Has      uint16
	Util     int64
	Fan      int64
	Enc      int64
	Dec      int64
	Temp     int64
	PowerW   int64
	ClockGPU int64
	ClockMem int64
	MemUsed  uint64
	// SMUtil, SMOccupancy 與 TensorUtil 為 GPM 指標.
	SMUtil      int64
	SMOccupancy int64
	TensorUtil  int64
}

// Value 回傳欄位 m 的數值與是否有值.
func (g *GPUValues) Value(m Metric) (float64, bool) {
	if g.Has&(1<<m) == 0 {
		return 0, false
	}
	switch m {
	case MetricUtil:
		return float64(g.Util), true
	case MetricFan:
		return float64(g.Fan), true
	case MetricEnc:
		return float64(g.Enc), true
	case MetricDec:
		return float64(g.Dec), true
	case MetricTemp:
		return float64(g.Temp), true
	case MetricPowerW:
		return float64(g.PowerW), true
	case MetricClockGPU:
		return float64(g.ClockGPU), true
	case MetricClockMem:
		return float64(g.ClockMem), true
	case MetricMemUsed:
		return float64(g.MemUsed), true
	case MetricSMUtil:
		return float64(g.SMUtil), true
	case MetricSMOccupancy:
		return float64(g.SMOccupancy), true
	case MetricTensorUtil:
		return float64(g.TensorUtil), true
	}
	return 0, false
}

// Int 回傳欄位 m 的整數值, 無值時為 nil. MemUsed 超過 int64 範圍時亦為 nil, 改用 MemUsed 欄位讀取.
func (g *GPUValues) Int(m Metric) *int64 {
	if g.Has&(1<<m) == 0 {
		return nil
	}
	var v int64
	switch m {
	case MetricUtil:
		v = g.Util
	case MetricFan:
		v = g.Fan
	case MetricEnc:
		v = g.Enc
	case MetricDec:
		v = g.Dec
	case MetricTemp:
		v = g.Temp
	case MetricPowerW:
		v = g.PowerW
	case MetricClockGPU:
		v = g.ClockGPU
	case MetricClockMem:
		v = g.ClockMem
	case MetricSMUtil:
		v = g.SMUtil
	case MetricSMOccupancy:
		v = g.SMOccupancy
	case MetricTensorUtil:
		v = g.TensorUtil
	default:
		return nil
	}
	return &v
}

func (g *GPUValues) set(m Metric, v int64) {
	g.Has |= 1 << m
	switch m {
	case MetricUtil:
		g.Util = v
	case MetricFan:
		g.Fan = v
	case MetricEnc:
		g.Enc = v
	case MetricDec:
		g.Dec = v
	case MetricTemp:
		g.Temp = v
	case MetricPowerW:
		g.PowerW = v
	case MetricClockGPU:
		g.ClockGPU = v
	case MetricClockMem:
		g.ClockMem = v
	case MetricMemUsed:
		g.MemUsed = uint64(v)
	case MetricSMUtil:
		g.SMUtil = v
	case MetricSMOccupancy:
		g.SMOccupancy = v
	case MetricTensorUtil:
		g.TensorUtil = v
	}
}

// SampleValues 依說明區的 GPU 順序 ids 把寫入用的取樣換算為讀取時的數值, 配對規則與
// Writer.AddSample 相同, 以 id 配對, 同一 id 出現多次時取第一個, 缺少的 GPU 所有欄位皆無值.
func SampleValues(ids []int, gpus []GPUSample) []GPUValues {
	byID := make(map[int]*GPUSample, len(gpus))
	for i := range gpus {
		if _, dup := byID[gpus[i].ID]; !dup {
			byID[gpus[i].ID] = &gpus[i]
		}
	}
	out := make([]GPUValues, len(ids))
	for i, id := range ids {
		out[i].ID = id
		g := byID[id]
		if g == nil {
			continue
		}
		for _, mv := range []struct {
			m Metric
			p *int64
		}{
			{MetricUtil, g.Util}, {MetricFan, g.Fan}, {MetricEnc, g.Enc}, {MetricDec, g.Dec},
			{MetricTemp, g.Temp}, {MetricPowerW, g.PowerW}, {MetricClockGPU, g.ClockGPU},
			{MetricClockMem, g.ClockMem}, {MetricSMUtil, g.SMUtil},
			{MetricSMOccupancy, g.SMOccupancy}, {MetricTensorUtil, g.TensorUtil},
		} {
			if mv.p != nil {
				out[i].set(mv.m, *mv.p)
			}
		}
		if g.MemUsed != nil {
			out[i].Has |= 1 << MetricMemUsed
			out[i].MemUsed = *g.MemUsed
		}
	}
	return out
}

// Record 為讀取端取得的一筆記錄.
type Record struct {
	Kind Kind
	// Time 為時刻, 單位為微秒.
	Time int64
	// IntervalMS 為取樣間隔 (毫秒), 僅取樣記錄有值.
	IntervalMS uint32
	// GPUs 僅取樣記錄有值, 順序與說明區 devices.gpus 相同.
	GPUs []GPUValues
	// Host 僅取樣記錄有值, 為主機整體的數值.
	Host HostValues
	// Text 僅錯誤記錄與斷線記錄有值, 為完整文字.
	Text string
	// GPUProcs 僅 GPU 程序變動記錄有值.
	GPUProcs []GPUProc
	// CPUProcs 僅 CPU 程序變動記錄有值.
	CPUProcs []CPUProc
}

var le = binary.LittleEndian

type devicesInfo struct {
	GPUs []struct {
		ID *int `json:"id"`
	} `json:"gpus"`
}

// parseGPUIDs 取出 devices 訊息各 GPU 的 id. strict 為真時缺少 id 即回報錯誤.
func parseGPUIDs(devices json.RawMessage, strict bool) ([]int, error) {
	var d devicesInfo
	if err := json.Unmarshal(devices, &d); err != nil {
		return nil, fmt.Errorf("recording: invalid devices message: %w", err)
	}
	ids := make([]int, len(d.GPUs))
	for i, g := range d.GPUs {
		switch {
		case g.ID != nil:
			ids[i] = *g.ID
		case strict:
			return nil, fmt.Errorf("recording: devices.gpus[%d] has no id", i)
		default:
			ids[i] = i
		}
	}
	return ids, nil
}

// HostMetric 為取樣記錄中主機整體的單值欄位, 其值加 5 即為 Sample 訊息的欄位編號.
type HostMetric uint8

const (
	HostMemTotal HostMetric = iota
	HostMemUsed
	HostSwapTotal
	HostSwapUsed
	// HostLoad1, HostLoad5 與 HostLoad15 為平均負載乘以 100 後四捨五入的整數.
	HostLoad1
	HostLoad5
	HostLoad15
	// HostMemShared, HostMemCompressed, HostMemBuffers 與 HostMemCache 為記憶體已使用量的分項,
	// 單位為位元組.
	HostMemShared
	HostMemCompressed
	HostMemBuffers
	HostMemCache
	// HostPressureCPU, HostPressureIO 與 HostPressureMemory 為 CPU, I/O 與記憶體的壓力, 單位為
	// 百分比, 由本機以同一次連線相鄰兩筆 sample 訊息的累計停滯時間算出.
	HostPressureCPU
	HostPressureIO
	HostPressureMemory
	// HostTasks 為程序與執行緒總數.
	HostTasks
	// HostUptimeMs 為開機至今的時間, 單位為毫秒. 寫入時只保留每個區塊的第一筆取樣與每次連線的
	// 第一筆取樣, 作為開機時間的錨點 (見 Writer.AddRecord); 讀取時由 ExpandUptime 展開為每筆取樣
	// 的開機時間.
	HostUptimeMs
	numHostMetrics
)

// HostValues 為取樣記錄中主機整體的數值, 即 Sample 訊息編號 3 至 24 的欄位.
type HostValues struct {
	// LogicalUtil 為各邏輯 CPU 的使用率, 順序與 Topology.Logical 相同, 沒有使用率者為 -1.
	// 所有邏輯 CPU 皆沒有使用率時為 nil. 讀取時長度依檔案所存者而定, 超出長度的邏輯 CPU
	// 視為沒有使用率.
	LogicalUtil []int32
	// CPUTemp 為各實體 CPU 的封裝溫度 (攝氏度), 順序與 Topology.CPUs 相同, 沒有溫度者為 -1;
	// LogicalMHz 為各邏輯 CPU 的時脈 (MHz), 順序與 Topology.Logical 相同, 沒有時脈者為 -1.
	// 兩者於全部沒有數值時為 nil, 讀取時超出長度者視為沒有數值, 寫法皆與 LogicalUtil 相同.
	// 加入這兩項之前的記錄檔皆為 nil.
	CPUTemp    []int32
	LogicalMHz []int32
	// Has 的第 m 個位元為 1 表示 HostMetric m 有值, 無值者其數值為 0.
	Has           uint32
	MemTotal      uint64
	MemUsed       uint64
	SwapTotal     uint64
	SwapUsed      uint64
	Load1         uint64
	Load5         uint64
	Load15        uint64
	MemShared     uint64
	MemCompressed uint64
	MemBuffers    uint64
	MemCache      uint64
	PressureCPU   uint64
	PressureIO    uint64
	PressureMem   uint64
	Tasks         uint64
	UptimeMs      uint64
}

// Value 回傳欄位 m 的數值與是否有值.
func (h *HostValues) Value(m HostMetric) (uint64, bool) {
	if h.Has&(1<<m) == 0 {
		return 0, false
	}
	return *h.field(m), true
}

// Set 設定欄位 m 的數值.
func (h *HostValues) Set(m HostMetric, v uint64) {
	if m >= numHostMetrics {
		return
	}
	h.Has |= 1 << m
	*h.field(m) = v
}

func (h *HostValues) field(m HostMetric) *uint64 {
	switch m {
	case HostMemTotal:
		return &h.MemTotal
	case HostMemUsed:
		return &h.MemUsed
	case HostSwapTotal:
		return &h.SwapTotal
	case HostSwapUsed:
		return &h.SwapUsed
	case HostLoad1:
		return &h.Load1
	case HostLoad5:
		return &h.Load5
	case HostLoad15:
		return &h.Load15
	case HostMemShared:
		return &h.MemShared
	case HostMemCompressed:
		return &h.MemCompressed
	case HostMemBuffers:
		return &h.MemBuffers
	case HostMemCache:
		return &h.MemCache
	case HostPressureCPU:
		return &h.PressureCPU
	case HostPressureIO:
		return &h.PressureIO
	case HostPressureMemory:
		return &h.PressureMem
	case HostTasks:
		return &h.Tasks
	}
	return &h.UptimeMs
}

// Clear 把欄位 m 設為無值.
func (h *HostValues) Clear(m HostMetric) {
	if m >= numHostMetrics {
		return
	}
	h.Has &^= 1 << m
	*h.field(m) = 0
}

// ExpandUptime 把一個區塊內的開機時間錨點展開為每筆取樣的開機時間, recs 為該區塊依檔案順序的
// 記錄. 某筆取樣的開機時間為同一次連線中該筆或其前最接近的帶有錨點的取樣的值, 加上兩筆取樣時刻
// 的差值 (四捨五入至毫秒), 結果小於 0 時以 0 計; 區塊內的連線分界為斷線記錄. 找不到錨點的取樣
// 沒有開機時間.
func ExpandUptime(recs []Record) {
	has := false
	var at int64
	var ms uint64
	for k := range recs {
		r := &recs[k]
		switch r.Kind {
		case KindDisconnect:
			has = false
		case KindSample:
			if v, ok := r.Host.Value(HostUptimeMs); ok {
				has, at, ms = true, r.Time, v
			} else if has {
				r.Host.Set(HostUptimeMs, uptimeAt(ms, r.Time-at))
			}
		}
	}
}

// uptimeAt 回傳錨點的值 ms 加上 d 微秒的開機時間, 四捨五入至毫秒, 不小於 0.
func uptimeAt(ms uint64, d int64) uint64 {
	if d >= 0 {
		return ms + uint64((d+500)/1000)
	}
	back := uint64((-d + 500) / 1000)
	if back > ms {
		return 0
	}
	return ms - back
}

// Util 回傳第 i 個邏輯 CPU (Topology.Logical 的索引) 的使用率; 沒有使用率時 ok 為假.
func (h *HostValues) Util(i int) (v int32, ok bool) {
	return indexed(h.LogicalUtil, i)
}

// Temp 回傳第 i 顆實體 CPU (Topology.CPUs 的索引) 的封裝溫度; 沒有溫度時 ok 為假.
func (h *HostValues) Temp(i int) (v int32, ok bool) {
	return indexed(h.CPUTemp, i)
}

// MHz 回傳第 i 個邏輯 CPU (Topology.Logical 的索引) 的時脈; 沒有時脈時 ok 為假.
func (h *HostValues) MHz(i int) (v int32, ok bool) {
	return indexed(h.LogicalMHz, i)
}

// indexed 回傳 vals 的第 i 個元素; 超出長度或為負數 (沒有數值) 時 ok 為假.
func indexed(vals []int32, i int) (v int32, ok bool) {
	if i < 0 || i >= len(vals) || vals[i] < 0 {
		return 0, false
	}
	return vals[i], true
}

// CPUInfo 為說明區 devices.cpus 的一顆實體 CPU.
type CPUInfo struct {
	ID int
	// Logical 為其邏輯 CPU 於 Topology.Logical 的索引, 依全域編號遞增.
	Logical []int
}

// Topology 為說明區 devices 訊息中與 CPU 及記憶體有關的內容.
type Topology struct {
	// HostMetrics 表示 devices 訊息的協定版本為 2 以上, 即該主機有記憶體裝置與主機整體的
	// 數值; 協定版本 1 的遠端程式與加入 CPU 監看之前的記錄檔為假.
	HostMetrics bool
	// CPUs 為各實體 CPU, 依編號遞增; 編號重複者只取第一個.
	CPUs []CPUInfo
	// Logical 為全部邏輯 CPU 的全域編號, 遞增且不重複, 即 logical_cpu_util 的順序.
	Logical []int
}

type topologyJSON struct {
	Protocol int `json:"protocol"`
	CPUs     []struct {
		ID          *int  `json:"id"`
		LogicalCPUs []int `json:"logical_cpus"`
	} `json:"cpus"`
}

// ParseTopology 自 devices 訊息取出實體 CPU 與邏輯 CPU 的組成. 沒有 id 的實體 CPU 與
// 負數的邏輯 CPU 編號略過; 同一個邏輯 CPU 列於多顆實體 CPU 時歸於編號最小者.
func ParseTopology(devices json.RawMessage) (Topology, error) {
	var d topologyJSON
	if err := json.Unmarshal(devices, &d); err != nil {
		return Topology{}, fmt.Errorf("recording: invalid devices message: %w", err)
	}
	t := Topology{HostMetrics: d.Protocol >= 2}
	owner := map[int]int{}
	seenCPU := map[int]bool{}
	type cpu struct {
		id      int
		logical []int
	}
	var cpus []cpu
	for _, c := range d.CPUs {
		if c.ID == nil || seenCPU[*c.ID] {
			continue
		}
		seenCPU[*c.ID] = true
		cpus = append(cpus, cpu{id: *c.ID, logical: c.LogicalCPUs})
	}
	slices.SortFunc(cpus, func(a, b cpu) int { return a.id - b.id })
	for _, c := range cpus {
		for _, l := range c.logical {
			if _, ok := owner[l]; !ok && l >= 0 {
				owner[l] = c.id
			}
		}
	}
	for l := range owner {
		t.Logical = append(t.Logical, l)
	}
	slices.Sort(t.Logical)
	index := make(map[int]int, len(t.Logical))
	for i, l := range t.Logical {
		index[l] = i
	}
	for _, c := range cpus {
		info := CPUInfo{ID: c.id, Logical: []int{}}
		for _, l := range c.logical {
			if i, ok := index[l]; ok && owner[l] == c.id && !slices.Contains(info.Logical, i) {
				info.Logical = append(info.Logical, i)
			}
		}
		slices.Sort(info.Logical)
		t.CPUs = append(t.CPUs, info)
	}
	return t, nil
}

// SameDevices 回報兩個組成的 CPU 與記憶體部分是否相同, 即是否有主機整體的數值, 邏輯 CPU
// 的全域編號及其所屬的實體 CPU 皆相同. 自動重新連線時以此判斷能否接續原記錄檔.
func (t Topology) SameDevices(o Topology) bool {
	if t.HostMetrics != o.HostMetrics || !slices.Equal(t.Logical, o.Logical) || len(t.CPUs) != len(o.CPUs) {
		return false
	}
	for i := range t.CPUs {
		if t.CPUs[i].ID != o.CPUs[i].ID || !slices.Equal(t.CPUs[i].Logical, o.CPUs[i].Logical) {
			return false
		}
	}
	return true
}

// LogicalUtil 依 t.Logical 的順序排列 util (以邏輯 CPU 的全域編號為鍵) 的使用率, 沒有使用率
// 者為 -1; 全部沒有使用率時回傳 nil. util 中不在 t.Logical 的邏輯 CPU 不列入.
func (t Topology) LogicalUtil(util map[int]int) []int32 {
	return arrange(t.Logical, util)
}

// LogicalMHz 依 t.Logical 的順序排列 mhz (以邏輯 CPU 的全域編號為鍵) 的時脈, 寫法與 LogicalUtil
// 相同.
func (t Topology) LogicalMHz(mhz map[int]int) []int32 {
	return arrange(t.Logical, mhz)
}

// CPUTemps 依 t.CPUs 的順序排列 temps (以實體 CPU 的編號為鍵) 的溫度, 沒有溫度者為 -1; 全部沒有
// 溫度時回傳 nil. 負數的溫度記為 0, 因記錄檔的欄位不可為負數.
func (t Topology) CPUTemps(temps map[int]int) []int32 {
	ids := make([]int, len(t.CPUs))
	for i, c := range t.CPUs {
		ids[i] = c.ID
	}
	return arrange(ids, temps)
}

// arrange 依 keys 的順序排列 vals 的數值, 沒有數值者為 -1, 數值限制於 0 至 math.MaxInt32; 全部
// 沒有數值時回傳 nil.
func arrange(keys []int, vals map[int]int) []int32 {
	var out []int32
	for i, k := range keys {
		v, ok := vals[k]
		if !ok {
			continue
		}
		if out == nil {
			out = make([]int32, len(keys))
			for j := range out {
				out[j] = -1
			}
		}
		out[i] = int32(min(max(v, 0), math.MaxInt32))
	}
	return out
}
