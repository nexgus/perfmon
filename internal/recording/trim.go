package recording

import (
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	"google.golang.org/protobuf/encoding/protowire"
)

var (
	// ErrNoSamples 表示裁剪的保留範圍內沒有任何取樣記錄, 不產生檔案.
	ErrNoSamples = errors.New("recording: no sample in the range to keep")
	// ErrUnrestorable 表示保留範圍第一筆取樣的程序列表因檔案損壞而無法還原, 新檔無法寫出其完整列表.
	ErrUnrestorable = errors.New("recording: the process list at the start of the range cannot be restored")
)

// rawRecord 為區塊內的一筆記錄. msg 為 Record 訊息原文 (不含長度前綴), rec 為解碼結果, known 為假
// 表示 oneof 未設定 (不認得的記錄種類), 讀取端略過, 裁剪時原樣保留.
type rawRecord struct {
	msg   []byte
	rec   Record
	known bool
}

// splitBlock 解壓縮區塊內容並逐筆解出記錄, 保留每筆的原文; 開機時間不展開. 判定方式與 decodeBlock
// 相同, 失敗時 ok 為假.
func (rf *File) splitBlock(h *blockHeader, content []byte) (recs []rawRecord, ok bool) {
	raw, err := decoder().DecodeAll(content, make([]byte, 0, h.u))
	if err != nil || len(raw) != int(h.u) {
		return nil, false
	}
	for len(raw) > 0 {
		msg, n := protowire.ConsumeBytes(raw)
		if n < 0 {
			return nil, false
		}
		raw = raw[n:]
		rec, known, err := decodeRecord(msg, rf.ids, true)
		if err != nil {
			return nil, false
		}
		recs = append(recs, rawRecord{msg: msg, rec: rec, known: known})
	}
	return recs, true
}

// expanded 回傳 recs 中各筆讀取端所見的記錄, 即開機時間依 ExpandUptime 展開後的結果; 不認得的記錄
// 不參與展開.
func expanded(recs []rawRecord) []Record {
	var known []Record
	for i := range recs {
		if recs[i].known {
			known = append(known, recs[i].rec)
		}
	}
	ExpandUptime(known)
	out := make([]Record, len(recs))
	k := 0
	for i := range recs {
		if recs[i].known {
			out[i] = known[k]
			k++
		}
	}
	return out
}

// knownIndex 回傳 recs[i] 在讀取端所見記錄 (略過不認得者) 中的索引.
func knownIndex(recs []rawRecord, i int) int {
	n := 0
	for j := 0; j < i; j++ {
		if recs[j].known {
			n++
		}
	}
	return n
}

// isProcChange 回報 r 是否為程序變動記錄.
func (r *rawRecord) isProcChange() bool {
	return r.known && (r.rec.Kind == KindGPUProcs || r.rec.Kind == KindCPUProcs)
}

// groupEnd 回傳取樣記錄 recs[i] 與其緊接的程序變動記錄 (同一筆 sample 訊息產生者) 之後的位置.
func groupEnd(recs []rawRecord, i int) int {
	i++
	for i < len(recs) && recs[i].isProcChange() {
		i++
	}
	return i
}

// withUptime 回傳把 Record 訊息 msg 內取樣的開機時間 (編號 20) 設為 *ms 的內容; ms 為 nil 時移除.
// 其他欄位, 含不認得的欄位, 原樣保留.
func withUptime(msg []byte, ms *uint64) ([]byte, error) {
	var out []byte
	for len(msg) > 0 {
		num, typ, n := protowire.ConsumeTag(msg)
		if n < 0 {
			return nil, errProto
		}
		m := protowire.ConsumeFieldValue(num, typ, msg[n:])
		if m < 0 {
			return nil, errProto
		}
		if num == recSample && typ == protowire.BytesType {
			body, _ := protowire.ConsumeBytes(msg[n:])
			nb, err := sampleWithUptime(body, ms)
			if err != nil {
				return nil, err
			}
			out = appendBytesField(out, recSample, nb)
		} else {
			out = append(out, msg[:n+m]...)
		}
		msg = msg[n+m:]
	}
	return out, nil
}

