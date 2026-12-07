package monitor

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"slices"
	"sync"

	"rsm/internal/history"
	"rsm/internal/protocol"
	"rsm/internal/recording"
)

// recorder 管理一台主機自使用者按下連線至轉為未連線期間的記錄檔. 自動重新連線
// 沿用同一個 recorder, 使用者每次按下連線使用新的 recorder.
//
// 取樣先寫入 recording.Writer 的緩衝, 並於 pending 保留一份緊湊的副本, 供曲線
// 查詢合併尚未存檔的取樣; 每次 flush 後清空 pending. flushMu 使查詢期間不進行
// flush, 確保查詢所讀的檔案內容與 pending 不重疊也不缺漏.
//
// peaks 與 hostPeaks 累計寫入中記錄檔自建立以來的全部取樣, 供曲線查詢附上整個記錄檔的最大值,
// 前者為 GPU, 後者為實體 CPU 與系統的換算曲線. 自動重新連線而接續原記錄檔時沿用, 因此涵蓋重新
// 連線之前的取樣; 建立新檔時重新累計.
type recorder struct {
	dataDir string
	log     *slog.Logger

	flushMu sync.RWMutex

	mu        sync.Mutex
	w         *recording.Writer
	pending   []recording.Record
	peaks     *history.MaxTracker
	hostPeaks *history.HostMaxTracker
}

func newRecorder(dataDir string, log *slog.Logger) *recorder {
	return &recorder{dataDir: dataDir, log: log}
}

// connStart 為一次連線第一筆取樣時的資訊.
type connStart struct {
	host       string
	devicesRaw json.RawMessage
	gpuIDs     []int
	// topo 為 devices 訊息中 CPU 與記憶體的組成.
	topo recording.Topology
	// tBase 與 tsBase 為該次連線的時間基準.
	tBase  int64
	tsBase float64
	// reconnected 表示此次連線為自動重新連線, discTime 與 discReason 為判定斷線
	// 的時刻與原因.
	reconnected bool
	discTime    int64
	discReason  string
}

// begin 於一次連線收到第一筆取樣時呼叫, 決定接續原記錄檔或建立新檔. 自動重新連線而 GPU 的
// 組成, 邏輯 CPU 的組成及其所屬的實體 CPU 皆與原記錄檔相同, 且時刻不早於原記錄檔最後一筆
// 記錄時接續原記錄檔, 否則建立新檔並沿用原記錄檔的描述; 使用者每次按下連線使用新的 recorder,
// 因此其第一個記錄檔沒有描述. 沒有可記錄的裝置 (沒有 GPU 的協定版本 1 遠端程式) 時不建立記錄檔.
func (r *recorder) begin(cs connStart) {
	r.flushMu.Lock()
	defer r.flushMu.Unlock()
	r.mu.Lock()
	defer r.mu.Unlock()
	// 自動重新連線而改為建立新檔時, 新檔沿用原記錄檔的描述.
	desc := ""
	if r.w != nil {
		last, hasLast := r.w.LastTime()
		if cs.reconnected && slices.Equal(r.w.GPUIDs(), cs.gpuIDs) && r.w.Topology().SameDevices(cs.topo) &&
			(!hasLast || cs.tBase >= last) {
			t := r.w.AddDisconnect(cs.discTime, cs.discReason)
			r.pending = append(r.pending, recording.Record{Kind: recording.KindDisconnect, Time: t, Text: cs.discReason})
			r.w.BeginConnection(cs.tBase, cs.tsBase)
			return
		}
		desc = r.w.Description()
		r.closeLocked()
	}
	w, err := recording.Create(r.dataDir, recording.Header{
		Host: cs.host, TWall0: cs.tBase, TS0: cs.tsBase, Devices: cs.devicesRaw, Description: desc,
	})
	if err != nil {
		if !errors.Is(err, recording.ErrNoDevices) {
			r.log.Error("cannot create recording file", "host", cs.host, "err", err)
		}
		return
	}
	r.w = w
	r.peaks = history.NewMaxTracker(w.GPUIDs())
	r.hostPeaks = history.NewHostMaxTracker(w.Topology())
}

