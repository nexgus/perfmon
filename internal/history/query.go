package history

import (
	"context"
	"errors"
	"fmt"
	"math"
	"math/bits"
	"slices"
	"sort"

	"perfmon/internal/recording"
)

const (
	// MaxWidth 為像素寬度的上限, 避免呼叫端傳入過大的值而配置大量記憶體.
	MaxWidth = 16384

	maxTime           = int64(math.MaxInt64)
	gapFactor         = 3
	defaultIntervalMS = 1000
)

// Query 為曲線查詢的條件.
type Query struct {
	// From 與 To 為時間範圍的閉區間, 單位為微秒.
	From, To int64
	// Width 為曲線圖的像素寬度, 1 到 MaxWidth.
	Width int
	// Fields 為要回傳的欄位, 為空時回傳全部欄位.
	Fields []Field
	// Stats 為真時, 降採樣的結果另附各像素範圍的取樣筆數與各曲線的總和及筆數, 供呼叫端
	// 把之後的取樣併入同一組像素範圍.
	Stats bool
	// NotBefore 不為 0 時, 時刻早於它的記錄一律視為不存在, 不計入曲線, 也不參與無資料時段
	// 的判定. 像素範圍仍依 From 與 To 劃分.
	NotBefore int64
	// LogicalCPUs 為要回傳使用率曲線的邏輯 CPU 全域編號. 各實體 CPU, 記憶體與系統的曲線一律
	// 回傳, 不受此項與 Fields 限制.
	LogicalCPUs []int
	// Readings 為真時, 結果另附 Result.Readings, 即歷史畫面文字讀數用的序列. 監看畫面的讀數取
	// 最新一筆取樣, 不需要這些序列, 故預設不回傳.
	Readings bool
}

type queryFile struct {
	f           recordSource
	order       int
	first, last int64
	overlap     bool
	gpuMap      []int
	topo        recording.Topology
	// cpuMap 的第 u 個元素為結果中第 u 顆實體 CPU 於本檔案的邏輯 CPU 索引, 本檔案沒有該實體
	// CPU 時為 nil; cpuIdx 的第 u 個元素為該實體 CPU 於本檔案 Topology.CPUs 的索引, 沒有時為 -1.
	// logMap 的第 k 個元素為結果中第 k 個邏輯 CPU 於本檔案的索引, 沒有時為 -1.
	cpuMap [][]int
	cpuIdx []int
	logMap []int
	// rlogMap 的第 k 個元素為讀數序列中第 k 個邏輯 CPU 於本檔案的索引, 沒有時為 -1.
	rlogMap []int
}

type prevSample struct {
	t       int64
	file    int
	inRange bool
	raw     int
	bin     int
}

type engine struct {
	q      Query
	span   uint64
	fields []Field
	// metrics 為 fields 各欄位對應的記錄檔數值欄位.
	metrics []recording.Metric
	nGPU    int
	nSer    int
	gpuIDs  []int
	// cpuIDs, logIDs 與 hasMem 為結果中的實體 CPU, 邏輯 CPU 與是否有記憶體 (亦即是否有系統).
	// 其序列依序接在 GPU 的序列之後, 先是實體 CPU 的使用率, 溫度與時脈各一組, 起點為 cpuBase,
	// cpuTempBase 與 cpuClockBase, 再是邏輯 CPU, 起點為 logBase. 有記憶體時另有記憶體與 swap 的
	// 佔比, 起點為 memSer, 以及系統的曲線 (systemCurves), 起點為 sysSer.
	cpuIDs       []int
	logIDs       []int
	hasMem       bool
	cpuBase      int
	cpuTempBase  int
	cpuClockBase int
	logBase      int
	memSer       int
	sysSer       int
	// nCurve 為曲線序列 (GPU, 實體 CPU, 邏輯 CPU, 記憶體與系統) 的數目, 只有這些序列記錄最小值
	// 與最大值. 其後為讀數序列, 只記錄平均值: 先是全部邏輯 CPU 的使用率 (rlogIDs,
	// 起點 rlogBase), 再是主機整體的數值 (hostRead, 起點 rhostBase, 沒有記憶體時為 -1).
	nCurve    int
	rlogIDs   []int
	rlogBase  int
	rhostBase int

	cur *queryFile

	samples int
	last    int64
	rawOK   bool
	times   []int64
	rows    []float64
	rawBrk  []int

	sum, mn, mx []float64
	cnt         []uint32
	binSamples  []uint32
	binBrk      []int

	hasPrev bool
	prev    prevSample
	hasErr  bool
	errMsg  string
	hasDisc bool
	discMsg string
	gaps    []Gap
	done    bool
}