// sampleWithUptime 回傳移除 Sample 訊息 body 的開機時間欄位, 並於 ms 不為 nil 時以其值附加於最後的內容.
func sampleWithUptime(body []byte, ms *uint64) ([]byte, error) {
	var out []byte
	for len(body) > 0 {
		num, typ, n := protowire.ConsumeTag(body)
		if n < 0 {
			return nil, errProto
		}
		m := protowire.ConsumeFieldValue(num, typ, body[n:])
		if m < 0 {
			return nil, errProto
		}
		if !(num == sampleUptimeMs && typ == protowire.VarintType) {
			out = append(out, body[:n+m]...)
		}
		body = body[n+m:]
	}
	if ms != nil {
		out = appendVarintField(out, sampleUptimeMs, *ms)
	}
	return out, nil
}

// recPos 為一筆記錄的位置, 即所在區塊與在 splitBlock 結果中的索引.
type recPos struct {
	blk blockHeader
	idx int
}

// Trim 把記錄檔 src 裁剪為保留範圍 [from, to] (Unix 微秒), 寫成同一目錄下的新檔並回傳其路徑.
//
// 保留的內容以檔案中的位置界定, 自時刻不早於 from 的第一筆取樣記錄起, 至時刻不晚於 to 的最後一筆
// 取樣記錄及其緊接的程序變動記錄止, 其間的所有記錄原樣保留. 新檔的第一個區塊為列表重設區塊, 含第一筆
// 保留的取樣記錄與還原其完整 GPU 及 CPU 程序列表的程序變動記錄; 中間未被切到的區塊原樣沿用內容,
// 只重算區塊開頭的前一區塊總長度, 最近列表重設區塊位移與校驗碼; 最後一個被切到的區塊重新壓縮.
// 第一個區塊內的取樣記錄於讀取端算出的開機時間與原檔不同時另寫入開機時間, 使保留範圍內每筆取樣的
// 開機時間與原檔相同.
//
// 新檔的說明區沿用原檔, desc 不為 nil 時描述改為 *desc (先正規化). 檔名為新檔第一筆記錄的時刻換算
// 為本機時區的 `<YYYYMMDD-HHMMSS>.perfrec`, 同名時依序加 `-2`, `-3`. replace 為真時原檔不算同名
// 檔案, 新檔名與原檔相同時以暫存檔更名直接取代原檔; 不同時寫好新檔後刪除原檔, 刪除失敗時改為
// 刪除新檔並回傳錯誤. 任何失敗皆不留下暫存檔, 原檔不變.
//
// src 只讀取; 寫入中的檔案只取呼叫當下已存檔的有效區塊, 呼叫端不得以 replace 裁剪寫入中的檔案.
// 範圍內沒有取樣記錄時回傳 ErrNoSamples; 第一筆保留取樣的程序列表無法還原時回傳 ErrUnrestorable.
func Trim(src string, from, to int64, desc *string, replace bool) (string, error) {
	f, err := os.Open(src)
	if err != nil {
		return "", err
	}
	defer f.Close()
	rf, err := openFile(f)
	if err != nil {
		return "", fmt.Errorf("%s: %w", src, err)
	}
	dir := filepath.Dir(src)
	tmp, err := os.CreateTemp(dir, ".trim-*.tmp")
	if err != nil {
		return "", err
	}
	tmpName := tmp.Name()
	first, err := rf.writeTrimmed(tmp, from, to, desc)
	if err == nil {
		err = tmp.Sync()
	}
	if cerr := tmp.Close(); err == nil {
		err = cerr
	}
	if err == nil {
		err = os.Chmod(tmpName, 0o644)
	}
	if err != nil {
		os.Remove(tmpName)
		if errors.Is(err, ErrNoSamples) || errors.Is(err, ErrUnrestorable) {
			return "", err
		}
		return "", fmt.Errorf("%s: %w", src, err)
	}
	stem := time.UnixMicro(first).In(time.Local).Format("20060102-150405")
	except := ""
	if replace {
		except = filepath.Clean(src)
	}
	dst, err := freeNameExcept(dir, stem+".perfrec", except)
	if err != nil {
		os.Remove(tmpName)
		return "", err
	}
	if replace {
		// Windows 不能取代或刪除開啟中的檔案, 先關閉.
		f.Close()
	}
	if err := os.Rename(tmpName, dst); err != nil {
		os.Remove(tmpName)
		return "", err
	}
	if replace && dst != except {
		if err := os.Remove(src); err != nil {
			os.Remove(dst)
			return "", err
		}
	}
	return dst, nil
}

