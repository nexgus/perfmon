package history

import (
	"math"
	"slices"

	"perfmon/internal/recording"
)

// maximaFields 為整個記錄檔最大值所涵蓋的欄位.
var maximaFields = []Field{
	FieldUtil, FieldSMUtil, FieldSMOccupancy, FieldTensorUtil, FieldMemUsed, FieldTemp, FieldFan,
	FieldPowerW, FieldClockGPU, FieldClockMem,
}

// maximaMetrics 為 maximaFields 各欄位對應的記錄檔數值欄位.
var maximaMetrics = metricsOf(maximaFields)

// FieldMax 為單一裝置單一數值於整個記錄檔的最大值. Runs 為最大值的出現處, 依時刻遞增,
// 每個元素為 [起, 迄] 兩筆取樣的時刻 (Unix 微秒). Total 只用於記憶體裝置的 mem 與 swap, 為
// 第一處出現處第一筆取樣的總量 (位元組), 該筆取不到總量時省略; 其餘數值一律省略.
type FieldMax struct {
	Value float64    `json:"value"`
	Runs  [][2]int64 `json:"runs"`
	Total *uint64    `json:"total,omitempty"`
}

// GPUMaxima 為單張 GPU 各欄位的最大值. 整個記錄檔沒有任何數值的欄位不在 Fields 之中.
type GPUMaxima struct {
	ID     int                 `json:"id"`
	Fields map[Field]*FieldMax `json:"fields"`
}

// CPUMaxima 為一顆實體 CPU 的最大值. Util 為 UTIL (見 CPUUtil) 的最大值, Temp 為封裝溫度
// (攝氏度) 的最大值, Clock 為時脈 (MHz, 見 CPUClock) 的最大值; 整個記錄檔皆沒有數值者為 null.
type CPUMaxima struct {
	ID    int       `json:"id"`
	Util  *FieldMax `json:"util"`
	Temp  *FieldMax `json:"temp"`
	Clock *FieldMax `json:"clock"`
}

// MemoryMaxima 為記憶體裝置的最大值. Mem 與 Swap 為記憶體與 swap 已使用量 (位元組) 的最大值,
// 附第一處出現處的總量. 整個記錄檔皆沒有數值者為 null.
type MemoryMaxima struct {
	Mem  *FieldMax `json:"mem"`
	Swap *FieldMax `json:"swap"`
}

// SystemMaxima 為系統的最大值. PressureCPU, PressureIO 與 PressureMemory 為三項壓力 (百分比)
// 的最大值, Load 為 1 分鐘平均負載的最大值, Tasks 為程序與執行緒總數的最大值. 開機時間的最大值
// 必為最後一筆, 不列入. 整個記錄檔皆沒有數值者為 null.
type SystemMaxima struct {
	PressureCPU    *FieldMax `json:"pressure_cpu"`
	PressureIO     *FieldMax `json:"pressure_io"`
	PressureMemory *FieldMax `json:"pressure_memory"`
	Load           *FieldMax `json:"load"`
	Tasks          *FieldMax `json:"tasks"`
}

// MaximaResult 為整個記錄檔的最大值. CPUs 與 GPUs 依 id 遞增; 記錄檔沒有 CPU 的資料時 CPUs
// 為空陣列, 沒有記憶體的資料 (協定版本 1 與加入 CPU 監看之前的記錄檔) 時 Memory 與 System 為
// null. 加入系統小卡之前的協定版本 2 記錄檔, System 照常提供, 只有 Load 可能有值.
type MaximaResult struct {
	System *SystemMaxima `json:"system"`
	CPUs   []CPUMaxima   `json:"cpus"`
	Memory *MemoryMaxima `json:"memory"`
	GPUs   []GPUMaxima   `json:"gpus"`
}

// maxTracker 為單一欄位掃描中的狀態.
type maxTracker struct {
	has  bool
	max  float64
	runs [][2]int64
	// open 為真時, 前一筆取樣屬於 runs 的最後一處, 本筆取樣同值即可延長該處.
	open bool
	// total 與 hasTotal 為第一處出現處第一筆取樣的總量, 只用於記憶體與 swap.
	total    uint64
	hasTotal bool
}

