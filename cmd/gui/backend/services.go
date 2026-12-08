package backend

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"

	"github.com/wailsapp/wails/v3/pkg/application"

	"rsm/internal/appinfo"
	"rsm/internal/history"
	"rsm/internal/monitor"
	"rsm/internal/recording"
	"rsm/internal/settings"
	"rsm/internal/version"
)

func sshDir() (string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(home, ".ssh"), nil
}

// RecordingService 提供記錄檔清單與歷史畫面所需的查詢.
type RecordingService struct{ b *Backend }

// List 列出所有記錄檔, 依主機分組; 寫入中的檔案標示為 active.
func (s *RecordingService) List() (*history.Listing, error) {
	l, err := history.List(s.b.dataDir, s.b.monitor.ActiveRecordings())
	return l, toErr(err)
}

// Delete 刪除記錄檔, 逐檔回傳結果. 寫入中的檔案不刪除, code 為 active.
func (s *RecordingService) Delete(paths []string) []DeleteResult {
	active := s.b.monitor.ActiveRecordings()
	out := make([]DeleteResult, 0, len(paths))
	for _, p := range paths {
		r := DeleteResult{Path: p}
		if err := toErr(history.Delete(s.b.dataDir, p, active)); err != nil {
			r.Code, r.Error = monitor.CodeOf(err), err.Error()
		}
		out = append(out, r)
	}
	return out
}

// Query 查詢 paths 所列記錄檔 (應屬同一台主機) 於 [from, to] (Unix 微秒) 的曲線
// 資料, width 為曲線圖的像素寬度, fields 為 GPU 的欄位, 為空時回傳全部欄位. logicalCPUs
// 為要回傳使用率曲線的邏輯 CPU 全域編號; 各實體 CPU 的 UTIL 與記憶體的佔比一律回傳.
// readings 為真時另附文字讀數用的序列, 見 history.ReadingSeries. 寫入中的檔案只含已存檔的內容.
func (s *RecordingService) Query(ctx context.Context, paths []string, from, to int64, width int, fields []history.Field, logicalCPUs []int, readings bool) (*history.Result, error) {
	res, err := history.QueryRange(ctx, paths, history.Query{From: from, To: to, Width: width, Fields: fields, LogicalCPUs: logicalCPUs, Readings: readings})
	return res, toErr(err)
}

// ProcessesAt 回傳記錄檔中時刻不晚於 t (Unix 微秒) 的最近一次取樣的程序卡片內容, 即 CPU 與
// GPU 程序列表合併後的各列; 沒有該次取樣, 或其程序列表因檔案損壞而無法還原時回傳 null.
func (s *RecordingService) ProcessesAt(path string, t int64) (*history.ProcessList, error) {
	p, err := history.ProcessesAt(path, t)
	return p, toErr(err)
}

// Maxima 回傳記錄檔中各實體 CPU, 記憶體與各 GPU 每項數值的最大值與其出現處 (Unix 微秒).
func (s *RecordingService) Maxima(path string) (*history.MaximaResult, error) {
	m, err := history.Maxima(path)
	return m, toErr(err)
}

// SampleAt 回傳記錄檔中時刻不晚於 t (Unix 微秒) 的最近一筆取樣; 沒有, 距 t 超過取樣間隔
// 的 2 倍, 或其與 t 之間有斷線記錄時回傳 null.
func (s *RecordingService) SampleAt(path string, t int64) (*history.SampleAtResult, error) {
	r, err := history.SampleAt(path, t)
	return r, toErr(err)
}

// SetDescription 把記錄檔的描述改為 description; 換行與 tab 各換成一個空白, 去除前後空白, 結果為
// 空字串表示沒有描述. 連線中的檔案由其寫入端改寫, 期間收到的取樣不會遺失. path 不是記錄檔目錄內
// 的記錄檔時回傳 invalid.
func (s *RecordingService) SetDescription(path, description string) error {
	abs, err := history.CheckPath(s.b.dataDir, path)
	if err != nil {
		return toErr(err)
	}
	desc := recording.NormalizeDescription(description)
	handled, err := s.b.monitor.SetRecordingDescription(abs, desc)
	if !handled {
		err = recording.SetDescription(abs, desc)
	}
	return toErr(err)
}

// TrimMode 為裁剪的做法.
type TrimMode string

