// Package settings 負責本機 GUI 設定的儲存與讀取, 含主機清單與各項使用者偏好.
//
// 設定存為應用程式資料目錄下的單一 JSON 檔案. 設定檔不含任何密碼, 金鑰密碼
// 或其他憑證, 資料結構亦不提供此類欄位. 本套件可供多個 goroutine 同時使用.
package settings

import (
	"errors"
	"fmt"
	"math"
	"sort"
	"strconv"
	"strings"
)

// FileName 為設定檔的檔名.
const FileName = "settings.json"

// CurrentVersion 為本套件寫出的設定檔格式版本.
const CurrentVersion = 1

// 顯示範圍長度的限制, 單位為毫秒. 監看畫面的長度為 MinSpanMS 至 MaxMonitorSpanMS;
// 歷史畫面的長度不短於 MinSpanMS, 上限依開啟的記錄檔而定, 由畫面自行限制. 顯示範圍
// 長度不存於設定檔.
const (
	MinSpanMS        int64 = 60 * 1000
	MaxMonitorSpanMS int64 = 24 * 60 * 60 * 1000
)

// 主視窗大小的預設值與接受的範圍, 單位為像素.
const (
	DefaultWindowWidth  = 1280
	DefaultWindowHeight = 800
	minWindowSize       = 200
	maxWindowSize       = 20000
	maxWindowCoord      = 100000
)

// Appearance 為外觀設定.
type Appearance string

// 外觀的可用值.
const (
	AppearanceSystem Appearance = "system"
	AppearanceLight  Appearance = "light"
	AppearanceDark   Appearance = "dark"
)

// Language 為介面語言.
type Language string

// 介面語言的可用值.
const (
	LanguageEnglish            Language = "en"
	LanguageTraditionalChinese Language = "zh-TW"
)

// SizeUnits 為容量的顯示單位制.
type SizeUnits string

// 容量單位制的可用值. 二進位以 1024 進位, 單位為 KiB, MiB, GiB; 十進位以 1000
// 進位, 單位為 kB, MB, GB.
const (
	SizeUnitsBinary  SizeUnits = "binary"
	SizeUnitsDecimal SizeUnits = "decimal"
)

// Curve 為曲線圖可選的曲線.
type Curve string

// 曲線的可用值.
const (
	CurveUtil       Curve = "util"
	CurveSMUtil     Curve = "sm_util"
	CurveSMOcc      Curve = "sm_occupancy"
	CurveTensorUtil Curve = "tensor_util"
	CurveMem        Curve = "mem"
	CurveTemp       Curve = "temp"
	CurveFan        Curve = "fan"
	CurvePower      Curve = "power"
)

// 各項可選值的完整清單. 呼叫端不得修改回傳的切片, 故以函數提供副本.

// AllCurves 回傳所有可選的曲線.
func AllCurves() []Curve {
	return []Curve{CurveUtil, CurveSMUtil, CurveSMOcc, CurveTensorUtil, CurveMem,
		CurveTemp, CurveFan, CurvePower}
}

// DefaultCurves 回傳預設的曲線, 為使用率, 張量使用率與記憶體佔比.
func DefaultCurves() []Curve {
	return []Curve{CurveUtil, CurveTensorUtil, CurveMem}
}

// SystemCurve 為系統小卡曲線圖可選的曲線.
type SystemCurve string

// 系統小卡曲線的可用值.
const (
	SystemCurvePressureCPU    SystemCurve = "pressure_cpu"
	SystemCurvePressureIO     SystemCurve = "pressure_io"
	SystemCurvePressureMemory SystemCurve = "pressure_memory"
	SystemCurveLoad           SystemCurve = "load"
	SystemCurveTasks          SystemCurve = "tasks"
)

// AllSystemCurves 回傳系統小卡所有可選的曲線.
func AllSystemCurves() []SystemCurve {
	return []SystemCurve{SystemCurvePressureCPU, SystemCurvePressureIO, SystemCurvePressureMemory,
		SystemCurveLoad, SystemCurveTasks}
}

// DefaultSystemCurves 回傳系統小卡預設的曲線, 為三種壓力.
func DefaultSystemCurves() []SystemCurve {
	return []SystemCurve{SystemCurvePressureCPU, SystemCurvePressureIO, SystemCurvePressureMemory}
}