// QueryRange 讀取 paths 所列的記錄檔 (應屬同一台主機, 順序不拘), 回傳時間範圍內每張 GPU 每個欄位的曲線與無資料時段.
//
// 範圍內取樣筆數不多於 Width 時回傳原始取樣點, 否則依像素分桶取最大, 最小與平均. 讀取以串流方式進行,
// 記憶體用量與 Width 成正比, 與取樣筆數無關. 多個檔案依時刻先後處理, GPU 以 id 合併,
// 某檔案沒有的 GPU 在該檔案的時段留空. 連線中的記錄檔亦可查詢. 以 ctx 取消時回傳 ctx.Err().
func QueryRange(ctx context.Context, paths []string, q Query) (*Result, error) {
	return QueryRangePending(ctx, paths, nil, q)
}

// QueryRangePending 與 QueryRange 相同, 另把 pending 所列尚未寫入磁碟的記錄接續於對應記錄檔的檔尾一併查詢.
// pending 的 Path 須為 paths 之一, 不在 paths 之中者忽略. 查詢期間該記錄檔不得被附加, 否則新附加的記錄與
// pending 可能重複計入.
func QueryRangePending(ctx context.Context, paths []string, pending []Pending, q Query) (*Result, error) {
	if q.Width < 1 || q.Width > MaxWidth {
		return nil, fmt.Errorf("history: width %d out of range 1..%d", q.Width, MaxWidth)
	}
	if q.To < q.From {
		return nil, errors.New("history: query range ends before it starts")
	}
	span := uint64(q.To) - uint64(q.From) + 1
	if span == 0 {
		return nil, errors.New("history: query range too large")
	}
	fields, err := validateFields(q.Fields)
	if err != nil {
		return nil, err
	}
	files, err := openFiles(paths, pending, q)
	defer func() {
		for _, qf := range files {
			qf.f.Close()
		}
	}()
	if err != nil {
		return nil, err
	}
	e := &engine{q: q, span: span, fields: fields, metrics: metricsOf(fields), rawOK: true, memSer: -1, sysSer: -1}
	e.setup(files)
	for _, qf := range files {
		if e.done {
			break
		}
		if err := e.runFile(ctx, qf); err != nil {
			return nil, err
		}
	}
	return e.result(files), nil
}

// openFiles 開啟全部檔案, 略過沒有記錄的檔案, 依起始時刻排序, 並只保留與範圍相關的檔案:
// 與範圍重疊者, 以及供判定無資料時段之用, 範圍前最後一個與範圍後第一個檔案.
func openFiles(paths []string, pending []Pending, q Query) ([]*queryFile, error) {
	var all []*queryFile
	var firstErr error
	for _, p := range paths {
		rf, err := recording.Open(p)
		if err != nil {
			firstErr = err
			break
		}
		var f recordSource = fileSource{rf}
		if recs := pendingFor(pending, p); len(recs) > 0 {
			f = newPendingSource(rf, recs)
		}
		first, last, ok, err := f.TimeRange()
		if err != nil {
			f.Close()
			firstErr = err
			break
		}
		if !ok {
			f.Close()
			continue
		}
		all = append(all, &queryFile{f: f, first: first, last: last, topo: f.Topology(),
			overlap: last >= q.From && first <= q.To})
	}
	if firstErr != nil {
		return all, firstErr
	}
	sort.SliceStable(all, func(i, j int) bool { return all[i].first < all[j].first })
	skip := 0
	for i, qf := range all {
		if qf.last < q.From {
			skip = i
		}
	}
	for _, qf := range all[:skip] {
		qf.f.Close()
	}
	all = all[skip:]
	for i, qf := range all {
		qf.order = i
	}
	return all, nil
}