// 裁剪做法的可用值.
const (
	// TrimSaveAs 另存新檔, 原檔不動.
	TrimSaveAs TrimMode = "save_as"
	// TrimReplace 寫好新檔後刪除原檔, 描述沿用原檔.
	TrimReplace TrimMode = "replace"
)

// Trim 把記錄檔裁剪為 [from, to] (Unix 微秒) 之內的內容, 寫成同一主機目錄下的新檔並回傳其路徑.
// 保留自時刻不早於 from 的第一筆取樣至時刻不晚於 to 的最後一筆取樣. mode 為 save_as 時原檔不動,
// 新檔的描述為 description (換行與 tab 各換成一個空白, 去除前後空白); 為 replace 時刪除原檔,
// description 不使用, 描述沿用原檔. 連線中的檔案只取已存檔的內容, 且不可取代 (回傳 active).
// 範圍內沒有取樣或 mode 不合法時回傳 invalid; 失敗時原檔不變.
func (s *RecordingService) Trim(path string, from, to int64, mode TrimMode, description string) (string, error) {
	abs, err := history.CheckPath(s.b.dataDir, path)
	if err != nil {
		return "", toErr(err)
	}
	var desc *string
	switch mode {
	case TrimSaveAs:
		desc = &description
	case TrimReplace:
		if history.IsActive(abs, s.b.monitor.ActiveRecordings()) {
			return "", toErr(fmt.Errorf("%w: %s", history.ErrActiveFile, path))
		}
	default:
		return "", &monitor.Error{Code: monitor.CodeInvalid, Message: fmt.Sprintf("invalid trim mode %q", mode)}
	}
	out, err := recording.Trim(abs, from, to, desc, mode == TrimReplace)
	return out, toErr(err)
}

// SaveImage 以系統的存檔視窗讓使用者選擇位置, 把 PNG 圖片寫入. pngBase64 為圖片內容的 base64
// 字串, 可帶有 "data:image/png;base64," 前綴; defaultName 為預設檔名, 其中不可用於檔名的字元
// 換成 `_`. 回傳寫入的路徑; 使用者取消時回傳空字串. 寫入失敗時回傳 failed, 內容不是 base64 時回傳 invalid.
func (s *RecordingService) SaveImage(pngBase64, defaultName string) (string, error) {
	data, err := decodeImage(pngBase64)
	if err != nil {
		return "", &monitor.Error{Code: monitor.CodeInvalid, Message: "invalid image data: " + err.Error()}
	}
	app := application.Get()
	if app == nil {
		return "", nil
	}
	prepareSystemDialog(s.b.store.Snapshot().Language)
	path, err := app.Dialog.SaveFile().SetFilename(safeFileName(defaultName)).AddFilter("PNG", "*.png").PromptForSingleSelection()
	if err != nil || path == "" {
		return "", toErr(err)
	}
	if err := os.WriteFile(path, data, 0o644); err != nil {
		return "", toErr(err)
	}
	return path, nil
}

// decodeImage 解出 base64 字串的內容, 先去除 data URL 的前綴.
func decodeImage(s string) ([]byte, error) {
	if strings.HasPrefix(s, "data:") {
		if i := strings.Index(s, ","); i >= 0 {
			s = s[i+1:]
		}
	}
	return base64.StdEncoding.DecodeString(s)
}

// safeFileName 把檔名中不可用於檔名的字元 (Windows 保留的 < > : " / \ | ? * 與控制字元) 換成 `_`.
func safeFileName(name string) string {
	return strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f || strings.ContainsRune(`<>:"/\|?*`, r) {
			return '_'
		}
		return r
	}, name)
}

// Info 回傳記錄檔的主機, devices 資訊與起訖時刻.
func (s *RecordingService) Info(path string) (RecordingInfo, error) {
	f, err := recording.Open(path)
	if err != nil {
		return RecordingInfo{}, toErr(err)
	}
	defer f.Close()
	h := f.Header()
	info := RecordingInfo{Path: path, Host: h.Host, Description: h.Description, Start: h.TWall0, End: h.TWall0,
		Active: slices.Contains(s.b.monitor.ActiveRecordings(), path)}
	if err := json.Unmarshal(h.Devices, &info.Devices); err != nil {
		return RecordingInfo{}, toErr(err)
	}
	first, last, ok, err := f.TimeRange()
	if err != nil {
		return RecordingInfo{}, toErr(err)
	}
	if ok {
		info.Start, info.End, info.HasData = first, last, true
	}
	return info, nil
}

