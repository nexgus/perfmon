// Command licgen 產生第三方授權清單, 輸出為前端的 JSON 資料檔, 由 build.sh 於每次
// 建置時呼叫.
//
// 用法:
//
//	go run . -root <專案根目錄> -npm <npm 套件清單>
//
// 清單分為三類, 產生過程不需網路:
//   - Go 的相依套件: 以 go list -deps 列出實際編譯進 GUI (darwin/arm64 與
//     windows/amd64) 與遠端程式 (linux/amd64) 的 module, 自本機 module cache
//     讀取授權檔. go.mod 的 require 未標為 indirect 者為直接引用. Go 的標準
//     函式庫與 runtime 另列一筆直接引用, 授權取自 GOROOT. module 內實際編譯的
//     子目錄自帶授權檔, 或 module 的授權檔以 "Files:" 段落標明其授權者, 各列一筆
//     間接引用; module 本身只收錄授權檔中第一個 "Files:" 之前的部分.
//   - 前端的 npm 相依套件: npm 套件清單由 Vite 建置時寫出, 每行為
//     "<名稱>\t<目錄>", 只含實際打包進前端產出者. frontend/package.json 的
//     dependencies 所列者為直接引用. 套件本身未附授權檔者, 改讀
//     licenses/npm/<名稱>/ 內由專案維護的授權檔.
//   - 其他素材: licenses/other-materials.json 為人工維護的清單, 授權條文存於
//     licenses/ 之下, 一律為直接引用.
//
// 授權條文逐字取自授權檔, 附有 NOTICE 檔時一併納入. 輸出依固定順序排列, 不含
// 本機路徑, 相依套件未變時輸出逐位元組相同. 找不到授權檔時以非零碼結束.
package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strings"

	"github.com/google/licensecheck"
)

// entry 為清單中的單一元件.
type entry struct {
	Name    string `json:"name"`
	Version string `json:"version"`
	URL     string `json:"url"`
	License string `json:"license"`
	Text    string `json:"text"`
}

// group 依直接引用與間接引用分開存放元件.
type group struct {
	Direct   []entry `json:"direct"`
	Indirect []entry `json:"indirect"`
}

// output 為資料檔的頂層結構.
type output struct {
	Go    group   `json:"go"`
	Npm   group   `json:"npm"`
	Other []entry `json:"other"`
}

// target 為一個實際建置的 Go 目標, 其環境須與 build.sh 的建置設定一致.
type target struct {
	pkg  string
	goos string
	arch string
	cgo  string
}

var targets = []target{
	{"./cmd/cli", "linux", "amd64", "0"},
	{"./cmd/gui", "darwin", "arm64", "1"},
	{"./cmd/gui", "windows", "amd64", "0"},
}

// buildTags 須與 build.sh 傳給 go build 的 -tags 一致.
const buildTags = "production"

// licenseNameRe 比對常見的授權檔名.
var licenseNameRe = regexp.MustCompile(`(?i)^(LICEN[SC]E|COPYING|COPYRIGHT)([.\-].*)?$`)

// noticeNameRe 比對 NOTICE 檔名.
var noticeNameRe = regexp.MustCompile(`(?i)^NOTICE([.\-].*)?$`)

func main() {
	root := flag.String("root", "", "project root directory")
	npmList := flag.String("npm", "", "list of bundled npm packages written by the Vite build")
	flag.Parse()
	if *root == "" || *npmList == "" || flag.NArg() > 0 {
		fmt.Fprintln(os.Stderr, "usage: licgen -root <dir> -npm <file>")
		os.Exit(2)
	}

	var out output
	var err error
	if out.Go, err = collectGo(*root); err != nil {
		fail(err)
	}
	if out.Npm, err = collectNpm(*root, *npmList); err != nil {
		fail(err)
	}
	if out.Other, err = collectOther(*root); err != nil {
		fail(err)
	}

	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	if err := enc.Encode(out); err != nil {
		fail(err)
	}
	os.Stdout.Write(buf.Bytes())
}

