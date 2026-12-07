package recording

import (
	"errors"
	"math"
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"testing"
	"time"
)

const math64Max = int64(math.MaxInt64)

func dirOf(path string) string { return filepath.Dir(path) }

func itoa(n int) string { return strconv.Itoa(n) }

// checkBlocks 確認記錄區由有效區塊緊密相接而成, 第一個區塊為列表重設區塊, 各區塊的前一區塊總長度
// 指向前一個區塊, 最近列表重設區塊位移指向列表重設區塊, 且由檔尾往前走訪的區塊與往後走訪者相同.
// 回傳各區塊的開頭.
func checkBlocks(t *testing.T, f *File) []blockHeader {
	t.Helper()
	size, err := f.areaSize()
	if err != nil {
		t.Fatal(err)
	}
	var blocks []blockHeader
	resets := map[int64]bool{}
	for off := int64(0); off < size; {
		h, content, ok, err := f.readBlock(off, size)
		if err != nil || !ok {
			t.Fatalf("invalid block at %d of %d", off, size)
		}
		if _, ok := f.decodeBlock(&h, content, true); !ok {
			t.Fatalf("undecodable block at %d", off)
		}
		if len(blocks) == 0 {
			if h.prevTotal != 0 || !h.isReset() {
				t.Fatalf("first block prev %d reset %d", h.prevTotal, h.reset)
			}
		} else {
			prev := blocks[len(blocks)-1]
			if h.off-int64(h.prevTotal) != prev.off {
				t.Fatalf("block %d: prev total %d does not reach %d", h.off, h.prevTotal, prev.off)
			}
			if h.tFirst < prev.tLast {
				t.Fatalf("block %d starts before the previous block ends", h.off)
			}
		}
		if h.isReset() {
			resets[h.off] = true
		} else if !resets[h.reset] {
			t.Fatalf("block %d: reset %d is not a list reset block", h.off, h.reset)
		}
		blocks = append(blocks, h)
		off = h.end()
	}
	// 由檔尾往前走訪.
	var back []int64
	var next *blockHeader
	for off := size; off > 0; {
		h, _, ok, err := f.blockBefore(off, next, size)
		if err != nil || !ok {
			break
		}
		back = append(back, h.off)
		off, next = h.off, &h
	}
	if len(back) != len(blocks) {
		t.Fatalf("backward walk found %d blocks, forward %d", len(back), len(blocks))
	}
	for i, off := range back {
		if blocks[len(blocks)-1-i].off != off {
			t.Fatalf("backward walk mismatch at %d", i)
		}
	}
	return blocks
}

// trimSource 為裁剪測試所用的記錄檔. times 為各筆取樣的時刻, discBefore 為斷線記錄之後第一筆
// 取樣的索引.
type trimSource struct {
	path       string
	times      []int64
	discBefore int
}