// SettingsService 提供設定的讀取與變更. 主機相關的設定見 HostService.
type SettingsService struct{ b *Backend }

// Choices 為各項設定的可選值. MinSpanMS 與 MaxMonitorSpanMS 為顯示範圍長度的下限與
// 監看畫面的上限, 單位為毫秒. SystemCurves, CPUCurves 與 MemoryCurves 為系統, CPU 與記憶體小卡可選的曲線. ScaleCurves 為系統, CPU 與 GPU
// 小卡右側刻度可選的曲線, 記憶體小卡沒有換算曲線.
type Choices struct {
	Curves           []settings.Curve       `json:"curves"`
	MinSpanMS        int64                  `json:"min_span_ms"`
	MaxMonitorSpanMS int64                  `json:"max_monitor_span_ms"`
	SystemCurves     []settings.SystemCurve `json:"system_curves"`
	CPUCurves        []settings.CPUCurve    `json:"cpu_curves"`
	MemoryCurves     []settings.MemoryCurve `json:"memory_curves"`
	ScaleCurves      ScaleChoices           `json:"scale_curves"`
}

// ScaleChoices 為各種小卡右側刻度可選的曲線.
type ScaleChoices struct {
	System []string `json:"system"`
	CPU    []string `json:"cpu"`
	GPU    []string `json:"gpu"`
}

// Get 回傳全部設定.
func (s *SettingsService) Get() settings.Data { return s.b.store.Snapshot() }

// Choices 回傳各項設定的可選值.
func (s *SettingsService) Choices() Choices {
	return Choices{
		Curves:    settings.AllCurves(),
		MinSpanMS: settings.MinSpanMS, MaxMonitorSpanMS: settings.MaxMonitorSpanMS,
		SystemCurves: settings.AllSystemCurves(),
		CPUCurves:    settings.AllCPUCurves(),
		MemoryCurves: settings.AllMemoryCurves(),
		ScaleCurves: ScaleChoices{
			System: settings.ScaleCurveChoices(settings.ScaleKindSystem),
			CPU:    settings.ScaleCurveChoices(settings.ScaleKindCPU),
			GPU:    settings.ScaleCurveChoices(settings.ScaleKindGPU),
		},
	}
}

// SetAppearance 變更外觀.
func (s *SettingsService) SetAppearance(v settings.Appearance) error {
	if err := s.b.store.SetAppearance(v); err != nil {
		return toErr(err)
	}
	s.b.uiChanged()
	return nil
}

// SetSizeUnits 變更容量的顯示單位制.
func (s *SettingsService) SetSizeUnits(v settings.SizeUnits) error {
	return toErr(s.b.store.SetSizeUnits(v))
}

// SetCardsPerRow 變更裝置區每列的小卡張數 (1 至 6).
func (s *SettingsService) SetCardsPerRow(n int) error {
	return toErr(s.b.store.SetCardsPerRow(n))
}

// SetLanguage 變更介面語言.
func (s *SettingsService) SetLanguage(v settings.Language) error {
	if err := s.b.store.SetLanguage(v); err != nil {
		return toErr(err)
	}
	s.b.uiChanged()
	return nil
}

// SetCurves 變更曲線的選擇, 依傳入的順序保留, 不得重複, 可為空.
func (s *SettingsService) SetCurves(curves []settings.Curve) error {
	if curves == nil {
		curves = []settings.Curve{}
	}
	return toErr(s.b.store.SetCurves(curves))
}

// SetSystemCurves 變更系統小卡曲線圖所畫的曲線, 依傳入的順序保留, 不得重複, 可為空.
func (s *SettingsService) SetSystemCurves(curves []settings.SystemCurve) error {
	if curves == nil {
		curves = []settings.SystemCurve{}
	}
	return toErr(s.b.store.SetSystemCurves(curves))
}

// SetCPUCurves 變更 CPU 小卡曲線圖所畫的曲線, 依傳入的順序保留, 不得重複, 可為空.
func (s *SettingsService) SetCPUCurves(curves []settings.CPUCurve) error {
	if curves == nil {
		curves = []settings.CPUCurve{}
	}
	return toErr(s.b.store.SetCPUCurves(curves))
}