// CPUCurve 為 CPU 小卡曲線圖可選的曲線.
type CPUCurve string

// CPU 小卡曲線的可用值.
const (
	CPUCurveUtil CPUCurve = "util"
	CPUCurveTemp CPUCurve = "temp"
)

// AllCPUCurves 回傳 CPU 小卡所有可選的曲線.
func AllCPUCurves() []CPUCurve {
	return []CPUCurve{CPUCurveUtil, CPUCurveTemp}
}

// DefaultCPUCurves 回傳 CPU 小卡預設的曲線, 為使用率.
func DefaultCPUCurves() []CPUCurve {
	return []CPUCurve{CPUCurveUtil}
}

// MemoryCurve 為記憶體小卡曲線圖可選的曲線.
type MemoryCurve string

// 記憶體小卡曲線的可用值.
const (
	MemoryCurveRAM  MemoryCurve = "ram"
	MemoryCurveSwap MemoryCurve = "swap"
)

// AllMemoryCurves 回傳記憶體小卡所有可選的曲線.
func AllMemoryCurves() []MemoryCurve {
	return []MemoryCurve{MemoryCurveRAM, MemoryCurveSwap}
}

// DefaultMemoryCurves 回傳記憶體小卡預設的曲線, 為記憶體用量.
func DefaultMemoryCurves() []MemoryCurve {
	return []MemoryCurve{MemoryCurveRAM}
}

// ScaleKind 為有右側刻度可選換算曲線的小卡種類. 記憶體小卡沒有換算曲線.
type ScaleKind string

// 小卡種類的可用值.
const (
	ScaleKindSystem ScaleKind = "system"
	ScaleKindCPU    ScaleKind = "cpu"
	ScaleKindGPU    ScaleKind = "gpu"
)

// AllScaleKinds 回傳有換算曲線的小卡種類.
func AllScaleKinds() []ScaleKind {
	return []ScaleKind{ScaleKindSystem, ScaleKindCPU, ScaleKindGPU}
}

// ScaleCurves 為各種小卡右側刻度所屬的曲線. 空字串表示未曾指定, 序列化時省略該成員.
// System 的值為 load 或 tasks, CPU 的值為 temp, GPU 的值為 temp, fan, power 之一.
type ScaleCurves struct {
	System SystemCurve `json:"system,omitempty"`
	CPU    CPUCurve    `json:"cpu,omitempty"`
	GPU    Curve       `json:"gpu,omitempty"`
}

// ScaleCurveChoices 回傳指定種類的小卡右側刻度可選的曲線 (以字串表示), 種類不合法時回傳 nil.
func ScaleCurveChoices(kind ScaleKind) []string {
	switch kind {
	case ScaleKindSystem:
		return []string{string(SystemCurveLoad), string(SystemCurveTasks)}
	case ScaleKindCPU:
		return []string{string(CPUCurveTemp)}
	case ScaleKindGPU:
		return []string{string(CurveTemp), string(CurveFan), string(CurvePower)}
	}
	return nil
}

func validScaleCurve(kind ScaleKind, curve string) bool {
	for _, c := range ScaleCurveChoices(kind) {
		if c == curve {
			return true
		}
	}
	return false
}

// normalize 清除不合法的換算曲線.
func (c ScaleCurves) normalize() ScaleCurves {
	if !validScaleCurve(ScaleKindSystem, string(c.System)) {
		c.System = ""
	}
	if !validScaleCurve(ScaleKindCPU, string(c.CPU)) {
		c.CPU = ""
	}
	if !validScaleCurve(ScaleKindGPU, string(c.GPU)) {
		c.GPU = ""
	}
	return c
}

// uniqueValid 依原順序保留合法且不重複的值.
func uniqueValid[T comparable](list []T, all []T) []T {
	ok := make(map[T]bool, len(all))
	for _, v := range all {
		ok[v] = true
	}
	out := []T{}
	for _, v := range list {
		if ok[v] {
			delete(ok, v)
			out = append(out, v)
		}
	}
	return out
}

// ProcColumn 為程序卡片可排序的欄位.
type ProcColumn string