// freeNameExcept 與 freeName 相同, 但 except 所指的檔案不算已存在; 依序檢查的檔名等於 except 時
// 即回傳 except.
func freeNameExcept(dir, name, except string) (string, error) {
	stem := strings.TrimSuffix(name, ".perfrec")
	for i := 1; ; i++ {
		n := name
		if i > 1 {
			n = fmt.Sprintf("%s-%d.perfrec", stem, i)
		}
		p := filepath.Join(dir, n)
		if except != "" && p == except {
			return except, nil
		}
		if _, err := os.Lstat(p); errors.Is(err, os.ErrNotExist) {
			return p, nil
		} else if err != nil {
			return "", err
		}
	}
}

// writeTrimmed 把裁剪後的記錄檔寫入 out, 回傳新檔第一筆記錄的時刻. 參數的意義見 Trim.
func (rf *File) writeTrimmed(out io.Writer, from, to int64, desc *string) (int64, error) {
	size, err := rf.areaSize()
	if err != nil {
		return 0, err
	}
	// 找出第一筆與最後一筆保留的取樣. firstRecs 與 lastRecs 為其所在區塊的記錄.
	var firstAt, lastAt recPos
	var firstRecs, lastRecs []rawRecord
	found := false
	start, err := rf.lowerBlock(from, size)
	if err != nil {
		return 0, err
	}
	for pos := start; pos < size; {
		h, content, ok, err := rf.nextValid(pos, size)
		if err != nil {
			return 0, err
		}
		if !ok || h.tFirst > to {
			break
		}
		pos = h.end()
		if h.tLast < from {
			continue
		}
		recs, ok := rf.splitBlock(&h, content)
		if !ok {
			pos = h.off + 1
			continue
		}
		for i := range recs {
			r := &recs[i].rec
			if !recs[i].known || r.Kind != KindSample || r.Time > to {
				continue
			}
			if !found {
				if r.Time < from {
					continue
				}
				found = true
				firstAt, firstRecs = recPos{h, i}, recs
			}
			lastAt, lastRecs = recPos{h, i}, recs
		}
	}
	if !found {
		return 0, ErrNoSamples
	}
	fb, lb := firstAt.blk, lastAt.blk
	same := fb.off == lb.off

	// 第一筆保留取樣當時的完整程序列表.
	lists, err := rf.restore(fb.reset, []recLoc{{fb, knownIndex(firstRecs, firstAt.idx)}}, true)
	if err != nil {
		return 0, err
	}
	if !lists[0].ok {
		return 0, ErrUnrestorable
	}

	// 說明區.
	meta := make([]byte, rf.base-fixedSize)
	if _, err := rf.f.ReadAt(meta, fixedSize); err != nil {
		return 0, err
	}
	if desc != nil {
		if meta, err = replaceDescriptionMember(meta, NormalizeDescription(*desc)); err != nil {
			return 0, err
		}
	}
	fixed := make([]byte, fixedSize)
	if _, err := rf.f.ReadAt(fixed, 0); err != nil {
		return 0, err
	}
	le.PutUint32(fixed[12:], uint32(len(meta)))
	if _, err := out.Write(fixed); err != nil {
		return 0, err
	}
	if _, err := out.Write(meta); err != nil {
		return 0, err
	}

	// 第一個區塊.
	headEnd := len(firstRecs)
	if same {
		headEnd = groupEnd(firstRecs, lastAt.idx)
	}
	head, err := headBlock(firstRecs, firstAt.idx, headEnd, lists[0])
	if err != nil {
		return 0, err
	}
	if _, err := out.Write(head); err != nil {
		return 0, err
	}
	if same {
		return firstRecs[firstAt.idx].rec.Time, nil
	}

	// 中間的區塊與其間的位元組原樣沿用, 只改寫有效區塊的開頭. 列表重設區塊位於第一個被切到的區塊
	// 或更早者, 改指向新檔的第一個區塊.
	shift := int64(len(head)) - fb.end()
	mapReset := func(h *blockHeader) int64 {
		switch {
		case h.isReset():
			return h.off + shift
		case h.reset >= fb.end():
			return h.reset + shift
		}
		return 0
	}
	// prevEnd 與 prevTotal 為上一個有效區塊於原檔的結尾與其於新檔的總長度.
	prevEnd, prevTotal := fb.end(), uint32(len(head))
	newPrev := func(h *blockHeader) uint32 {
		if h.off == prevEnd {
			return prevTotal
		}
		return h.prevTotal
	}
	for pos := fb.end(); pos < lb.off; {
		h, content, ok, err := rf.nextValid(pos, lb.off)
		if err != nil {
			return 0, err
		}
		if !ok {
			break
		}
		if err := rf.copyArea(out, pos, h.off); err != nil {
			return 0, err
		}
		hdr := make([]byte, blockHeaderSize)
		if err := rf.readAt(hdr, h.off); err != nil {
			return 0, err
		}
		le.PutUint32(hdr[24:], newPrev(&h))
		le.PutUint64(hdr[44:], uint64(mapReset(&h)))
		sealBlock(hdr, content)
		if _, err := out.Write(hdr); err != nil {
			return 0, err
		}
		if _, err := out.Write(content); err != nil {
			return 0, err
		}
		prevEnd, prevTotal = h.end(), uint32(blockHeaderSize+len(content))
		pos = h.end()
	}
	if err := rf.copyArea(out, prevEnd, lb.off); err != nil {
		return 0, err
	}

	// 最後一個被切到的區塊保留至最後一筆取樣的程序變動記錄為止, 記錄原文不變.
	end := groupEnd(lastRecs, lastAt.idx)
	var raw []byte
	tLast := lb.tFirst
	for _, r := range lastRecs[:end] {
		raw = protowire.AppendBytes(raw, r.msg)
		if r.known {
			tLast = max(tLast, r.rec.Time)
		}
	}
	tail, err := encodeBlock(raw, newPrev(&lb), lb.tFirst, tLast, mapReset(&lb))
	if err != nil {
		return 0, err
	}
	if _, err := out.Write(tail); err != nil {
		return 0, err
	}
	return firstRecs[firstAt.idx].rec.Time, nil
}