// addSample 加入一筆取樣, 程序列表有變動時另加程序變動記錄, 回傳記錄檔所用的時刻; 沒有
// 記錄檔時 ok 為假. s 的 GPUs 不必填寫, 由 gpus 換算; s.Host.LogicalUtil 須依本次連線 devices
// 訊息的組成排列, 與記錄檔相同 (見 begin). s.Host 的開機時間每筆皆可提供, 由記錄檔決定寫入
// 哪些取樣記錄.
func (r *recorder) addSample(s recording.Sample, gpus []protocol.GPUSample) (t int64, ok bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.w == nil {
		return 0, false
	}
	rs := make([]recording.GPUSample, len(gpus))
	for i, g := range gpus {
		rs[i] = recording.GPUSample{
			ID: g.ID, Util: i64(g.Util), Fan: i64(g.Fan), Enc: i64(g.Enc), Dec: i64(g.Dec),
			Temp: i64(g.Temp), PowerW: i64(g.PowerW), ClockGPU: i64(g.ClockGPU),
			ClockMem: i64(g.ClockMem), MemUsed: g.MemUsed,
			SMUtil: i64(g.SMUtil), SMOccupancy: i64(g.SMOccupancy), TensorUtil: i64(g.TensorUtil),
		}
	}
	s.GPUs = rs
	rec, err := r.w.AddRecord(s)
	if err != nil {
		r.log.Warn("cannot record processes", "err", err)
	}
	// pending 保留實際寫入的取樣記錄, 其開機時間與存檔後的區塊相同, 只有錨點有值.
	r.pending = append(r.pending, rec)
	r.peaks.Add(&r.pending[len(r.pending)-1])
	r.hostPeaks.Add(&r.pending[len(r.pending)-1])
	return rec.Time, true
}

// addError 加入一則遠端送出的 error 訊息.
func (r *recorder) addError(ts float64, msg string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.w == nil {
		return
	}
	t := r.w.AddError(ts, msg)
	r.pending = append(r.pending, recording.Record{Kind: recording.KindError, Time: t, Text: msg})
}

// flush 把緩衝中的記錄附加到記錄檔. 失敗時保留緩衝與 pending, 待下次重試.
func (r *recorder) flush() {
	r.flushMu.Lock()
	defer r.flushMu.Unlock()
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.w == nil {
		return
	}
	if err := r.w.Flush(); err != nil {
		r.log.Error("cannot write recording file", "path", r.w.Path(), "err", err)
		return
	}
	r.pending = nil
}

// setDescription 若 path 為寫入中的記錄檔, 改寫其描述並回傳 handled 為真; 否則不做事, handled 為假.
// 先把緩衝存檔並清空 pending, 再由 Writer 改寫; 期間暫停 flush 與查詢, 查詢所讀的檔案內容因此
// 與 pending 不重疊也不缺漏. 改寫期間收到的取樣等待鎖釋放後加入, 不會遺失.
func (r *recorder) setDescription(path, desc string) (handled bool, err error) {
	r.flushMu.Lock()
	defer r.flushMu.Unlock()
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.w == nil || !history.IsActive(path, []string{r.w.Path()}) {
		return false, nil
	}
	if err := r.w.Flush(); err != nil {
		return true, err
	}
	r.pending = nil
	return true, r.w.SetDescription(desc)
}

// close 把緩衝寫入記錄檔後關閉; 之後只在使用者編輯描述, 裁剪或變更主機識別時改寫該檔.
func (r *recorder) close() {
	r.flushMu.Lock()
	defer r.flushMu.Unlock()
	r.mu.Lock()
	defer r.mu.Unlock()
	r.closeLocked()
}

func (r *recorder) closeLocked() {
	if r.w == nil {
		return
	}
	if err := r.w.Close(); err != nil {
		r.log.Error("cannot write recording file", "path", r.w.Path(), "err", err)
	}
	r.w = nil
	r.pending = nil
	r.peaks = nil
	r.hostPeaks = nil
}

// path 回傳寫入中的記錄檔路徑; 沒有時為空字串.
func (r *recorder) path() string {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.w == nil {
		return ""
	}
	return r.w.Path()
}

// query 查詢寫入中的記錄檔並合併尚未存檔的取樣, 並附上整個記錄檔的最大值; 沒有寫入中
// 的記錄檔時回傳空的結果. 查詢期間暫停 flush. r 為 nil 時視為沒有記錄檔.
func (r *recorder) query(ctx context.Context, q history.Query) (*history.Result, error) {
	if r == nil {
		return history.QueryRange(ctx, nil, q)
	}
	r.flushMu.RLock()
	defer r.flushMu.RUnlock()
	r.mu.Lock()
	var paths []string
	var pending []history.Pending
	var peaks []history.GPUFileMax
	var hostPeaks *history.HostFileMax
	if r.w != nil {
		cur := r.w.Path()
		paths = []string{cur}
		pending = []history.Pending{{Path: cur, Records: slices.Clone(r.pending)}}
		peaks = r.peaks.Result()
		hostPeaks = r.hostPeaks.Result()
	}
	r.mu.Unlock()
	res, err := history.QueryRangePending(ctx, paths, pending, q)
	if err != nil {
		return nil, err
	}
	res.FileMax = peaks
	res.FileMaxHost = hostPeaks
	return res, nil
}

func i64(v *int) *int64 {
	if v == nil {
		return nil
	}
	x := int64(*v)
	return &x
}
