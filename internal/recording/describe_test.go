package recording

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"sync"
	"testing"
)

// fileParts 回傳記錄檔的說明區成員與記錄區的位元組.
func fileParts(t *testing.T, path string) (map[string]json.RawMessage, []byte) {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	m := int(le.Uint32(b[12:]))
	var members map[string]json.RawMessage
	if err := json.Unmarshal(b[fixedSize:fixedSize+m], &members); err != nil {
		t.Fatal(err)
	}
	return members, b[fixedSize+m:]
}

// withUnknownMember 於記錄檔的說明區加入不認得的成員 future, 記錄區不變.
func withUnknownMember(t *testing.T, path string) {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	m := int(le.Uint32(b[12:]))
	meta := append([]byte(`{"future":{"a":[1,2]},`), b[fixedSize+1:fixedSize+m]...)
	out := append([]byte{}, b[:fixedSize]...)
	le.PutUint32(out[12:], uint32(len(meta)))
	out = append(append(out, meta...), b[fixedSize+m:]...)
	if err := os.WriteFile(path, out, 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestNormalizeDescription(t *testing.T) {
	for in, want := range map[string]string{
		"":                      "",
		"  a b  ":               "a b",
		"a\tb":                  "a b",
		"a\nb":                  "a b",
		"a\r\nb":                "a b",
		"a\rb":                  "a b",
		"a\n\n\tb":              "a   b",
		"\n\t 前後 \t\n":          "前後",
		"x\u3000y":              "x\u3000y",
		"<script>&\"quote\"</>": "<script>&\"quote\"</>",
	} {
		if got := NormalizeDescription(in); got != want {
			t.Errorf("NormalizeDescription(%q) = %q, want %q", in, got, want)
		}
	}
}

// TestSetDescription 確認描述寫入後讀回相同, 說明區其他成員 (含不認得者) 與記錄區不變,
// 空描述不寫入成員, 換行與 tab 正規化.
func TestSetDescription(t *testing.T) {
	path := writeRecording(t, t.TempDir(), "u@h", t0)
	withUnknownMember(t, path)
	before, area := fileParts(t, path)
	recsBefore := readAll(t, open(t, path))
	if _, ok := before[descriptionMember]; ok {
		t.Fatal("new file has a description member")
	}

	if err := SetDescription(path, " GPU\tburn-in\r\ntest <&> \n"); err != nil {
		t.Fatal(err)
	}
	f := open(t, path)
	if got := f.Header().Description; got != "GPU burn-in test <&>" {
		t.Fatalf("description = %q", got)
	}
	members, area2 := fileParts(t, path)
	if !bytes.Equal(area, area2) {
		t.Fatal("record area changed")
	}
	if string(members[descriptionMember]) != `"GPU burn-in test <&>"` {
		t.Fatalf("member = %s", members[descriptionMember])
	}
	for k, v := range before {
		var a, b any
		json.Unmarshal(v, &a)
		json.Unmarshal(members[k], &b)
		if !reflect.DeepEqual(a, b) {
			t.Fatalf("member %s changed: %s -> %s", k, v, members[k])
		}
	}
	if !reflect.DeepEqual(readAll(t, f), recsBefore) {
		t.Fatal("records changed")
	}

	// 改為只有空白的描述即移除成員.
	if err := SetDescription(path, " \t\n"); err != nil {
		t.Fatal(err)
	}
	members, area3 := fileParts(t, path)
	if _, ok := members[descriptionMember]; ok || !bytes.Equal(area, area3) {
		t.Fatalf("empty description: members %v, area equal %v", members, bytes.Equal(area, area3))
	}
	if _, ok := members["future"]; !ok {
		t.Fatal("unknown member lost")
	}
	if open(t, path).Header().Description != "" {
		t.Fatal("description not cleared")
	}
	entries, _ := os.ReadDir(dirOf(path))
	if len(entries) != 1 {
		t.Fatalf("temporary files left: %v", entries)
	}
}

// TestDescriptionHeader 確認建立檔案時的描述寫入說明區, 型別不符的描述視為沒有描述.
func TestDescriptionHeader(t *testing.T) {
	dir := t.TempDir()
	w, err := Create(dir, Header{Host: "a@b", TWall0: t0, TS0: ts0, Devices: devicesJSON(1), Description: "x\ny"})
	if err != nil {
		t.Fatal(err)
	}
	if w.Description() != "x y" {
		t.Fatalf("writer description %q", w.Description())
	}
	w.Close()
	if d := open(t, w.Path()).Header().Description; d != "x y" {
		t.Fatalf("description %q", d)
	}
	b, _ := os.ReadFile(w.Path())
	m := int(le.Uint32(b[12:]))
	meta := bytes.Replace(b[fixedSize:fixedSize+m], []byte(`"description":"x y"`), []byte(`"description":12345`), 1)
	le.PutUint32(b[12:], uint32(len(meta)))
	out := append(append(append([]byte{}, b[:fixedSize]...), meta...), b[fixedSize+m:]...)
	os.WriteFile(w.Path(), out, 0o644)
	if d := open(t, w.Path()).Header().Description; d != "" {
		t.Fatalf("description of wrong type = %q", d)
	}
}

// TestWriterSetDescription 確認連線中改寫描述時, 改寫前後與期間加入的記錄皆寫入, 所有區塊有效.
func TestWriterSetDescription(t *testing.T) {
	w := newCPUWriter(t, 1)
	n := 0
	add := func() {
		t.Helper()
		_, err := w.Add(Sample{TS: ts0 + float64(n), IntervalMS: 1000,
			GPUs:     []GPUSample{{ID: 0, Util: i64(int64(n))}},
			GPUProcs: []GPUProcs{rawProcs(0, `{"pid":1,"mem":`+itoa(n)+`}`)},
			CPUProcs: cpuProcs(`{"pid":9,"start_time":1,"cpu_time_ms":` + itoa(n) + `}`)})
		if err != nil {
			t.Fatal(err)
		}
		n++
	}
	add()
	add()
	flush(t, w)
	add()
	// 尚未存檔的記錄於改寫前存檔.
	if err := w.SetDescription("first"); err != nil {
		t.Fatal(err)
	}
	add()
	flush(t, w)
	add()
	if err := w.SetDescription("a much longer description than before, so the header grows"); err != nil {
		t.Fatal(err)
	}
	// 改寫期間由其他 goroutine 加入的記錄.
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		for i := 0; i < 20; i++ {
			w.AddError(ts0+100+float64(i), "e")
		}
	}()
	if err := w.SetDescription(""); err != nil {
		t.Fatal(err)
	}
	wg.Wait()
	if err := w.SetDescription("final"); err != nil {
		t.Fatal(err)
	}
	add()
	add()
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	f := open(t, w.Path())
	if f.Header().Description != "final" {
		t.Fatalf("description %q", f.Header().Description)
	}
	var samples, errs int
	for _, r := range readAll(t, f) {
		switch r.Kind {
		case KindSample:
			if r.GPUs[0].Util != int64(samples) {
				t.Fatalf("sample %d util %d", samples, r.GPUs[0].Util)
			}
			samples++
		case KindError:
			errs++
		}
	}
	if samples != n || errs != 20 {
		t.Fatalf("samples %d/%d, errors %d", samples, n, errs)
	}
	checkBlocks(t, f)
	cur, _, err := f.ProcessesAt(math64Max)
	if err != nil || cur == nil || len(cur.CPUProcs) != 1 || *cur.CPUProcs[0].CPUTimeMS != uint64(n-1) {
		t.Fatalf("processes %v %v", cur, err)
	}
}

// TestWriterSetDescriptionFailure 確認連線中改寫描述失敗時回傳錯誤, 描述不變, 寫入端繼續附加,
// 所有記錄皆保留.
func TestWriterSetDescriptionFailure(t *testing.T) {
	w := newCPUWriter(t, 1)
	add := func(i int) {
		t.Helper()
		if _, err := w.Add(Sample{TS: ts0 + float64(i), IntervalMS: 1000, GPUs: []GPUSample{{ID: 0, Util: i64(int64(i))}}}); err != nil {
			t.Fatal(err)
		}
	}
	add(0)
	if err := w.SetDescription("kept"); err != nil {
		t.Fatal(err)
	}
	add(1)
	path := w.path
	// 路徑指向不存在的目錄時, 改寫與重新開啟皆失敗, 緩衝中的記錄已先存檔.
	w.path = path + ".missing/x.perfrec"
	if err := w.SetDescription("lost"); err == nil {
		t.Fatal("rewrite succeeded")
	}
	if w.Description() != "kept" {
		t.Fatalf("description %q", w.Description())
	}
	add(2)
	if err := w.Flush(); err == nil {
		t.Fatal("flush without an open file succeeded")
	}
	// 路徑恢復後由下次存檔重新開啟.
	w.path = path
	add(3)
	flush(t, w)
	add(4)
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	f := open(t, path)
	if f.Header().Description != "kept" {
		t.Fatalf("file description %q", f.Header().Description)
	}
	recs := readAll(t, f)
	if len(recs) != 5 {
		t.Fatalf("%d records", len(recs))
	}
	for i, r := range recs {
		if r.GPUs[0].Util != int64(i) {
			t.Fatalf("record %d util %d", i, r.GPUs[0].Util)
		}
	}
	checkBlocks(t, f)
}

// TestRehostKeepsDescription 確認變更主機識別而改寫記錄檔時描述保留.
func TestRehostKeepsDescription(t *testing.T) {
	dir := t.TempDir()
	path := writeRecording(t, dir, "u@h", t0)
	if err := SetDescription(path, "keep"); err != nil {
		t.Fatal(err)
	}
	if err := Rehost(dir, "u@h", "u@h:2222"); err != nil {
		t.Fatal(err)
	}
	f := open(t, HostDir(dir, "u@h:2222")+"/"+filepath.Base(path))
	if h := f.Header(); h.Host != "u@h:2222" || h.Description != "keep" {
		t.Fatalf("header %+v", h)
	}
}