// SetMemoryCurves 變更記憶體小卡曲線圖所畫的曲線, 依傳入的順序保留, 不得重複, 可為空.
func (s *SettingsService) SetMemoryCurves(curves []settings.MemoryCurve) error {
	if curves == nil {
		curves = []settings.MemoryCurve{}
	}
	return toErr(s.b.store.SetMemoryCurves(curves))
}

// SetScaleCurve 變更指定種類小卡 (system, cpu 或 gpu) 右側刻度所屬的曲線, 曲線須為該種類可選的值.
func (s *SettingsService) SetScaleCurve(kind settings.ScaleKind, curve string) error {
	return toErr(s.b.store.SetScaleCurve(kind, curve))
}

// SetRecordingsHost 記住記錄檔畫面展開的卡片. 主機卡片為記錄檔的主機識別, "無法開啟的檔案" 卡片為
// "@skipped", 全部收合時為空字串.
func (s *SettingsService) SetRecordingsHost(host string) error {
	return toErr(s.b.store.SetRecordingsHost(host))
}

// SetExportImage 變更匯出的圖片包含的內容.
func (s *SettingsService) SetExportImage(v settings.ExportImage) error {
	return toErr(s.b.store.SetExportImage(v))
}

// SetSidebarCollapsed 變更側欄是否收合為窄條.
func (s *SettingsService) SetSidebarCollapsed(collapsed bool) error {
	return toErr(s.b.store.SetSidebarCollapsed(collapsed))
}

// SetChartsHidden 變更是否隱藏曲線圖 (裝置區的精簡狀態), 所有主機與歷史畫面共用.
func (s *SettingsService) SetChartsHidden(hidden bool) error {
	return toErr(s.b.store.SetChartsHidden(hidden))
}

// SetReadoutBars 變更裝置小卡有固定上限的讀數下方是否顯示細長條, 所有主機與歷史畫面共用.
func (s *SettingsService) SetReadoutBars(on bool) error {
	return toErr(s.b.store.SetReadoutBars(on))
}

// SetLineWidth 變更裝置曲線圖的曲線線寬 (CSS 像素, 1.5 至 4, 間隔 0.5), 所有主機與歷史畫面共用.
func (s *SettingsService) SetLineWidth(w float64) error {
	return toErr(s.b.store.SetLineWidth(w))
}

// SetHiddenDevices 記住主機 (以 HostStatus.id 指定) 隱藏的裝置, 取代原有的內容. cpus 為
// 實體 CPU 的編號, gpus 為 devices 訊息的 id; 含負數時回傳 invalid.
func (s *SettingsService) SetHiddenDevices(hostID string, hidden settings.HiddenDevices) error {
	return toErr(s.b.store.SetHiddenDevices(hostID, hidden))
}

// SetLogicalCPUCurves 記住主機 (以 HostStatus.id 指定) 已加入曲線圖的邏輯 CPU 全域編號, 依
// 加入的先後排列, 取代原有的內容; 重複者只保留第一個, 含負數時回傳 invalid.
func (s *SettingsService) SetLogicalCPUCurves(hostID string, logicalCPUs []int) error {
	return toErr(s.b.store.SetLogicalCPUCurves(hostID, logicalCPUs))
}

// SetProcessesCollapsed 記住主機 (以 HostStatus.id 指定) 的程序卡片是否收合.
func (s *SettingsService) SetProcessesCollapsed(hostID string, collapsed bool) error {
	return toErr(s.b.store.SetProcsCollapsed(hostID, collapsed))
}

// SetMaximaCollapsed 記住主機 (以 HostStatus.id 指定) 的歷史畫面最大值卡片是否收合.
func (s *SettingsService) SetMaximaCollapsed(hostID string, collapsed bool) error {
	return toErr(s.b.store.SetMaximaCollapsed(hostID, collapsed))
}

// SetProcessSort 記住主機 (以 HostStatus.id 指定) 的程序卡片排序方式.
func (s *SettingsService) SetProcessSort(hostID string, sort settings.ProcSort) error {
	return toErr(s.b.store.SetProcSort(hostID, sort))
}