// result 回傳最大值; 整個記錄檔皆沒有數值時為 nil.
func (m *maxTracker) result(withTotal bool) *FieldMax {
	if !m.has {
		return nil
	}
	r := &FieldMax{Value: m.max, Runs: m.runs}
	if withTotal && m.hasTotal {
		total := m.total
		r.Total = &total
	}
	return r
}

// addTotal 與 add 相同, 另於出現新的最大值時記下該筆取樣的總量.
func (m *maxTracker) addTotal(v float64, t int64, broken bool, total uint64, hasTotal bool) {
	if !m.has || v > m.max {
		m.total, m.hasTotal = total, hasTotal
	}
	m.add(v, t, broken)
}

// skip 表示該筆取樣沒有數值, 出現處於此結束.
func (m *maxTracker) skip() { m.open = false }

func (m *maxTracker) add(v float64, t int64, broken bool) {
	switch {
	case !m.has || v > m.max:
		m.has, m.max = true, v
		m.runs = [][2]int64{{t, t}}
		m.open = true
	case v == m.max:
		if m.open && !broken {
			m.runs[len(m.runs)-1][1] = t
		} else {
			m.runs = append(m.runs, [2]int64{t, t})
			m.open = true
		}
	default:
		m.open = false
	}
}

// Maxima 掃描記錄檔的全部取樣一次, 回傳每張 GPU 每個欄位的最大值與出現處. 數值等於最大值
// 的連續取樣為一處, 下一筆取樣的該欄位數值不同或無值, 或兩筆取樣之間有斷線記錄時斷開.
// 數值與曲線查詢未降採樣時回傳的原始取樣值相同. 記憶體用量不隨取樣筆數增加, 出現處清單
// 除外.
func Maxima(path string) (*MaximaResult, error) {
	f, err := recording.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	ids := f.GPUIDs()
	tr := make([][]maxTracker, len(ids))
	for i := range tr {
		tr[i] = make([]maxTracker, len(maximaFields))
	}
	topo := f.Topology()
	// cpuTr 的每個元素依序為該實體 CPU 的 UTIL, 溫度與時脈.
	cpuTr := make([][3]maxTracker, len(topo.CPUs))
	var memTr, swapTr maxTracker
	// sysTr 依序為三項壓力, 1 分鐘平均負載與程序與執行緒總數.
	var sysTr [5]maxTracker
	sysMetrics := [5]recording.HostMetric{recording.HostPressureCPU, recording.HostPressureIO,
		recording.HostPressureMemory, recording.HostLoad1, recording.HostTasks}
	it, err := f.SeekTime(math.MinInt64, false)
	if err != nil {
		return nil, err
	}
	broken := false
	for {
		recs, ok, err := it.Next()
		if err != nil {
			return nil, err
		}
		if !ok {
			break
		}
		for k := range recs {
			rec := &recs[k]
			switch rec.Kind {
			case recording.KindDisconnect:
				broken = true
			case recording.KindSample:
				for gi := range rec.GPUs {
					if gi >= len(tr) {
						break
					}
					for fi, m := range maximaMetrics {
						if v, ok := rec.GPUs[gi].Value(m); ok {
							tr[gi][fi].add(v, rec.Time, broken)
						} else {
							tr[gi][fi].open = false
						}
					}
				}
				h := &rec.Host
				for ci, c := range topo.CPUs {
					for k, v := range cpuValues(h, ci, c) {
						if v.ok {
							cpuTr[ci][k].add(v.v, rec.Time, broken)
						} else {
							cpuTr[ci][k].skip()
						}
					}
				}
				for _, mt := range []struct {
					tr           *maxTracker
					value, total recording.HostMetric
				}{{&memTr, recording.HostMemUsed, recording.HostMemTotal}, {&swapTr, recording.HostSwapUsed, recording.HostSwapTotal}} {
					if v, ok := h.Value(mt.value); ok {
						total, hasTotal := h.Value(mt.total)
						mt.tr.addTotal(float64(v), rec.Time, broken, total, hasTotal)
					} else {
						mt.tr.skip()
					}
				}
				for si, m := range sysMetrics {
					x, ok := systemValue(h, m)
					if !ok {
						sysTr[si].skip()
						continue
					}
					sysTr[si].add(x, rec.Time, broken)
				}
				broken = false
			}
		}
	}
	res := &MaximaResult{CPUs: make([]CPUMaxima, len(topo.CPUs)), GPUs: make([]GPUMaxima, 0, len(ids))}
	for ci, c := range topo.CPUs {
		res.CPUs[ci] = CPUMaxima{ID: c.ID, Util: cpuTr[ci][0].result(false), Temp: cpuTr[ci][1].result(false),
			Clock: cpuTr[ci][2].result(false)}
	}
	if topo.HostMetrics {
		res.Memory = &MemoryMaxima{Mem: memTr.result(true), Swap: swapTr.result(true)}
		res.System = &SystemMaxima{PressureCPU: sysTr[0].result(false), PressureIO: sysTr[1].result(false),
			PressureMemory: sysTr[2].result(false), Load: sysTr[3].result(false), Tasks: sysTr[4].result(false)}
	}
	seen := map[int]bool{}
	for gi, id := range ids {
		if seen[id] {
			continue
		}
		seen[id] = true
		g := GPUMaxima{ID: id, Fields: map[Field]*FieldMax{}}
		for fi, fld := range maximaFields {
			if m := &tr[gi][fi]; m.has {
				g.Fields[fld] = &FieldMax{Value: m.max, Runs: m.runs}
			}
		}
		res.GPUs = append(res.GPUs, g)
	}
	slices.SortFunc(res.GPUs, func(a, b GPUMaxima) int { return a.ID - b.ID })
	return res, nil
}