// 程序卡片欄位的可用值, 依序為 PID, USER, DEVICE, CPU 組的 UTIL 與 MEM, GPU 組的 UTIL 與
// MEM, 以及 COMMAND.
const (
	ProcColumnPID     ProcColumn = "pid"
	ProcColumnUser    ProcColumn = "user"
	ProcColumnDevice  ProcColumn = "device"
	ProcColumnCPUUtil ProcColumn = "cpu_util"
	ProcColumnCPUMem  ProcColumn = "cpu_mem"
	ProcColumnGPUUtil ProcColumn = "gpu_util"
	ProcColumnGPUMem  ProcColumn = "gpu_mem"
	ProcColumnCommand ProcColumn = "command"
)

// legacyProcColumns 為舊版的欄位值與其新值, 包含程序表格只有 GPU 程序時的欄位值, 以及
// DEVICE 欄尚屬 GPU 組時的欄位值.
var legacyProcColumns = map[ProcColumn]ProcColumn{
	"gpu":        ProcColumnDevice,
	"gpu_device": ProcColumnDevice,
	"util":       ProcColumnGPUUtil,
	"mem":        ProcColumnGPUMem,
}

// SortOrder 為排序方向.
type SortOrder string

// 排序方向的可用值.
const (
	SortAsc  SortOrder = "asc"
	SortDesc SortOrder = "desc"
)

// ProcSort 為程序卡片的排序方式. 預設為依 PID 遞增.
type ProcSort struct {
	Column ProcColumn `json:"column"`
	Order  SortOrder  `json:"order"`
}

// DefaultProcSort 回傳程序卡片的預設排序方式.
func DefaultProcSort() ProcSort {
	return ProcSort{Column: ProcColumnPID, Order: SortAsc}
}

// ProcFilter 為程序卡片的過濾條件, 各項為空時表示未設定. GPUs 為勾選的 GPU 編號,
// 由小到大且不重複; NoGPU 為 "No GPU" 是否勾選. GPUs 為空且 NoGPU 為假表示沒有 GPU 條件.
// User 與 Command 為部分相符的文字, 不含前後空白.
type ProcFilter struct {
	GPUs    []int  `json:"gpus"`
	NoGPU   bool   `json:"no_gpu"`
	User    string `json:"user"`
	Command string `json:"command"`
}

// empty 回傳是否沒有任何條件.
func (f ProcFilter) empty() bool {
	return len(f.GPUs) == 0 && !f.NoGPU && f.User == "" && f.Command == ""
}

// HiddenDevices 為一台主機隱藏的裝置. System 為系統是否隱藏, 設定檔缺少此成員時為 false; CPUs 為
// 實體 CPU 的編號, GPUs 為 GPU 的編號 (devices 訊息的 id), 皆由小到大且不重複; Memory 為記憶體
// 是否隱藏.
type HiddenDevices struct {
	System bool  `json:"system"`
	CPUs   []int `json:"cpus"`
	Memory bool  `json:"memory"`
	GPUs   []int `json:"gpus"`
}

// empty 回傳是否沒有隱藏任何裝置.
func (h HiddenDevices) empty() bool {
	return !h.System && len(h.CPUs) == 0 && !h.Memory && len(h.GPUs) == 0
}

// normalize 捨棄負數的編號, 去除重複並由小到大排列.
func (h HiddenDevices) normalize() HiddenDevices {
	h.CPUs = sortedIDs(h.CPUs)
	h.GPUs = sortedIDs(h.GPUs)
	return h
}

// uniqueIDs 回傳 ids 中非負的編號, 去除重複並保留首次出現的順序.
func uniqueIDs(ids []int) []int {
	seen := map[int]bool{}
	out := []int{}
	for _, id := range ids {
		if id >= 0 && !seen[id] {
			seen[id] = true
			out = append(out, id)
		}
	}
	return out
}

// normalize 去除文字的前後空白, GPU 編號去除重複並排序, 捨棄負數的編號.
func (f ProcFilter) normalize() ProcFilter {
	f.User = strings.TrimSpace(f.User)
	f.Command = strings.TrimSpace(f.Command)
	f.GPUs = sortedIDs(f.GPUs)
	return f
}