// SetProcessFilter 記住主機 (以 HostStatus.id 指定) 的程序卡片過濾條件; 沒有任何
// 條件時清除.
func (s *SettingsService) SetProcessFilter(hostID string, filter settings.ProcFilter) error {
	return toErr(s.b.store.SetProcFilter(hostID, filter))
}

// AppService 提供關於視窗所需的程式資訊與結束程式的確認.
type AppService struct{ b *Backend }

// AboutInfo 為程式資訊.
type AboutInfo struct {
	Name string `json:"name"`
	// Version 為完整版本字串 x.y.z[-stage.N]+<commit>[-dirty].
	Version string `json:"version"`
	// BuildDate 為建置時間, ISO 8601 格式; 未經建置腳本時為 unknown.
	BuildDate string `json:"build_date"`
	GoVersion string `json:"go_version"`
	// OSName 與 OSVersion 為作業系統的名稱與版本. Windows 的 OSVersion 為功能更新版本,
	// 例如 25H2.
	OSName    string `json:"os_name"`
	OSVersion string `json:"os_version"`
	// OSBuild 為 Windows 的完整組建號, 例如 26200.9457; 其他平台與取不到時為空字串.
	OSBuild string `json:"os_build"`
	// Platform 為 <GOOS>/<GOARCH>, 例如 darwin/arm64.
	Platform string `json:"platform"`
	// WebView2Version 為 Windows 的 WebView2 執行期版本, 其他平台與取不到時為空字串.
	// WebView 本身的版本由前端自 user agent 取得.
	WebView2Version string `json:"webview2_version"`
}

// About 回傳程式資訊.
func (AppService) About() AboutInfo {
	info := AboutInfo{
		Name: appinfo.Name, Version: version.Full(), BuildDate: version.BuildDate,
		GoVersion: runtime.Version(), Platform: runtime.GOOS + "/" + runtime.GOARCH,
	}
	if app := application.Get(); app != nil {
		env := app.Env.Info()
		if env.OSInfo != nil {
			info.OSName, info.OSVersion = env.OSInfo.Name, env.OSInfo.Version
			// Wails 於 macOS 回報的名稱為 "MacOS", 改為 Apple 的正式寫法.
			if runtime.GOOS == "darwin" {
				info.OSName = "macOS"
			}
		}
		if v, ok := env.PlatformInfo["WebView2"].(string); ok {
			info.WebView2Version = v
		}
	}
	// Wails 於 Windows 取用的登錄值已過時, 會把 Windows 11 報為 Windows 10 2009, 因此自行取得.
	if runtime.GOOS == "windows" {
		name, displayVersion, build := windowsOSInfo()
		if name != "" {
			info.OSName = name
		}
		info.OSVersion, info.OSBuild = displayVersion, build
	}
	return info
}

// ConfirmQuit 於使用者在結束確認視窗按下 "結束" 後呼叫, 中斷所有連線並結束程式.
func (s *AppService) ConfirmQuit() {
	if sh := s.b.shell.Load(); sh != nil {
		(*sh).ConfirmQuit()
	}
}

// 以下事件由 Go 端送給前端.
const (
	// EventUISettings 於外觀或語言的設定變更後送給所有視窗, 內容為 UISettings.
	EventUISettings = "app:ui-settings"
	// EventQuitRequest 於有主機連線中或重新連線中而要求結束時送出, 內容為
	// QuitRequest; 主視窗據此顯示結束確認視窗.
	EventQuitRequest = "app:quit-request"
	// EventShowPage 要求主視窗顯示某個畫面, 內容為 ShowPage.
	EventShowPage = "app:show-page"
	// EventAboutTab 要求已開啟的關於視窗切換分頁, 內容為 AboutTab.
	EventAboutTab = "app:about-tab"
)

// UISettings 為外觀與語言的設定.
type UISettings struct {
	Appearance settings.Appearance `json:"appearance"`
	Language   settings.Language   `json:"language"`
}

// QuitRequest 為結束確認視窗的內容; Count 為將中斷連線的主機數.
type QuitRequest struct {
	Count int `json:"count"`
}

// ShowPage 的 Page 為主視窗的畫面名稱, 目前只有 "settings".
type ShowPage struct {
	Page string `json:"page"`
}

// AboutTab 的 Tab 為關於視窗的分頁, "about" 或 "licenses".
type AboutTab struct {
	Tab string `json:"tab"`
}