// fail 輸出錯誤訊息後以非零碼結束.
func fail(err error) {
	fmt.Fprintf(os.Stderr, "licgen: %v\n", err)
	os.Exit(1)
}

// goModule 為 go list -json 輸出中的 Module 欄位.
type goModule struct {
	Path    string
	Version string
	Dir     string
	Main    bool
	Replace *goModule
}

// collectGo 列出所有建置目標實際編譯進執行檔的 module 聯集並讀取其授權, 另列 Go
// 本身 (標準函式庫與 runtime) 一筆, 以及 module 內子目錄自帶授權檔者各一筆.
func collectGo(root string) (group, error) {
	modules := map[string]goModule{}
	// pkgDirs 記錄各 module 實際編譯的 package 目錄, 供搜尋子目錄的授權檔.
	pkgDirs := map[string]map[string]bool{}
	usesStd := false
	for _, t := range targets {
		cmd := exec.Command("go", "list", "-e", "-deps", "-tags", buildTags, "-json=Dir,Standard,Module", t.pkg)
		cmd.Dir = root
		cmd.Env = append(os.Environ(), "GOOS="+t.goos, "GOARCH="+t.arch, "CGO_ENABLED="+t.cgo)
		cmd.Stderr = os.Stderr
		data, err := cmd.Output()
		if err != nil {
			return group{}, fmt.Errorf("go list %s (%s/%s): %w", t.pkg, t.goos, t.arch, err)
		}
		dec := json.NewDecoder(bytes.NewReader(data))
		for {
			var p struct {
				Dir      string
				Standard bool
				Module   *goModule
			}
			if err := dec.Decode(&p); errors.Is(err, io.EOF) {
				break
			} else if err != nil {
				return group{}, fmt.Errorf("parse go list output: %w", err)
			}
			if p.Standard {
				usesStd = true
				continue
			}
			if p.Module == nil || p.Module.Main {
				continue
			}
			m := *p.Module
			if m.Replace != nil {
				m.Dir = m.Replace.Dir
				m.Version = m.Replace.Version
			}
			modules[m.Path] = m
			if pkgDirs[m.Path] == nil {
				pkgDirs[m.Path] = map[string]bool{}
			}
			if p.Dir != "" {
				pkgDirs[m.Path][p.Dir] = true
			}
		}
	}

	direct, err := goDirect(root)
	if err != nil {
		return group{}, err
	}

	g := group{Direct: []entry{}, Indirect: []entry{}}
	if usesStd {
		e, err := goToolchainEntry(root)
		if err != nil {
			return group{}, err
		}
		g.Direct = append(g.Direct, e)
	}
	for _, m := range modules {
		text, err := licenseText(m.Dir)
		if err != nil {
			return group{}, fmt.Errorf("go module %s: %w", m.Path, err)
		}
		mainText, sections, err := splitSections(text)
		if err != nil {
			return group{}, fmt.Errorf("go module %s: %w", m.Path, err)
		}
		license, err := classify(mainText)
		if err != nil {
			return group{}, fmt.Errorf("go module %s: %w", m.Path, err)
		}
		e := entry{
			Name:    m.Path,
			Version: m.Version,
			URL:     "https://pkg.go.dev/" + m.Path,
			License: license,
			Text:    mainText,
		}
		if direct[m.Path] {
			g.Direct = append(g.Direct, e)
		} else {
			g.Indirect = append(g.Indirect, e)
		}

		// 子目錄自帶的授權檔, 以及授權檔中以 "Files:" 標明的段落, 皆屬於 module 內
		// 收錄的他人程式碼, 一律列為間接引用.
		nested, err := nestedLicenses(m.Dir, pkgDirs[m.Path])
		if err != nil {
			return group{}, fmt.Errorf("go module %s: %w", m.Path, err)
		}
		listed := map[string]bool{}
		for _, n := range nested {
			listed[n.rel] = true
		}
		used, err := usedSections(m.Dir, pkgDirs[m.Path], sections)
		if err != nil {
			return group{}, fmt.Errorf("go module %s: %w", m.Path, err)
		}
		for _, u := range used {
			if !listed[u.rel] {
				nested = append(nested, u)
			}
		}
		for _, n := range nested {
			license, err := classify(n.text)
			if err != nil {
				return group{}, fmt.Errorf("go module %s/%s: %w", m.Path, n.rel, err)
			}
			g.Indirect = append(g.Indirect, entry{
				Name:    m.Path + "/" + n.rel,
				Version: m.Version,
				URL:     e.URL,
				License: license,
				Text:    n.text,
			})
		}
	}
	sortEntries(g.Direct)
	sortEntries(g.Indirect)
	return g, nil
}