// sortedIDs 回傳 ids 中非負的編號, 去除重複並由小到大排列.
func sortedIDs(ids []int) []int {
	set := map[int]bool{}
	for _, id := range ids {
		if id >= 0 {
			set[id] = true
		}
	}
	list := make([]int, 0, len(set))
	for id := range set {
		list = append(list, id)
	}
	sort.Ints(list)
	return list
}

func validProcColumn(v ProcColumn) bool {
	switch v {
	case ProcColumnPID, ProcColumnUser, ProcColumnDevice, ProcColumnCPUUtil, ProcColumnCPUMem,
		ProcColumnGPUUtil, ProcColumnGPUMem, ProcColumnCommand:
		return true
	}
	return false
}

func validSortOrder(v SortOrder) bool {
	return v == SortAsc || v == SortDesc
}

func validAppearance(v Appearance) bool {
	return v == AppearanceSystem || v == AppearanceLight || v == AppearanceDark
}

func validLanguage(v Language) bool {
	return v == LanguageEnglish || v == LanguageTraditionalChinese
}

func validSizeUnits(v SizeUnits) bool {
	return v == SizeUnitsBinary || v == SizeUnitsDecimal
}

// 曲線線寬 (CSS 像素) 的下限, 上限, 間隔與預設值.
const (
	MinLineWidth     = 1.5
	MaxLineWidth     = 4.0
	LineWidthStep    = 0.5
	DefaultLineWidth = 1.5
)

// validLineWidth 判斷曲線線寬是否在範圍內且位於間隔上.
func validLineWidth(w float64) bool {
	if w < MinLineWidth || w > MaxLineWidth {
		return false
	}
	steps := (w - MinLineWidth) / LineWidthStep
	return steps == math.Trunc(steps)
}

// MaxCardsPerRow 為每列張數的上限, 亦為預設值.
const MaxCardsPerRow = 6

// validCardsPerRow 判斷每列張數是否合法.
func validCardsPerRow(n int) bool {
	return n >= 1 && n <= MaxCardsPerRow
}

func validCurve(v Curve) bool {
	for _, c := range AllCurves() {
		if c == v {
			return true
		}
	}
	return false
}

// Window 為主視窗的大小與位置.
type Window struct {
	Width  int `json:"width"`
	Height int `json:"height"`
	// HasPosition 為 false 時表示尚未記錄位置, X 與 Y 無意義.
	HasPosition bool `json:"has_position"`
	X           int  `json:"x"`
	Y           int  `json:"y"`
}

// HostConn 為主機表單的欄位.
type HostConn struct {
	// Addr 為必填, 可為主機名稱, IP 位址或 ~/.ssh/config 的 Host 名稱.
	Addr string `json:"addr"`
	// Port 為 0 時表示留空, 以 22 連線.
	Port int `json:"port"`
	// User 為必填. 只有舊版設定檔升級後仍無使用者名稱的主機為空字串, 這類主機
	// 連線時回傳錯誤.
	User string `json:"user"`
	// KeyFile 留空時表示只用預設名稱的金鑰檔.
	KeyFile string `json:"key_file"`
	// IdentitiesOnly 為真時, ssh-agent 的金鑰只保留與金鑰檔相同者, 意義與
	// OpenSSH 的 IdentitiesOnly 相同.
	IdentitiesOnly bool `json:"identities_only"`
}

// Host 為一台主機的設定. 舊版設定檔中各主機的 interval_ms 與 range 讀取時略過.
type Host struct {
	HostConn
	// legacy 表示讀自設定檔且 JSON 中沒有 identities_only 成員的舊版主機, 待
	// UpgradeLegacyHosts 依 ~/.ssh/config 填入空白的欄位.
	legacy bool
}

// ID 回傳主機的識別字串, 亦為顯示名稱與記錄檔的 host 成員. 連接埠為 0 或 22 時為
// "使用者名稱@位址", 其他連接埠為 "使用者名稱@位址:連接埠"; 位址含 ':' (IPv6) 而需
// 附連接埠時, 位址以方括號括住. 使用者名稱空白時省略 "使用者名稱@".
func (h HostConn) ID() string {
	addr := h.Addr
	if h.Port != 0 && h.Port != 22 {
		if strings.Contains(addr, ":") {
			addr = "[" + addr + "]"
		}
		addr += ":" + strconv.Itoa(h.Port)
	}
	if h.User == "" {
		return addr
	}
	return h.User + "@" + addr
}