func (e *engine) setup(files []*queryFile) {
	index := map[int]int{}
	var ids []int
	for _, qf := range files {
		if !qf.overlap {
			continue
		}
		for _, id := range qf.f.GPUIDs() {
			if _, ok := index[id]; !ok {
				index[id] = len(ids)
				ids = append(ids, id)
			}
		}
	}
	for _, qf := range files {
		qf.gpuMap = make([]int, qf.f.NumGPUs())
		seen := map[int]bool{}
		for i, id := range qf.f.GPUIDs() {
			u, ok := index[id]
			if !ok || seen[id] {
				u = -1
			}
			seen[id] = true
			qf.gpuMap[i] = u
		}
	}
	e.nGPU = len(ids)
	e.gpuIDs = ids
	e.setupHost(files)
	n := e.nSer * e.q.Width
	e.sum = make([]float64, n)
	e.mn = make([]float64, e.nCurve*e.q.Width)
	e.mx = make([]float64, e.nCurve*e.q.Width)
	e.cnt = make([]uint32, n)
	if e.q.Stats {
		e.binSamples = make([]uint32, e.q.Width)
	}
}

// setupHost 決定結果中的實體 CPU (與範圍重疊的檔案所列者, 依編號遞增), 所查詢的邏輯 CPU 中
// 存在於這些檔案者, 以及是否有記憶體, 並建立各檔案的對應.
func (e *engine) setupHost(files []*queryFile) {
	cpuSet, logSet := map[int]bool{}, map[int]bool{}
	for _, qf := range files {
		if !qf.overlap {
			continue
		}
		e.hasMem = e.hasMem || qf.topo.HostMetrics
		for _, c := range qf.topo.CPUs {
			cpuSet[c.ID] = true
		}
		for _, l := range qf.topo.Logical {
			logSet[l] = true
		}
	}
	for id := range cpuSet {
		e.cpuIDs = append(e.cpuIDs, id)
	}
	slices.Sort(e.cpuIDs)
	for _, l := range e.q.LogicalCPUs {
		if logSet[l] && !slices.Contains(e.logIDs, l) {
			e.logIDs = append(e.logIDs, l)
		}
	}
	e.cpuBase = e.nGPU * len(e.fields)
	e.cpuTempBase = e.cpuBase + len(e.cpuIDs)
	e.cpuClockBase = e.cpuTempBase + len(e.cpuIDs)
	e.logBase = e.cpuClockBase + len(e.cpuIDs)
	e.nSer = e.logBase + len(e.logIDs)
	if e.hasMem {
		e.memSer = e.nSer
		e.nSer += 2
		e.sysSer = e.nSer
		e.nSer += len(systemCurves)
	}
	e.nCurve = e.nSer
	e.rhostBase = -1
	if e.q.Readings {
		for l := range logSet {
			e.rlogIDs = append(e.rlogIDs, l)
		}
		slices.Sort(e.rlogIDs)
		e.rlogBase = e.nSer
		e.nSer += len(e.rlogIDs)
		if e.hasMem {
			e.rhostBase = e.nSer
			e.nSer += len(hostRead)
		}
	}
	for _, qf := range files {
		qf.cpuMap = make([][]int, len(e.cpuIDs))
		qf.cpuIdx = make([]int, len(e.cpuIDs))
		for u, id := range e.cpuIDs {
			qf.cpuIdx[u] = -1
			for i, c := range qf.topo.CPUs {
				if c.ID == id {
					qf.cpuMap[u] = c.Logical
					qf.cpuIdx[u] = i
				}
			}
		}
		qf.logMap = make([]int, len(e.logIDs))
		for k, l := range e.logIDs {
			qf.logMap[k] = -1
			if i, ok := slices.BinarySearch(qf.topo.Logical, l); ok {
				qf.logMap[k] = i
			}
		}
		qf.rlogMap = make([]int, len(e.rlogIDs))
		for k, l := range e.rlogIDs {
			qf.rlogMap[k] = -1
			if i, ok := slices.BinarySearch(qf.topo.Logical, l); ok {
				qf.rlogMap[k] = i
			}
		}
	}
}