// goToolchainEntry 回傳 Go 本身的條目, 涵蓋編譯進每個執行檔的標準函式庫與
// runtime, 授權取自 GOROOT 頂層的授權檔.
//
// GOROOT 內子目錄自帶的授權檔不另列: src/vendor 下的 golang.org/x 套件與 Go 本身
// 同為 The Go Authors 的 BSD-3-Clause 授權; crypto/internal/boring 的 BoringSSL
// 授權只在以 GOEXPERIMENT=boringcrypto 建置時適用, build.sh 未啟用該設定.
func goToolchainEntry(root string) (entry, error) {
	cmd := exec.Command("go", "env", "GOVERSION", "GOROOT")
	cmd.Dir = root
	cmd.Stderr = os.Stderr
	data, err := cmd.Output()
	if err != nil {
		return entry{}, fmt.Errorf("go env: %w", err)
	}
	lines := strings.Split(strings.TrimSpace(string(data)), "\n")
	if len(lines) != 2 {
		return entry{}, fmt.Errorf("unexpected go env output: %q", data)
	}
	text, err := licenseText(lines[1])
	if err != nil {
		return entry{}, fmt.Errorf("go toolchain: %w", err)
	}
	license, err := classify(text)
	if err != nil {
		return entry{}, fmt.Errorf("go toolchain: %w", err)
	}
	return entry{
		Name:    "Go standard library and runtime",
		Version: strings.TrimPrefix(lines[0], "go"),
		URL:     "https://go.dev/",
		License: license,
		Text:    text,
	}, nil
}

// section 為授權檔中以 "Files:" 標明適用目錄的段落. dirs 為各 "Files:" 行所列的
// 目錄, 相對於 module 根目錄, 以 / 分隔.
type section struct {
	dirs []string
	text string
}

var (
	filesLineRe = regexp.MustCompile(`^Files:\s*(\S+)\s*$`)
	ruleLineRe  = regexp.MustCompile(`^-{3,}\s*$`)
)