// optValue 為可能沒有的數值.
type optValue struct {
	v  float64
	ok bool
}

// cpuValues 回傳第 ci 顆實體 CPU (Topology.CPUs 的索引, 組成為 c) 於一筆取樣的 UTIL, 溫度與時脈,
// 與曲線查詢的數值相同. Maxima 與 HostMaxTracker 共用.
func cpuValues(h *recording.HostValues, ci int, c recording.CPUInfo) [3]optValue {
	var out [3]optValue
	if v, ok := CPUUtil(h.LogicalUtil, c.Logical); ok {
		out[0] = optValue{float64(v), true}
	}
	if v, ok := h.Temp(ci); ok {
		out[1] = optValue{float64(v), true}
	}
	if v, ok := CPUClock(h.LogicalMHz, c.Logical); ok {
		out[2] = optValue{float64(v), true}
	}
	return out
}

// systemValue 回傳系統欄位 m 於一筆取樣的數值, 平均負載還原為原值, 與曲線查詢的數值相同.
func systemValue(h *recording.HostValues, m recording.HostMetric) (float64, bool) {
	if m == recording.HostLoad1 {
		return load1(h)
	}
	v, ok := h.Value(m)
	return float64(v), ok
}

// HostFileMax 為寫入中的記錄檔至目前為止實體 CPU 與系統的換算曲線 (docs/perfmon-design.md 6.2 的
// "曲線圖") 的最大值, 不含出現處, 數值與 Maxima 相同. CPUs 依實體 CPU 的編號遞增; 記錄檔沒有 CPU
// 的資料時為空陣列. System 於沒有主機整體的數值 (協定版本 1) 時為 null.
type HostFileMax struct {
	CPUs   []CPUFileMax   `json:"cpus"`
	System *SystemFileMax `json:"system"`
}

// CPUFileMax 為一顆實體 CPU 的換算曲線的最大值. Temp 為封裝溫度 (攝氏度), Clock 為時脈 (MHz);
// 至目前為止皆沒有數值者為 null.
type CPUFileMax struct {
	ID    int      `json:"id"`
	Temp  *float64 `json:"temp"`
	Clock *float64 `json:"clock"`
}

// SystemFileMax 為系統的換算曲線的最大值. Load 為 1 分鐘平均負載的原值, Tasks 為程序與執行緒
// 總數; 至目前為止皆沒有數值者為 null.
type SystemFileMax struct {
	Load  *float64 `json:"load"`
	Tasks *float64 `json:"tasks"`
}