// Key 回傳判定兩台主機是否相同所用的鍵. 位址不分大小寫, 使用者名稱區分大小寫,
// 連接埠列入比對, 0 與 22 視為相同.
func (h HostConn) Key() string {
	port := h.Port
	if port == 0 {
		port = 22
	}
	return h.User + "@" + strings.ToLower(h.Addr) + ":" + strconv.Itoa(port)
}

// legacyID 回傳舊版的識別字串: 使用者名稱非空時為 user@addr, 留空時只有位址,
// 皆不含連接埠. 舊版設定檔中的收合狀態等以此為鍵.
func (h HostConn) legacyID() string {
	if h.User == "" {
		return h.Addr
	}
	return h.User + "@" + h.Addr
}

// Data 為完整的設定內容, 亦為設定檔的 JSON 結構.
type Data struct {
	Version int `json:"version"`

	Window     Window     `json:"window"`
	Appearance Appearance `json:"appearance"`
	Language   Language   `json:"language"`
	// SizeUnits 為記憶體與檔案大小的顯示單位制.
	SizeUnits SizeUnits `json:"size_units"`
	// CardsPerRow 為裝置區每列的小卡張數, 1 至 MaxCardsPerRow, 預設為 MaxCardsPerRow; 設定檔沒有此成員或值不合法 (含舊版存的 0) 時亦為預設值.
	CardsPerRow int `json:"cards_per_row"`

	Curves []Curve `json:"curves"`

	// SystemCurves, CPUCurves 與 MemoryCurves 依序為系統小卡, CPU 小卡與記憶體小卡曲線圖
	// 所畫的曲線, 依勾選的先後排列. 讀入時缺少成員改用預設值, 空陣列表示不畫任何曲線.
	SystemCurves []SystemCurve `json:"system_curves"`
	CPUCurves    []CPUCurve    `json:"cpu_curves"`
	MemoryCurves []MemoryCurve `json:"memory_curves"`

	// ScaleCurves 為各種小卡右側刻度所屬的曲線, 未曾指定的種類省略該成員.
	ScaleCurves ScaleCurves `json:"scale_curves"`

	// ChartsHidden 為是否隱藏曲線圖, 即裝置區是否為精簡狀態, 所有主機與歷史畫面共用.
	ChartsHidden bool `json:"charts_hidden"`

	// ReadoutBars 為真時, 裝置小卡中有固定整體的讀數下方顯示細長條, 長度表示佔整體的比例. 這些讀數為
	// 百分比讀數, 記憶體與 SWAP 的佔比, 以及有功耗上限的 POWER; 溫度, 風扇轉速, 時脈, 平均負載等沒有
	// 固定整體的讀數不畫長條. 預設為真; 設定檔沒有此成員時亦為真.
	ReadoutBars bool `json:"readout_bars"`

	// LineWidth 為裝置曲線圖的曲線線寬 (CSS 像素), 合法值為 MinLineWidth 至 MaxLineWidth, 間隔 LineWidthStep, 預設為 DefaultLineWidth;
	// 設定檔沒有此成員或值不合法時亦為預設值.
	LineWidth float64 `json:"line_width"`

	// SidebarCollapsed 為側欄是否收合為窄條.
	SidebarCollapsed bool `json:"sidebar_collapsed"`

	// Hosts 依新增的先後排列.
	Hosts []Host `json:"hosts"`

	// HiddenDevices 以主機識別字串為鍵, 值為隱藏的裝置; 沒有隱藏任何裝置的主機不存放.
	// 舊版設定檔的 collapsed_gpus 讀入時併入此處的 GPUs.
	HiddenDevices map[string]HiddenDevices `json:"hidden_devices"`

	// LogicalCPUCurves 以主機識別字串為鍵, 值為已加入曲線圖的邏輯 CPU 全域編號, 依加入的
	// 先後排列, 不含負數與重複; 沒有加入任何邏輯 CPU 的主機不存放. 屬於同一顆實體 CPU 的
	// 編號超過邏輯 CPU 上限 (曲線色表的 9 種顏色扣除同一張圖畫出的使用率, 溫度與時脈曲線數) 時,
	// 畫面只取最先加入者.
	LogicalCPUCurves map[string][]int `json:"logical_cpu_curves"`

	// CollapsedProcs 為程序卡片已收合的主機識別字串, 不含空字串與重複.
	CollapsedProcs []string `json:"collapsed_procs"`

	// CollapsedMaxima 為歷史畫面最大值卡片已收合的主機識別字串, 不含空字串與重複.
	CollapsedMaxima []string `json:"collapsed_maxima"`

	// ProcSorts 以主機識別字串為鍵, 值為程序卡片的排序方式; 預設排序方式不存放.
	ProcSorts map[string]ProcSort `json:"proc_sorts"`

	// ProcFilters 以主機識別字串為鍵, 值為程序卡片的過濾條件; 沒有任何條件時不存放.
	ProcFilters map[string]ProcFilter `json:"proc_filters"`

	// NoKeySetupPrompt 為記為不再詢問免密碼登入的主機識別字串, 不含空字串與重複.
	NoKeySetupPrompt []string `json:"no_key_setup_prompt"`

	// RecordingsHost 為記錄檔畫面上次展開的卡片. 主機卡片為記錄檔說明區的主機識別, "無法開啟的檔案"
	// 卡片為 RecordingsHostSkipped, 全部收合或沒有記憶時為空字串. 設定檔沒有此成員或型別不符時為空字串.
	RecordingsHost string `json:"recordings_host"`

	// ExportImage 為匯出的圖片包含的內容. 設定檔缺少的成員與型別不符的成員皆為預設值 true.
	ExportImage ExportImage `json:"export_image"`
}