// buildTrimSource 建立含 2 張 GPU 與 2 顆實體 CPU 的記錄檔, 含 250 筆取樣, 間隔約 7 秒並帶有
// 不足 1 毫秒的零頭, 每 5 筆存檔一次, 因此含多個區塊與 3 個列表重設區塊. 含錯誤記錄, 一次
// 斷線後重新連線 (開機時間重新起算), GPU 與 CPU 程序的出現, 變動與消失.
func buildTrimSource(t *testing.T) trimSource {
	t.Helper()
	w := newCPUWriter(t, 2)
	src := trimSource{discBefore: 103}
	for i := 0; i < 250; i++ {
		ts := ts0 + float64(i)*7 + float64(i%7)*0.00037
		if i == src.discBefore {
			last, _ := w.LastTime()
			w.AddDisconnect(last+2*sec, "Connection lost")
			w.BeginConnection(t0, ts0)
		}
		var host HostValues
		up := uint64(50_000_000 + i*7000 + i%3)
		if i >= src.discBefore {
			up = uint64(1000 + (i-src.discBefore)*7000)
		}
		host.Set(HostUptimeMs, up)
		host.Set(HostMemUsed, uint64(1000+i))
		host.LogicalUtil = []int32{int32(i % 100), -1, 3, int32(i % 7)}
		var gpus []GPUProcs
		g0 := []string{`{"pid":100,"user":"a","mem":` + itoa(1000+i%4) + `,"cmd":"train"}`}
		if i%10 < 6 {
			g0 = append(g0, `{"pid":`+itoa(200+i/10)+`,"user":"b","util":`+itoa(i%50)+`}`)
		}
		gpus = append(gpus, rawProcs(0, g0...))
		if i%3 == 0 {
			gpus = append(gpus, rawProcs(1, `{"pid":300,"engines":{"render":`+itoa(i)+`}}`))
		}
		cpus := []string{
			`{"pid":1,"start_time":5,"user":"root","cmd":"init","cpu_time_ms":` + itoa(i*3) + `,"mem":4096}`,
			`{"pid":` + itoa(500+i/4) + `,"start_time":` + itoa(i/4) + `,"cmd":"job","mem":` + itoa(i%5) + `}`,
		}
		if i%9 == 0 {
			cpus = append(cpus, `{"pid":7,"start_time":1,"nice":`+itoa(i)+`}`)
		}
		rec, err := w.AddRecord(Sample{TS: ts, IntervalMS: 7000, GPUs: []GPUSample{{ID: 0, Util: i64(int64(i % 100))}, {ID: 1, Temp: i64(40)}},
			Host: host, GPUProcs: gpus, CPUProcs: cpuProcs(cpus...)})
		if err != nil {
			t.Fatal(err)
		}
		src.times = append(src.times, rec.Time)
		if i%13 == 5 {
			w.AddError(ts+1, "remote error "+itoa(i))
		}
		if i%5 == 4 {
			flush(t, w)
		}
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	src.path = w.Path()
	return src
}

// keptRecords 回傳 recs 中裁剪後應保留的取樣, 錯誤與斷線記錄, 即自時刻不早於 from 的第一筆取樣起,
// 至時刻不晚於 to 的最後一筆取樣止.
func keptRecords(recs []Record, from, to int64) []Record {
	first, last := -1, -1
	for i, r := range recs {
		if r.Kind != KindSample || r.Time > to {
			continue
		}
		if first < 0 && r.Time >= from {
			first = i
		}
		if first >= 0 {
			last = i
		}
	}
	var out []Record
	for i := first; first >= 0 && i <= last; i++ {
		if k := recs[i].Kind; k == KindSample || k == KindError || k == KindDisconnect {
			out = append(out, recs[i])
		}
	}
	return out
}

func withoutProcs(recs []Record) []Record {
	var out []Record
	for _, r := range recs {
		if r.Kind != KindGPUProcs && r.Kind != KindCPUProcs {
			out = append(out, r)
		}
	}
	return out
}

// compareTrimmed 比較裁剪後的檔案與原檔在保留範圍內的內容.
func compareTrimmed(t *testing.T, orig, trimmed *File, from, to int64) {
	t.Helper()
	compareTrimmedFile(t, orig, trimmed, from, to, false)
}

// compareTrimmedFile 與 compareTrimmed 相同; damaged 為真表示原檔在保留範圍內有損壞的區塊, 此時
// 只要求每筆取樣的程序列表能否還原與原檔相同, 且不檢查區塊是否全部有效.
func compareTrimmedFile(t *testing.T, orig, trimmed *File, from, to int64, damaged bool) {
	t.Helper()
	want := keptRecords(readAll(t, orig), from, to)
	got := withoutProcs(readAll(t, trimmed))
	if len(want) == 0 || !reflect.DeepEqual(got, want) {
		t.Fatalf("records differ: got %d, want %d", len(got), len(want))
	}
	if first, last, ok, err := trimmed.TimeRange(); err != nil || !ok || first != want[0].Time || last != want[len(want)-1].Time {
		t.Fatalf("time range %d..%d %v %v", first, last, ok, err)
	}
	for i, r := range want {
		if r.Kind != KindSample {
			continue
		}
		oc, op, err := orig.ProcessesAt(r.Time)
		if err != nil || oc == nil && !damaged {
			t.Fatalf("original processes at %d: %v", r.Time, err)
		}
		nc, np, err := trimmed.ProcessesAt(r.Time)
		if err != nil || (nc == nil) != (oc == nil) {
			t.Fatalf("trimmed processes at %d: %v, restored %v, original %v", r.Time, err, nc != nil, oc != nil)
		}
		if nc == nil {
			continue
		}
		if !jsonEqual(string(nc.Procs), string(oc.Procs)) || !reflect.DeepEqual(nc.CPUProcs, oc.CPUProcs) {
			t.Fatalf("sample %d: process lists differ\n%s\n%s", i, nc.Procs, oc.Procs)
		}
		if i == 0 {
			if np != nil {
				t.Fatal("first sample has a previous list")
			}
			continue
		}
		if (np == nil) != (op == nil) || np != nil && (!jsonEqual(string(np.Procs), string(op.Procs)) || !reflect.DeepEqual(np.CPUProcs, op.CPUProcs)) {
			t.Fatalf("sample %d: previous lists differ", i)
		}
	}
	if !damaged {
		checkBlocks(t, trimmed)
	}
}

func TestTrim(t *testing.T) {
	src := buildTrimSource(t)
	orig := open(t, src.path)
	blocks := checkBlocks(t, orig)
	if len(blocks) != 50 {
		t.Fatalf("source has %d blocks", len(blocks))
	}
	var resetFirst []int64
	for _, b := range blocks {
		if b.isReset() {
			resetFirst = append(resetFirst, b.tFirst)
		}
	}
	if len(resetFirst) < 3 {
		t.Fatalf("source has %d list reset blocks", len(resetFirst))
	}
	tm := src.times
	d := src.discBefore
	cases := []struct {
		name     string
		from, to int64
	}{
		{"mid-block", tm[37] - 1, tm[181] + 1},
		{"block boundaries", tm[40], tm[179]},
		{"same block", tm[61], tm[63]},
		{"single sample", tm[62], tm[62]},
		{"after disconnect", tm[d], tm[d+30]},
		{"from disconnect time", tm[d-1] + 1, tm[d+12]},
		{"before disconnect", tm[d-20], tm[d-1]},
		{"to disconnect time", tm[d-20], tm[d] - 1},
		{"disconnect in first block", tm[d-2], tm[d+8]},
		{"disconnect in single block", tm[d-2], tm[d]},
		{"no list reset block", tm[91] - 3, tm[168]},
		{"head only", tm[37], math64Max},
		{"tail only", math.MinInt64, tm[200]},
		{"whole", math.MinInt64, math64Max},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if c.name == "no list reset block" {
				for _, r := range resetFirst {
					if r >= c.from && r <= c.to {
						t.Fatalf("range contains a list reset block at %d", r)
					}
				}
			}
			desc := "kept " + c.name
			out, err := Trim(src.path, c.from, c.to, &desc, false)
			if err != nil {
				t.Fatal(err)
			}
			defer os.Remove(out)
			if dirOf(out) != dirOf(src.path) {
				t.Fatalf("output %s not in the host directory", out)
			}
			trimmed := open(t, out)
			if trimmed.Header().Description != desc {
				t.Fatalf("description %q", trimmed.Header().Description)
			}
			oh, nh := orig.Header(), trimmed.Header()
			if oh.Host != nh.Host || oh.TWall0 != nh.TWall0 || oh.TS0 != nh.TS0 || string(oh.Devices) != string(nh.Devices) {
				t.Fatalf("header %+v", nh)
			}
			compareTrimmed(t, orig, trimmed, c.from, c.to)
		})
	}
}