// HostMaxTracker 逐筆累計寫入中記錄檔的取樣, 維護 HostFileMax, 用法與 MaxTracker 相同. 不可
// 同時由多個 goroutine 使用.
type HostMaxTracker struct {
	topo recording.Topology
	// cpu 的每個元素依序為該實體 CPU 的溫度與時脈, sys 依序為 1 分鐘平均負載與程序與執行緒總數.
	cpu [][2]optValue
	sys [2]optValue
}

// hostMaxMetrics 為 HostMaxTracker 所累計的系統欄位, 順序與 HostMaxTracker.sys 相同.
var hostMaxMetrics = [2]recording.HostMetric{recording.HostLoad1, recording.HostTasks}

// NewHostMaxTracker 回傳尚未累計任何取樣的 HostMaxTracker, topo 為記錄檔的組成.
func NewHostMaxTracker(topo recording.Topology) *HostMaxTracker {
	return &HostMaxTracker{topo: topo, cpu: make([][2]optValue, len(topo.CPUs))}
}

// Add 累計一筆記錄; 取樣以外的記錄不影響最大值.
func (m *HostMaxTracker) Add(rec *recording.Record) {
	if rec.Kind != recording.KindSample {
		return
	}
	h := &rec.Host
	for ci, c := range m.topo.CPUs {
		vals := cpuValues(h, ci, c)
		for k, v := range vals[1:] {
			raiseTo(&m.cpu[ci][k], v)
		}
	}
	for k, metric := range hostMaxMetrics {
		x, ok := systemValue(h, metric)
		raiseTo(&m.sys[k], optValue{x, ok})
	}
}

// raiseTo 於 v 有數值且大於 dst (或 dst 尚無數值) 時以 v 取代 dst.
func raiseTo(dst *optValue, v optValue) {
	if v.ok && (!dst.ok || v.v > dst.v) {
		*dst = v
	}
}

// Result 回傳目前的最大值.
func (m *HostMaxTracker) Result() *HostFileMax {
	ptr := func(v optValue) *float64 {
		if !v.ok {
			return nil
		}
		x := v.v
		return &x
	}
	out := &HostFileMax{CPUs: make([]CPUFileMax, len(m.topo.CPUs))}
	for ci, c := range m.topo.CPUs {
		out.CPUs[ci] = CPUFileMax{ID: c.ID, Temp: ptr(m.cpu[ci][0]), Clock: ptr(m.cpu[ci][1])}
	}
	if m.topo.HostMetrics {
		out.System = &SystemFileMax{Load: ptr(m.sys[0]), Tasks: ptr(m.sys[1])}
	}
	return out
}

// GPUFileMax 為單張 GPU 各欄位於整個記錄檔至目前為止的最大值, 不含出現處. 沒有任何數值
// 的欄位不在 Fields 之中.
type GPUFileMax struct {
	ID     int               `json:"id"`
	Fields map[Field]float64 `json:"fields"`
}

// MaxTracker 逐筆累計寫入中記錄檔的取樣, 維護每張 GPU 每個欄位的最大值, 數值與 Maxima
// 相同但不記錄出現處. 每筆取樣的累計成本與記錄檔長度無關. 不可同時由多個 goroutine 使用.
type MaxTracker struct {
	ids []int
	max [][]float64
	has [][]bool
}

// NewMaxTracker 回傳尚未累計任何取樣的 MaxTracker, ids 為記錄檔的 GPU 順序.
func NewMaxTracker(ids []int) *MaxTracker {
	m := &MaxTracker{ids: slices.Clone(ids), max: make([][]float64, len(ids)), has: make([][]bool, len(ids))}
	for i := range ids {
		m.max[i] = make([]float64, len(maximaFields))
		m.has[i] = make([]bool, len(maximaFields))
	}
	return m
}

// Add 累計一筆記錄; 取樣以外的記錄不影響最大值. rec.GPUs 須依記錄檔的 GPU 順序排列.
func (m *MaxTracker) Add(rec *recording.Record) {
	if rec.Kind != recording.KindSample {
		return
	}
	for gi := range rec.GPUs {
		if gi >= len(m.ids) {
			break
		}
		for fi, mt := range maximaMetrics {
			if v, ok := rec.GPUs[gi].Value(mt); ok && (!m.has[gi][fi] || v > m.max[gi][fi]) {
				m.has[gi][fi], m.max[gi][fi] = true, v
			}
		}
	}
}