// splitSections 把授權檔拆為適用於 module 本身的部分與各 "Files:" 段落. 授權檔
// 以 "Files: <目錄>/*" 一行或連續數行標明其後段落的適用目錄, 段落之間以一行減號
// 分隔; 第一個 "Files:" 之前的部分適用於 module 本身. "Files:" 行與分隔線不屬於
// 授權條文, 不納入各部分. 附加於授權檔之後的 NOTICE 歸於 module 本身. 授權檔
// 沒有 "Files:" 行時原樣回傳. "Files:" 所列的不是 "<目錄>/*" 形式時回傳錯誤.
func splitSections(text string) (string, []section, error) {
	main, notice, hasNotice := strings.Cut(text, noticeMarker)
	lines := strings.Split(main, "\n")
	var starts []int
	for i := 0; i < len(lines); i++ {
		if filesLineRe.MatchString(lines[i]) && (i == 0 || !filesLineRe.MatchString(lines[i-1])) {
			starts = append(starts, i)
		}
	}
	if len(starts) == 0 {
		return text, nil, nil
	}
	// cut 回傳段落標頭 (分隔線與 "Files:" 行) 之前的內容的結束位置.
	cut := func(start int) int {
		i := start
		for i > 0 && strings.TrimSpace(lines[i-1]) == "" {
			i--
		}
		if i > 0 && ruleLineRe.MatchString(lines[i-1]) {
			i--
		}
		return i
	}
	join := func(ls []string) string {
		return strings.Trim(strings.Join(ls, "\n"), "\n")
	}
	head := join(lines[:cut(starts[0])])
	if hasNotice {
		head += noticeMarker + notice
	}
	var sections []section
	for k, s := range starts {
		var dirs []string
		i := s
		for ; i < len(lines) && filesLineRe.MatchString(lines[i]); i++ {
			pattern := filesLineRe.FindStringSubmatch(lines[i])[1]
			dir, ok := strings.CutSuffix(pattern, "/*")
			if !ok || dir == "" || strings.ContainsAny(dir, "*?[") {
				return "", nil, fmt.Errorf("unsupported pattern %q in license file", lines[i])
			}
			dirs = append(dirs, dir)
		}
		end := len(lines)
		if k+1 < len(starts) {
			end = cut(starts[k+1])
		}
		sections = append(sections, section{dirs: dirs, text: join(lines[i:end])})
	}
	return head, sections, nil
}

// usedSections 回傳 sections 中適用於實際編譯的 package 目錄者, 每個適用的目錄
// 一筆, 依路徑排序.
func usedSections(modDir string, pkgDirs map[string]bool, sections []section) ([]nestedLicense, error) {
	modDir = filepath.Clean(modDir)
	var rels []string
	for d := range pkgDirs {
		rel, err := filepath.Rel(modDir, filepath.Clean(d))
		if err != nil {
			return nil, err
		}
		rels = append(rels, filepath.ToSlash(rel))
	}
	var out []nestedLicense
	for _, s := range sections {
		for _, dir := range s.dirs {
			for _, rel := range rels {
				if rel == dir || strings.HasPrefix(rel, dir+"/") {
					out = append(out, nestedLicense{rel: dir, text: s.text})
					break
				}
			}
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].rel < out[j].rel })
	return out, nil
}

// nestedLicense 為 module 內某個子目錄自帶的授權, rel 為該子目錄相對於 module
// 根目錄的路徑, 以 / 分隔.
type nestedLicense struct {
	rel  string
	text string
}

// nestedLicenses 自 pkgDirs 內每個 package 目錄逐層往上找到 module 根目錄為止,
// 回傳途中 (不含根目錄) 附有授權檔的子目錄, 依路徑排序.
func nestedLicenses(modDir string, pkgDirs map[string]bool) ([]nestedLicense, error) {
	modDir = filepath.Clean(modDir)
	seen := map[string]bool{}
	var out []nestedLicense
	for d := range pkgDirs {
		for d = filepath.Clean(d); d != modDir && strings.HasPrefix(d, modDir+string(filepath.Separator)); d = filepath.Dir(d) {
			if seen[d] {
				break
			}
			seen[d] = true
			text, err := licenseText(d)
			if errors.Is(err, errNoLicense) {
				continue
			} else if err != nil {
				return nil, err
			}
			rel, err := filepath.Rel(modDir, d)
			if err != nil {
				return nil, err
			}
			out = append(out, nestedLicense{rel: filepath.ToSlash(rel), text: text})
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].rel < out[j].rel })
	return out, nil
}