// RecordingsHostSkipped 為 Data.RecordingsHost 表示 "無法開啟的檔案" 卡片的保留值. 主機識別的使用者
// 名稱不為空時其前必有使用者名稱, 為空時不含 '@', 因此主機識別不會以 '@' 開頭, 不與此值相同.
const RecordingsHostSkipped = "@skipped"

// ExportImage 為匯出的圖片標題列與裝置小卡包含的內容. Host 為主機名稱, Address 為使用者名稱與位址,
// TimeRange 為顯示範圍的起訖時刻, Description 為記錄檔的描述, Readouts 為裝置小卡的讀數.
type ExportImage struct {
	Host        bool `json:"host"`
	Address     bool `json:"address"`
	TimeRange   bool `json:"time_range"`
	Description bool `json:"description"`
	Readouts    bool `json:"readouts"`
}

// DefaultExportImage 回傳匯出圖片的預設內容, 全部包含.
func DefaultExportImage() ExportImage {
	return ExportImage{Host: true, Address: true, TimeRange: true, Description: true, Readouts: true}
}

// Default 回傳預設設定.
func Default() Data {
	return Data{
		Version:          CurrentVersion,
		Window:           Window{Width: DefaultWindowWidth, Height: DefaultWindowHeight},
		Appearance:       AppearanceSystem,
		Language:         LanguageEnglish,
		SizeUnits:        SizeUnitsBinary,
		CardsPerRow:      MaxCardsPerRow,
		ReadoutBars:      true,
		LineWidth:        DefaultLineWidth,
		Curves:           DefaultCurves(),
		SystemCurves:     DefaultSystemCurves(),
		CPUCurves:        DefaultCPUCurves(),
		MemoryCurves:     DefaultMemoryCurves(),
		Hosts:            []Host{},
		HiddenDevices:    map[string]HiddenDevices{},
		LogicalCPUCurves: map[string][]int{},
		CollapsedProcs:   []string{},
		CollapsedMaxima:  []string{},
		ProcSorts:        map[string]ProcSort{},
		ProcFilters:      map[string]ProcFilter{},

		NoKeySetupPrompt: []string{},
		ExportImage:      DefaultExportImage(),
	}
}