// TestTrimNames 確認新檔名取自第一筆記錄的時刻, 同名時加序號, 描述為 nil 時沿用原檔.
func TestTrimNames(t *testing.T) {
	src := buildTrimSource(t)
	if err := SetDescription(src.path, "orig"); err != nil {
		t.Fatal(err)
	}
	// 只裁末端時新檔與原檔同名, 依序加 -2, -3.
	a, err := Trim(src.path, math.MinInt64, src.times[100], nil, false)
	if err != nil {
		t.Fatal(err)
	}
	b, err := Trim(src.path, math.MinInt64, src.times[90], nil, false)
	if err != nil {
		t.Fatal(err)
	}
	stem := trimExt(filepath.Base(src.path))
	if filepath.Base(a) != stem+"-2.perfrec" || filepath.Base(b) != stem+"-3.perfrec" {
		t.Fatalf("names %s %s", a, b)
	}
	if open(t, a).Header().Description != "orig" {
		t.Fatal("description not kept")
	}
	c, err := Trim(src.path, src.times[50], math64Max, nil, false)
	if err != nil {
		t.Fatal(err)
	}
	if exp := time.UnixMicro(src.times[50]).In(time.Local).Format("20060102-150405") + ".perfrec"; filepath.Base(c) != exp {
		t.Fatalf("name %s, want %s", filepath.Base(c), exp)
	}
}