// goDirect 回傳 go.mod 的 require 中未標為 indirect 的 module 路徑集合.
func goDirect(root string) (map[string]bool, error) {
	cmd := exec.Command("go", "mod", "edit", "-json")
	cmd.Dir = root
	cmd.Stderr = os.Stderr
	data, err := cmd.Output()
	if err != nil {
		return nil, fmt.Errorf("go mod edit -json: %w", err)
	}
	var mod struct {
		Require []struct {
			Path     string
			Indirect bool
		}
	}
	if err := json.Unmarshal(data, &mod); err != nil {
		return nil, fmt.Errorf("parse go.mod: %w", err)
	}
	direct := map[string]bool{}
	for _, r := range mod.Require {
		if !r.Indirect {
			direct[r.Path] = true
		}
	}
	return direct, nil
}

// packageJSON 為 package.json 中本工具使用的欄位.
type packageJSON struct {
	Name         string            `json:"name"`
	Version      string            `json:"version"`
	License      json.RawMessage   `json:"license"`
	Dependencies map[string]string `json:"dependencies"`
}

// readPackageJSON 讀取 dir 內的 package.json.
func readPackageJSON(dir string) (packageJSON, error) {
	var p packageJSON
	data, err := os.ReadFile(filepath.Join(dir, "package.json"))
	if err != nil {
		return p, err
	}
	err = json.Unmarshal(data, &p)
	return p, err
}

// spdxOf 取出 package.json 的 license 欄位, 支援字串與舊式 {"type": ...} 物件.
func spdxOf(raw json.RawMessage) string {
	var s string
	if json.Unmarshal(raw, &s) == nil {
		return s
	}
	var obj struct{ Type string }
	if json.Unmarshal(raw, &obj) == nil {
		return obj.Type
	}
	return ""
}

// collectNpm 讀取 Vite 寫出的 npm 套件清單並讀取各套件的授權.
func collectNpm(root, listPath string) (group, error) {
	top, err := readPackageJSON(filepath.Join(root, "frontend"))
	if err != nil {
		return group{}, fmt.Errorf("frontend/package.json: %w", err)
	}
	f, err := os.Open(listPath)
	if err != nil {
		return group{}, err
	}
	defer f.Close()

	g := group{Direct: []entry{}, Indirect: []entry{}}
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		line := sc.Text()
		if line == "" {
			continue
		}
		name, dir, ok := strings.Cut(line, "\t")
		if !ok {
			return group{}, fmt.Errorf("malformed line in %s: %q", listPath, line)
		}
		p, err := readPackageJSON(dir)
		if err != nil {
			return group{}, fmt.Errorf("npm package %s: %w", name, err)
		}
		text, err := licenseText(dir)
		if errors.Is(err, errNoLicense) {
			// 套件未附授權檔時改讀專案維護的授權檔.
			text, err = licenseText(filepath.Join(root, "licenses", "npm", filepath.FromSlash(name)))
		}
		if err != nil {
			return group{}, fmt.Errorf("npm package %s: %w", name, err)
		}
		license := spdxOf(p.License)
		if license == "" {
			if license, err = classify(text); err != nil {
				return group{}, fmt.Errorf("npm package %s: %w", name, err)
			}
		}
		e := entry{
			Name:    name,
			Version: p.Version,
			URL:     "https://www.npmjs.com/package/" + name,
			License: license,
			Text:    text,
		}
		if _, ok := top.Dependencies[name]; ok {
			g.Direct = append(g.Direct, e)
		} else {
			g.Indirect = append(g.Indirect, e)
		}
	}
	if err := sc.Err(); err != nil {
		return group{}, err
	}
	sortEntries(g.Direct)
	sortEntries(g.Indirect)
	return g, nil
}

// otherMaterial 為 licenses/other-materials.json 中的單筆素材. File 為授權條文
// 檔案相對於 licenses/ 的路徑.
type otherMaterial struct {
	Name    string `json:"name"`
	Version string `json:"version"`
	URL     string `json:"url"`
	License string `json:"license"`
	File    string `json:"file"`
}