func (d Data) clone() Data {
	c := d
	c.Curves = append([]Curve{}, d.Curves...)
	c.SystemCurves = append([]SystemCurve{}, d.SystemCurves...)
	c.CPUCurves = append([]CPUCurve{}, d.CPUCurves...)
	c.MemoryCurves = append([]MemoryCurve{}, d.MemoryCurves...)
	c.Hosts = append([]Host{}, d.Hosts...)
	c.HiddenDevices = make(map[string]HiddenDevices, len(d.HiddenDevices))
	for k, v := range d.HiddenDevices {
		v.CPUs = append([]int{}, v.CPUs...)
		v.GPUs = append([]int{}, v.GPUs...)
		c.HiddenDevices[k] = v
	}
	c.LogicalCPUCurves = make(map[string][]int, len(d.LogicalCPUCurves))
	for k, v := range d.LogicalCPUCurves {
		c.LogicalCPUCurves[k] = append([]int{}, v...)
	}
	c.CollapsedProcs = append([]string{}, d.CollapsedProcs...)
	c.CollapsedMaxima = append([]string{}, d.CollapsedMaxima...)
	c.NoKeySetupPrompt = append([]string{}, d.NoKeySetupPrompt...)
	c.ProcSorts = make(map[string]ProcSort, len(d.ProcSorts))
	for k, v := range d.ProcSorts {
		c.ProcSorts[k] = v
	}
	c.ProcFilters = make(map[string]ProcFilter, len(d.ProcFilters))
	for k, v := range d.ProcFilters {
		v.GPUs = append([]int{}, v.GPUs...)
		c.ProcFilters[k] = v
	}
	return c
}