// copyArea 把記錄區位移 [from, to) 的位元組原樣寫入 out.
func (rf *File) copyArea(out io.Writer, from, to int64) error {
	if to <= from {
		return nil
	}
	_, err := io.Copy(out, io.NewSectionReader(rf.f, rf.base+from, to-from))
	return err
}

// headBlock 回傳新檔的第一個區塊, 為列表重設區塊. 內容依序為 recs[first] (第一筆保留的取樣), 還原
// 其完整 GPU 與 CPU 程序列表的程序變動記錄 (取代原有的程序變動記錄), 以及 recs 至 end 為止的其餘
// 記錄. 取樣記錄的開機時間只在讀取端由前一個錨點算出的值與原檔不同時寫入, 因此每個區塊與每次連線的
// 第一筆取樣必帶有開機時間 (該筆有開機時間時).
func headBlock(recs []rawRecord, first, end int, lists restored) ([]byte, error) {
	exp := expanded(recs)
	var raw []byte
	tFirst := recs[first].rec.Time
	tLast := tFirst
	has := false
	var at int64
	var ms uint64
	addSample := func(i int) error {
		var anchor *uint64
		if v, ok := exp[i].Host.Value(HostUptimeMs); ok && !(has && uptimeAt(ms, exp[i].Time-at) == v) {
			anchor = &v
			has, at, ms = true, exp[i].Time, v
		}
		msg, err := withUptime(recs[i].msg, anchor)
		if err != nil {
			return err
		}
		raw = protowire.AppendBytes(raw, msg)
		return nil
	}
	if err := addSample(first); err != nil {
		return nil, err
	}
	if len(lists.gpuProcs) > 0 {
		raw = appendRecord(raw, &Record{Kind: KindGPUProcs, Time: tFirst, GPUProcs: lists.gpuProcs})
	}
	if len(lists.cpu) > 0 {
		raw = appendRecord(raw, &Record{Kind: KindCPUProcs, Time: tFirst, CPUProcs: lists.cpu})
	}
	for i := groupEnd(recs, first); i < end; i++ {
		r := &recs[i]
		if r.known {
			tLast = max(tLast, r.rec.Time)
		}
		switch {
		case r.known && r.rec.Kind == KindSample:
			if err := addSample(i); err != nil {
				return nil, err
			}
			continue
		case r.known && r.rec.Kind == KindDisconnect:
			has = false
		}
		raw = protowire.AppendBytes(raw, r.msg)
	}
	return encodeBlock(raw, 0, tFirst, tLast, 0)
}