func TestTrimErrors(t *testing.T) {
	src := buildTrimSource(t)
	dir := dirOf(src.path)
	countFiles := func() int {
		entries, err := os.ReadDir(dir)
		if err != nil {
			t.Fatal(err)
		}
		return len(entries)
	}
	before, _ := os.ReadFile(src.path)

	// 範圍內沒有取樣.
	if _, err := Trim(src.path, src.times[10]+1, src.times[11]-1, nil, false); !errors.Is(err, ErrNoSamples) {
		t.Fatalf("empty range: %v", err)
	}
	if _, err := Trim(src.path, src.times[249]+1, math64Max, nil, true); !errors.Is(err, ErrNoSamples) {
		t.Fatalf("range after the end: %v", err)
	}
	if countFiles() != 1 {
		t.Fatal("files left after a failed trim")
	}

	// 取代原檔後原檔刪除, 新檔存在, 描述不變.
	cp := filepath.Join(dir, "copy.perfrec")
	if err := os.WriteFile(cp, before, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := SetDescription(cp, "keep me"); err != nil {
		t.Fatal(err)
	}
	out, err := Trim(cp, src.times[20], src.times[30], nil, true)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(cp); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("original still exists: %v", err)
	}
	nf := open(t, out)
	if nf.Header().Description != "keep me" {
		t.Fatalf("description %q", nf.Header().Description)
	}
	compareTrimmed(t, open(t, src.path), nf, src.times[20], src.times[30])
	os.Remove(out)

	// 取代模式下原檔不算同名檔案. 只裁末端時新檔名與原檔相同, 直接取代原檔.
	stemOf := func(us int64) string { return time.UnixMicro(us).In(time.Local).Format("20060102-150405") }
	sameName := filepath.Join(dir, stemOf(src.times[0])+".perfrec")
	if sameName != src.path {
		t.Fatalf("source name %s, expected %s", src.path, sameName)
	}
	inPlace := filepath.Join(dir, "inplace")
	os.Mkdir(inPlace, 0o755)
	ip := filepath.Join(inPlace, filepath.Base(src.path))
	if err := os.WriteFile(ip, before, 0o644); err != nil {
		t.Fatal(err)
	}
	out, err = Trim(ip, math.MinInt64, src.times[100], nil, true)
	if err != nil || out != ip {
		t.Fatalf("tail-only replace: %s %v", out, err)
	}
	if entries, _ := os.ReadDir(inPlace); len(entries) != 1 {
		t.Fatalf("files in directory: %v", entries)
	}
	compareTrimmed(t, open(t, src.path), open(t, ip), math.MinInt64, src.times[100])
	// 只裁開頭時新檔名不同, 原檔刪除.
	out, err = Trim(ip, src.times[10], math64Max, nil, true)
	if err != nil || filepath.Base(out) != stemOf(src.times[10])+".perfrec" {
		t.Fatalf("head-only replace: %s %v", out, err)
	}
	if _, err := os.Stat(ip); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("original still exists: %v", err)
	}
	if entries, _ := os.ReadDir(inPlace); len(entries) != 1 {
		t.Fatalf("files in directory: %v", entries)
	}
	compareTrimmed(t, open(t, src.path), open(t, out), src.times[10], src.times[100])
	os.RemoveAll(inPlace)

	// 無法寫入目錄時失敗, 原檔不變. Windows 與 root 不受目錄權限限制, 此時略過這一項.
	if err := os.Chmod(dir, 0o555); err != nil {
		t.Fatal(err)
	}
	if probe, perr := os.CreateTemp(dir, "probe"); perr == nil {
		probe.Close()
		os.Remove(probe.Name())
		os.Chmod(dir, 0o755)
	} else {
		_, err = Trim(src.path, src.times[20], src.times[30], nil, true)
		os.Chmod(dir, 0o755)
		if err == nil {
			t.Fatal("trim into a read-only directory succeeded")
		}
		if after, _ := os.ReadFile(src.path); string(after) != string(before) || countFiles() != 1 {
			t.Fatal("original changed or files left")
		}
	}

	// 第一筆保留取樣之前的區塊損壞, 其程序列表無法還原.
	f := open(t, src.path)
	offs := blockOffsets(t, f)
	b := append([]byte{}, before...)
	b[offs[3]+blockHeaderSize+2] ^= 0xFF
	broken := filepath.Join(dir, "broken.perfrec")
	if err := os.WriteFile(broken, b, 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := Trim(broken, src.times[22], src.times[30], nil, true); !errors.Is(err, ErrUnrestorable) {
		t.Fatalf("unrestorable: %v", err)
	}
	if after, _ := os.ReadFile(broken); string(after) != string(b) || countFiles() != 2 {
		t.Fatal("broken original changed or files left")
	}

	// 損壞的區塊位於保留範圍內時, 其間的位元組原樣保留, 程序列表能否還原與原檔相同.
	out, err = Trim(broken, src.times[2], src.times[120], nil, false)
	if err != nil {
		t.Fatal(err)
	}
	bf := open(t, broken)
	nf = open(t, out)
	compareTrimmedFile(t, bf, nf, src.times[2], src.times[120], true)
	lost := 0
	for _, tm := range src.times[2:121] {
		if c, _, _ := nf.ProcessesAt(tm); c == nil {
			lost++
		}
	}
	if lost == 0 {
		t.Fatal("no sample lost its process list after the damaged block")
	}
}

// TestTrimActive 確認裁剪寫入中的檔案只取已存檔的內容.
func TestTrimActive(t *testing.T) {
	w := newCPUWriter(t, 1)
	for i := 0; i < 6; i++ {
		if _, err := w.Add(Sample{TS: ts0 + float64(i), IntervalMS: 1000, GPUs: []GPUSample{{ID: 0, Util: i64(int64(i))}}}); err != nil {
			t.Fatal(err)
		}
		if i == 3 {
			flush(t, w)
		}
	}
	out, err := Trim(w.Path(), math.MinInt64, math64Max, nil, false)
	if err != nil {
		t.Fatal(err)
	}
	recs := readAll(t, open(t, out))
	if len(recs) != 4 || recs[3].GPUs[0].Util != 3 {
		t.Fatalf("records %d", len(recs))
	}
	flush(t, w)
	if n := len(readAll(t, open(t, w.Path()))); n != 6 {
		t.Fatalf("source has %d records", n)
	}
}