// collectOther 讀取人工維護的其他素材清單.
func collectOther(root string) ([]entry, error) {
	dir := filepath.Join(root, "licenses")
	data, err := os.ReadFile(filepath.Join(dir, "other-materials.json"))
	if err != nil {
		return nil, err
	}
	var items []otherMaterial
	if err := json.Unmarshal(data, &items); err != nil {
		return nil, fmt.Errorf("parse licenses/other-materials.json: %w", err)
	}
	entries := []entry{}
	for _, it := range items {
		if it.Name == "" || it.License == "" || it.File == "" {
			return nil, fmt.Errorf("licenses/other-materials.json: entry %q must provide name, license and file", it.Name)
		}
		body, err := os.ReadFile(filepath.Join(dir, filepath.FromSlash(it.File)))
		if err != nil {
			return nil, fmt.Errorf("material %s: %w", it.Name, err)
		}
		entries = append(entries, entry{
			Name:    it.Name,
			Version: it.Version,
			URL:     it.URL,
			License: it.License,
			Text:    strings.TrimRight(string(body), "\n"),
		})
	}
	sortEntries(entries)
	return entries, nil
}

var errNoLicense = errors.New("no license file found")

// licenseText 讀取 dir 頂層的授權檔, 有 NOTICE 檔時附加於後. 名為 LICENSE 的
// 檔案優先, 其次依檔名的字典序.
func licenseText(dir string) (string, error) {
	ents, err := os.ReadDir(dir)
	if errors.Is(err, os.ErrNotExist) {
		return "", errNoLicense
	} else if err != nil {
		return "", err
	}
	var licenses, notices []string
	for _, e := range ents {
		if e.IsDir() {
			continue
		}
		switch {
		case licenseNameRe.MatchString(e.Name()):
			licenses = append(licenses, e.Name())
		case noticeNameRe.MatchString(e.Name()):
			notices = append(notices, e.Name())
		}
	}
	if len(licenses) == 0 {
		return "", errNoLicense
	}
	sort.Slice(licenses, func(i, j int) bool {
		bi := strings.EqualFold(strings.SplitN(licenses[i], ".", 2)[0], "LICENSE")
		bj := strings.EqualFold(strings.SplitN(licenses[j], ".", 2)[0], "LICENSE")
		if bi != bj {
			return bi
		}
		return licenses[i] < licenses[j]
	})
	sort.Strings(notices)

	body, err := os.ReadFile(filepath.Join(dir, licenses[0]))
	if err != nil {
		return "", err
	}
	text := strings.TrimRight(string(body), "\n")
	for _, n := range notices {
		nb, err := os.ReadFile(filepath.Join(dir, n))
		if err != nil {
			return "", err
		}
		if s := strings.TrimRight(string(nb), "\n"); strings.TrimSpace(s) != "" {
			text += noticeMarker + s
		}
	}
	return text, nil
}

// noticeMarker 分隔授權檔與其後附加的 NOTICE 檔.
const noticeMarker = "\n\n--- NOTICE ---\n\n"

// classify 以 licensecheck 判定授權種類, 無法判定時回傳空字串. 條文含有多種
// 授權時無從判斷各授權的適用範圍, 回傳錯誤, 須人工處理.
func classify(text string) (string, error) {
	cov := licensecheck.Scan([]byte(text))
	var ids []string
	for _, m := range cov.Match {
		if !slices.Contains(ids, m.ID) {
			ids = append(ids, m.ID)
		}
	}
	switch len(ids) {
	case 0:
		return "", nil
	case 1:
		return ids[0], nil
	}
	return "", fmt.Errorf("license file contains several licenses (%s) without \"Files:\" sections", strings.Join(ids, ", "))
}

// sortEntries 依名稱 (不分大小寫, 相同時再依原字串) 排序.
func sortEntries(es []entry) {
	sort.Slice(es, func(i, j int) bool {
		li, lj := strings.ToLower(es[i].Name), strings.ToLower(es[j].Name)
		if li != lj {
			return li < lj
		}
		return es[i].Name < es[j].Name
	})
}