func (e *engine) binOf(t int64) int {
	hi, lo := bits.Mul64(uint64(t)-uint64(e.q.From), uint64(e.q.Width))
	q, _ := bits.Div64(hi, lo, e.span)
	return int(q)
}

func (e *engine) binStart(i int) int64 {
	hi, lo := bits.Mul64(uint64(i), e.span)
	q, r := bits.Div64(hi, lo, uint64(e.q.Width))
	if r > 0 {
		q++
	}
	return e.q.From + int64(q)
}

// runFile 讀取一個檔案中與範圍相關的記錄. 自含有範圍起點的段開始往後讀, 直到範圍後的第一筆
// 取樣為止; 範圍起點之前若需要前一筆取樣以判定無資料時段, 再往前讀到取得一筆取樣為止.
// 讀取以段為單位, 記憶體用量與檔案長度無關.
func (e *engine) runFile(ctx context.Context, qf *queryFile) error {
	e.cur = qf
	it, err := qf.f.SeekTime(max(e.q.From, e.q.NotBefore), false)
	if err != nil {
		return err
	}
	first, ok, err := it.Next()
	if err != nil {
		return err
	}
	if e.q.From > e.q.NotBefore && !hasSampleBefore(first, e.q.From) {
		var earlier [][]recording.Record
		for {
			if err := ctx.Err(); err != nil {
				return err
			}
			recs, ok, err := it.Prev()
			if err != nil {
				return err
			}
			if !ok {
				break
			}
			earlier = append(earlier, recs)
			if hasSampleBefore(recs, maxTime) {
				break
			}
		}
		for i := len(earlier) - 1; i >= 0; i-- {
			e.handleAll(earlier[i])
		}
	}
	for ok && !e.done {
		e.handleAll(first)
		if err := ctx.Err(); err != nil {
			return err
		}
		if first, ok, err = it.Next(); err != nil {
			return err
		}
	}
	return nil
}

// hasSampleBefore 表示 recs 中有時刻早於 t 的取樣記錄.
func hasSampleBefore(recs []recording.Record, t int64) bool {
	for k := range recs {
		if recs[k].Kind == recording.KindSample && recs[k].Time < t {
			return true
		}
	}
	return false
}

func (e *engine) handleAll(recs []recording.Record) {
	for k := range recs {
		if e.done {
			return
		}
		e.handle(&recs[k])
	}
}

func (e *engine) handle(rec *recording.Record) {
	if rec.Time < e.q.NotBefore {
		return
	}
	switch rec.Kind {
	case recording.KindError:
		if e.hasPrev && !e.hasErr {
			e.hasErr, e.errMsg = true, rec.Text
		}
	case recording.KindDisconnect:
		if e.hasPrev && !e.hasDisc {
			e.hasDisc, e.discMsg = true, rec.Text
		}
	case recording.KindSample:
		e.sample(rec)
	}
}

func (e *engine) sample(rec *recording.Record) {
	t := rec.Time
	gap := e.checkGap(rec)
	cur := prevSample{t: t, file: e.cur.order}
	if t >= e.q.From && t <= e.q.To {
		cur.inRange = true
		cur.bin = e.binOf(t)
		cur.raw = e.samples
		e.addSample(rec, cur.bin)
		if gap && e.prev.inRange {
			if e.rawOK && e.prev.raw == cur.raw-1 {
				e.rawBrk = append(e.rawBrk, e.prev.raw)
			}
			if cur.bin == e.prev.bin+1 {
				e.binBrk = append(e.binBrk, e.prev.bin)
			}
		}
	} else if t > e.q.To {
		e.done = true
	}
	e.prev, e.hasPrev = cur, true
	e.hasErr, e.hasDisc, e.errMsg, e.discMsg = false, false, "", ""
}