// Result 回傳目前的最大值, GPU 依 id 遞增; 重複的 GPU id 只取第一張, 與 Maxima 相同.
func (m *MaxTracker) Result() []GPUFileMax {
	out := make([]GPUFileMax, 0, len(m.ids))
	seen := map[int]bool{}
	for gi, id := range m.ids {
		if seen[id] {
			continue
		}
		seen[id] = true
		g := GPUFileMax{ID: id, Fields: map[Field]float64{}}
		for fi, fld := range maximaFields {
			if m.has[gi][fi] {
				g.Fields[fld] = m.max[gi][fi]
			}
		}
		out = append(out, g)
	}
	slices.SortFunc(out, func(a, b GPUFileMax) int { return a.ID - b.ID })
	return out
}

// SampleGPU 為單筆取樣中單張 GPU 的數值, 無值的欄位為 nil.
type SampleGPU struct {
	ID          int     `json:"id"`
	Util        *int64  `json:"util"`
	SMUtil      *int64  `json:"sm_util"`
	SMOccupancy *int64  `json:"sm_occupancy"`
	TensorUtil  *int64  `json:"tensor_util"`
	MemUsed     *uint64 `json:"mem_used"`
	Temp        *int64  `json:"temp"`
	Fan         *int64  `json:"fan"`
	PowerW      *int64  `json:"power_w"`
	ClockGPU    *int64  `json:"clock_gpu"`
	ClockMem    *int64  `json:"clock_mem"`
}

// SampleAtResult 為 SampleAt 選到的取樣. 內嵌的 HostReading 為實體 CPU, 記憶體, 平均負載與系統
// 小卡的讀數, JSON 成員為 cpus, memory, load_avg 與 system.
type SampleAtResult struct {
	Time int64       `json:"time"`
	GPUs []SampleGPU `json:"gpus"`
	HostReading
}

// SampleAt 回傳記錄檔中時刻不晚於 t (含 t) 的最近一筆取樣, 選取規則與 ProcessesAt 相同.
// 沒有這樣的取樣, t 與該筆取樣相隔超過其取樣間隔的 2 倍, 或兩者之間有斷線記錄時回傳 nil.
// 開機時間已於讀取區塊時由區塊內的錨點展開.
func SampleAt(path string, t int64) (*SampleAtResult, error) {
	f, err := recording.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	var res *SampleAtResult
	err = f.Backward(t, false, func(rec *recording.Record) bool {
		switch rec.Kind {
		case recording.KindDisconnect:
			return false
		case recording.KindSample:
			res = sampleResult(rec, t, f.Topology())
			return false
		}
		return true
	})
	return res, err
}

func sampleResult(rec *recording.Record, t int64, topo recording.Topology) *SampleAtResult {
	iv := int64(rec.IntervalMS)
	if iv == 0 {
		iv = defaultIntervalMS
	}
	if t-rec.Time > 2*iv*1000 {
		return nil
	}
	res := &SampleAtResult{Time: rec.Time, GPUs: make([]SampleGPU, len(rec.GPUs)), HostReading: NewHostReading(topo, &rec.Host)}
	for i := range rec.GPUs {
		g := &rec.GPUs[i]
		res.GPUs[i] = SampleGPU{
			ID:          g.ID,
			Util:        g.Int(recording.MetricUtil),
			SMUtil:      g.Int(recording.MetricSMUtil),
			SMOccupancy: g.Int(recording.MetricSMOccupancy),
			TensorUtil:  g.Int(recording.MetricTensorUtil),
			Temp:        g.Int(recording.MetricTemp),
			Fan:         g.Int(recording.MetricFan),
			PowerW:      g.Int(recording.MetricPowerW),
			ClockGPU:    g.Int(recording.MetricClockGPU),
			ClockMem:    g.Int(recording.MetricClockMem),
		}
		if g.Has&(1<<recording.MetricMemUsed) != 0 {
			mem := g.MemUsed
			res.GPUs[i].MemUsed = &mem
		}
	}
	return res
}