func clampInt[T int | int64](v, lo, hi T) T {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

// sanitize 把讀入的內容修正為合法值. 數值超出範圍時取最接近的合法值,
// 列舉值不合法時改用預設值, 不合法的主機與曲線予以捨棄.
func (d *Data) sanitize() {
	def := Default()
	d.Version = CurrentVersion

	if d.Window.Width <= 0 || d.Window.Height <= 0 {
		d.Window.Width, d.Window.Height = def.Window.Width, def.Window.Height
	}
	d.Window.Width = clampInt(d.Window.Width, minWindowSize, maxWindowSize)
	d.Window.Height = clampInt(d.Window.Height, minWindowSize, maxWindowSize)
	if !d.Window.HasPosition ||
		d.Window.X < -maxWindowCoord || d.Window.X > maxWindowCoord ||
		d.Window.Y < -maxWindowCoord || d.Window.Y > maxWindowCoord {
		d.Window.HasPosition, d.Window.X, d.Window.Y = false, 0, 0
	}

	if !validAppearance(d.Appearance) {
		d.Appearance = def.Appearance
	}
	if !validLanguage(d.Language) {
		d.Language = def.Language
	}
	if !validSizeUnits(d.SizeUnits) {
		d.SizeUnits = def.SizeUnits
	}
	if !validCardsPerRow(d.CardsPerRow) {
		d.CardsPerRow = def.CardsPerRow
	}
	if !validLineWidth(d.LineWidth) {
		d.LineWidth = def.LineWidth
	}

	if d.Curves == nil {
		d.Curves = DefaultCurves()
	} else {
		seen := map[Curve]bool{}
		curves := []Curve{}
		for _, c := range d.Curves {
			if !validCurve(c) || seen[c] {
				continue
			}
			seen[c] = true
			curves = append(curves, c)
		}
		d.Curves = curves
	}

	if d.SystemCurves == nil {
		d.SystemCurves = DefaultSystemCurves()
	} else {
		d.SystemCurves = uniqueValid(d.SystemCurves, AllSystemCurves())
	}
	if d.CPUCurves == nil {
		d.CPUCurves = DefaultCPUCurves()
	} else {
		d.CPUCurves = uniqueValid(d.CPUCurves, AllCPUCurves())
	}
	if d.MemoryCurves == nil {
		d.MemoryCurves = DefaultMemoryCurves()
	} else {
		d.MemoryCurves = uniqueValid(d.MemoryCurves, AllMemoryCurves())
	}
	d.ScaleCurves = d.ScaleCurves.normalize()

	hosts := []Host{}
	seenHost := map[string]bool{}
	for _, h := range d.Hosts {
		h.Addr = strings.TrimSpace(h.Addr)
		h.User = strings.TrimSpace(h.User)
		h.KeyFile = strings.TrimSpace(h.KeyFile)
		if h.Port < 0 || h.Port > 65535 {
			h.Port = 0
		}
		if validateIdentity(h.HostConn) != nil || seenHost[h.Key()] {
			continue
		}
		seenHost[h.Key()] = true
		hosts = append(hosts, h)
	}
	d.Hosts = hosts

	hidden := map[string]HiddenDevices{}
	for k, v := range d.HiddenDevices {
		if v = v.normalize(); k != "" && !v.empty() {
			hidden[k] = v
		}
	}
	d.HiddenDevices = hidden

	curves := map[string][]int{}
	for k, ids := range d.LogicalCPUCurves {
		if list := uniqueIDs(ids); k != "" && len(list) > 0 {
			curves[k] = list
		}
	}
	d.LogicalCPUCurves = curves

	procs := []string{}
	seenProc := map[string]bool{}
	for _, id := range d.CollapsedProcs {
		if id != "" && !seenProc[id] {
			seenProc[id] = true
			procs = append(procs, id)
		}
	}
	d.CollapsedProcs = procs

	maxima := []string{}
	seenMax := map[string]bool{}
	for _, id := range d.CollapsedMaxima {
		if id != "" && !seenMax[id] {
			seenMax[id] = true
			maxima = append(maxima, id)
		}
	}
	d.CollapsedMaxima = maxima

	noPrompt := []string{}
	seenNoPrompt := map[string]bool{}
	for _, id := range d.NoKeySetupPrompt {
		if id != "" && !seenNoPrompt[id] {
			seenNoPrompt[id] = true
			noPrompt = append(noPrompt, id)
		}
	}
	d.NoKeySetupPrompt = noPrompt

	// 舊版的欄位值改為新值; 欄位或方向不合法時分別改用預設值, 結果為預設排序方式者不存放.
	sorts := map[string]ProcSort{}
	for k, v := range d.ProcSorts {
		if c, ok := legacyProcColumns[v.Column]; ok {
			v.Column = c
		}
		if !validProcColumn(v.Column) {
			v.Column = ProcColumnPID
		}
		if !validSortOrder(v.Order) {
			v.Order = SortAsc
		}
		if k != "" && v != DefaultProcSort() {
			sorts[k] = v
		}
	}
	d.ProcSorts = sorts

	filters := map[string]ProcFilter{}
	for k, v := range d.ProcFilters {
		v = v.normalize()
		if k != "" && !v.empty() {
			filters[k] = v
		}
	}
	d.ProcFilters = filters
}

// 設定操作可能回傳的錯誤.
var (
	// ErrDuplicateHost 表示已有相同識別的主機.
	ErrDuplicateHost = errors.New("host already exists")
	// ErrHostNotFound 表示找不到指定的主機.
	ErrHostNotFound = errors.New("host not found")
	// ErrInvalidValue 表示傳入的值不合法.
	ErrInvalidValue = errors.New("invalid value")
)

func invalid(format string, args ...any) error {
	return fmt.Errorf("%w: %s", ErrInvalidValue, fmt.Sprintf(format, args...))
}

// validateIdentity 檢查位址與使用者名稱. 兩者皆不得含空白字元或 '@',
// 否則 user@addr 的識別字串會有歧義.
func validateIdentity(c HostConn) error {
	if c.Addr == "" {
		return invalid("address is required")
	}
	if strings.ContainsAny(c.Addr, "@ \t\r\n") {
		return invalid("address must not contain '@' or whitespace")
	}
	if strings.ContainsAny(c.User, "@ \t\r\n") {
		return invalid("user name must not contain '@' or whitespace")
	}
	return nil
}

// normalizeConn 去除前後空白並檢查表單欄位.
func normalizeConn(c HostConn) (HostConn, error) {
	c.Addr = strings.TrimSpace(c.Addr)
	c.User = strings.TrimSpace(c.User)
	c.KeyFile = strings.TrimSpace(c.KeyFile)
	if err := validateIdentity(c); err != nil {
		return c, err
	}
	if c.Port < 0 || c.Port > 65535 {
		return c, invalid("port %d out of range 0-65535", c.Port)
	}
	return c, nil
}