// checkGap 判定本筆與前一筆取樣之間是否為無資料時段, 是的話且與查詢範圍重疊時記錄之.
func (e *engine) checkGap(rec *recording.Record) bool {
	if !e.hasPrev || rec.Time < e.prev.t {
		return false
	}
	cross := e.prev.file != e.cur.order
	iv := int64(rec.IntervalMS)
	if iv == 0 {
		iv = defaultIntervalMS
	}
	dt := rec.Time - e.prev.t
	if !(dt > gapFactor*iv*1000 || (!cross && e.hasDisc)) {
		return false
	}
	g := Gap{Start: e.prev.t, End: rec.Time, Reason: GapUnknown}
	switch {
	case cross:
		g.Reason = GapNotConnected
	case e.hasErr:
		g.Reason, g.Message = GapError, e.errMsg
	case e.hasDisc:
		g.Reason, g.Message = GapDisconnect, e.discMsg
	}
	if g.End >= e.q.From && g.Start <= e.q.To {
		e.gaps = append(e.gaps, g)
	}
	return true
}

// hostRead 為讀數序列中主機整體的數值, 依序列的先後. 平均負載於記錄檔為乘以 100 的整數, 讀數
// 還原為原值 (兩位小數) 再平均; swap 佔比的序列每筆取樣先四捨五入為整數再平均; 開機時間於記錄檔
// 為毫秒, 讀取時已由區塊內的錨點展開 (見 recording.ExpandUptime), 換算為秒再平均.
var hostRead = []recording.HostMetric{
	recording.HostMemTotal, recording.HostMemUsed, recording.HostSwapTotal, recording.HostSwapUsed,
	recording.HostLoad1, recording.HostLoad5, recording.HostLoad15, swapPercentSeries,
	recording.HostMemShared, recording.HostMemCompressed, recording.HostMemBuffers, recording.HostMemCache,
	recording.HostPressureCPU, recording.HostPressureIO, recording.HostPressureMemory, recording.HostTasks,
	recording.HostUptimeMs,
}

// swapPercentSeries 為 hostRead 中 swap 佔比序列的標記, 不是記錄檔的欄位.
const swapPercentSeries = recording.HostMetric(255)

// systemCurves 為系統小卡的曲線, 依序為 CPU, I/O 與記憶體的壓力, 1 分鐘平均負載與程序與執行緒
// 總數. 平均負載以 load1 還原為原值.
var systemCurves = []recording.HostMetric{
	recording.HostPressureCPU, recording.HostPressureIO, recording.HostPressureMemory,
	recording.HostLoad1, recording.HostTasks,
}

// fieldMetric 為各欄位對應的記錄檔數值欄位.
var fieldMetric = map[Field]recording.Metric{
	FieldUtil:        recording.MetricUtil,
	FieldSMUtil:      recording.MetricSMUtil,
	FieldSMOccupancy: recording.MetricSMOccupancy,
	FieldTensorUtil:  recording.MetricTensorUtil,
	FieldMemUsed:     recording.MetricMemUsed,
	FieldTemp:        recording.MetricTemp,
	FieldPowerW:      recording.MetricPowerW,
	FieldClockGPU:    recording.MetricClockGPU,
	FieldClockMem:    recording.MetricClockMem,
	FieldFan:         recording.MetricFan,
	FieldEnc:         recording.MetricEnc,
	FieldDec:         recording.MetricDec,
}

func metricsOf(fields []Field) []recording.Metric {
	out := make([]recording.Metric, len(fields))
	for i, f := range fields {
		out[i] = fieldMetric[f]
	}
	return out
}

func (e *engine) addSample(rec *recording.Record, bin int) {
	e.samples++
	e.last = rec.Time
	if e.binSamples != nil {
		e.binSamples[bin]++
	}
	if e.rawOK && e.samples > e.q.Width {
		e.rawOK = false
		e.times, e.rows, e.rawBrk = nil, nil, nil
	}
	rowStart := 0
	if e.rawOK {
		e.times = append(e.times, rec.Time)
		rowStart = len(e.rows)
		for i := 0; i < e.nSer; i++ {
			e.rows = append(e.rows, math.NaN())
		}
	}
	nf := len(e.fields)
	for i := range rec.GPUs {
		u := e.cur.gpuMap[i]
		if u < 0 {
			continue
		}
		for fi, m := range e.metrics {
			if v, ok := rec.GPUs[i].Value(m); ok {
				e.put(rowStart, u*nf+fi, bin, v)
			}
		}
	}
	h := &rec.Host
	for u, logical := range e.cur.cpuMap {
		if logical == nil {
			continue
		}
		if v, ok := CPUUtil(h.LogicalUtil, logical); ok {
			e.put(rowStart, e.cpuBase+u, bin, float64(v))
		}
		if v, ok := h.Temp(e.cur.cpuIdx[u]); ok {
			e.put(rowStart, e.cpuTempBase+u, bin, float64(v))
		}
		if v, ok := CPUClock(h.LogicalMHz, logical); ok {
			e.put(rowStart, e.cpuClockBase+u, bin, float64(v))
		}
	}
	for k, i := range e.cur.logMap {
		if v, ok := h.Util(i); ok {
			e.put(rowStart, e.logBase+k, bin, float64(v))
		}
	}
	if e.memSer >= 0 {
		used, okU := h.Value(recording.HostMemUsed)
		total, okT := h.Value(recording.HostMemTotal)
		if v, ok := RAMPercent(used, total); ok && okU && okT {
			e.put(rowStart, e.memSer, bin, float64(v))
		}
		if v, ok := swapPercent(h); ok {
			e.put(rowStart, e.memSer+1, bin, float64(v))
		}
		for j, m := range systemCurves {
			if m == recording.HostLoad1 {
				if v, ok := load1(h); ok {
					e.put(rowStart, e.sysSer+j, bin, v)
				}
				continue
			}
			if v, ok := h.Value(m); ok {
				e.put(rowStart, e.sysSer+j, bin, float64(v))
			}
		}
	}
	if e.q.Readings {
		for k, i := range e.cur.rlogMap {
			if v, ok := h.Util(i); ok {
				e.put(rowStart, e.rlogBase+k, bin, float64(v))
			}
		}
		if e.rhostBase >= 0 {
			for j, m := range hostRead {
				var x float64
				switch m {
				case swapPercentSeries:
					used, okU := h.Value(recording.HostSwapUsed)
					total, okT := h.Value(recording.HostSwapTotal)
					v, ok := RAMPercent(used, total)
					if !ok || !okU || !okT {
						continue
					}
					x = float64(v)
				case recording.HostLoad1, recording.HostLoad5, recording.HostLoad15:
					v, ok := h.Value(m)
					if !ok {
						continue
					}
					x = float64(v) / 100
				case recording.HostUptimeMs:
					v, ok := h.Value(m)
					if !ok {
						continue
					}
					x = float64(v) / 1000
				default:
					v, ok := h.Value(m)
					if !ok {
						continue
					}
					x = float64(v)
				}
				e.put(rowStart, e.rhostBase+j, bin, x)
			}
		}
	}
}

// put 把序列 s 的一個數值計入目前的原始取樣列 (起點 rowStart) 與像素範圍 bin.
func (e *engine) put(rowStart, s, bin int, v float64) {
	if e.rawOK {
		e.rows[rowStart+s] = v
	}
	k := s*e.q.Width + bin
	if s < e.nCurve {
		if e.cnt[k] == 0 {
			e.mn[k], e.mx[k] = v, v
		} else {
			e.mn[k] = math.Min(e.mn[k], v)
			e.mx[k] = math.Max(e.mx[k], v)
		}
	}
	e.sum[k] += v
	e.cnt[k]++
}

func (e *engine) result(files []*queryFile) *Result {
	res := &Result{
		From: e.q.From, To: e.q.To, Width: e.q.Width, Samples: e.samples, Last: e.last,
		Binned: !e.rawOK, Breaks: []int{}, Gaps: e.gaps, GPUs: make([]GPUCurves, e.nGPU),
	}
	if res.Gaps == nil {
		res.Gaps = []Gap{}
	}
	var curve func(s int) *Curve
	var avg func(s int) Values
	w := e.q.Width
	if e.rawOK {
		res.Times = append([]int64{}, e.times...)
		if e.rawBrk != nil {
			res.Breaks = e.rawBrk
		}
		k := len(e.times)
		avg = func(s int) Values {
			out := make(Values, k)
			for r := 0; r < k; r++ {
				out[r] = e.rows[r*e.nSer+s]
			}
			return out
		}
		curve = func(s int) *Curve { return &Curve{Avg: avg(s)} }
	} else {
		res.Times = make([]int64, w)
		for i := range res.Times {
			res.Times[i] = e.binStart(i)
		}
		if e.binBrk != nil {
			res.Breaks = e.binBrk
		}
		if e.q.Stats {
			res.Counts = e.binSamples
		}
		avg = func(s int) Values {
			out := make(Values, w)
			for i := range out {
				k := s*w + i
				if e.cnt[k] == 0 {
					out[i] = math.NaN()
				} else {
					out[i] = e.sum[k] / float64(e.cnt[k])
				}
			}
			return out
		}
		curve = func(s int) *Curve {
			c := &Curve{Avg: make(Values, w), Min: make(Values, w), Max: make(Values, w)}
			if e.q.Stats {
				c.Sum = Values(e.sum[s*w : (s+1)*w])
				c.Count = e.cnt[s*w : (s+1)*w]
			}
			for i := 0; i < w; i++ {
				k := s*w + i
				if e.cnt[k] == 0 {
					c.Avg[i], c.Min[i], c.Max[i] = math.NaN(), math.NaN(), math.NaN()
					continue
				}
				c.Avg[i] = e.sum[k] / float64(e.cnt[k])
				c.Min[i], c.Max[i] = e.mn[k], e.mx[k]
			}
			return c
		}
	}
	nf := len(e.fields)
	for u := range res.GPUs {
		res.GPUs[u] = GPUCurves{ID: e.gpuIDs[u], Fields: make(map[Field]*Curve, nf)}
		for fi, f := range e.fields {
			res.GPUs[u].Fields[f] = curve(u*nf + fi)
		}
	}
	res.CPUs = make([]CPUCurves, len(e.cpuIDs))
	for u, id := range e.cpuIDs {
		res.CPUs[u] = CPUCurves{ID: id, Util: curve(e.cpuBase + u), Temp: curve(e.cpuTempBase + u),
			Clock: curve(e.cpuClockBase + u)}
	}
	res.LogicalCPUs = make(map[int]*Curve, len(e.logIDs))
	for k, l := range e.logIDs {
		res.LogicalCPUs[l] = curve(e.logBase + k)
	}
	if e.hasMem {
		res.Memory = &MemoryCurves{RAM: curve(e.memSer), Swap: curve(e.memSer + 1)}
		res.System = &SystemCurves{PressureCPU: curve(e.sysSer), PressureIO: curve(e.sysSer + 1),
			PressureMemory: curve(e.sysSer + 2), Load1: curve(e.sysSer + 3), Tasks: curve(e.sysSer + 4)}
	}
	if e.q.Readings {
		r := &ReadingSeries{LogicalCPUs: make(map[int]Values, len(e.rlogIDs))}
		for k, l := range e.rlogIDs {
			r.LogicalCPUs[l] = avg(e.rlogBase + k)
		}
		if e.rhostBase >= 0 {
			at := func(j int) Values { return avg(e.rhostBase + j) }
			r.MemTotal, r.MemUsed, r.SwapTotal, r.SwapUsed = at(0), at(1), at(2), at(3)
			r.Load1, r.Load5, r.Load15, r.SwapPercent = at(4), at(5), at(6), at(7)
			r.MemShared, r.MemCompressed, r.MemBuffers, r.MemCache = at(8), at(9), at(10), at(11)
			r.PressureCPU, r.PressureIO, r.PressureMemory, r.Tasks = at(12), at(13), at(14), at(15)
			r.Uptime = at(16)
		}
		res.Readings = r
	}
	return res
}
