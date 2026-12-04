package shell

import (
	"syscall"

	"github.com/wailsapp/wails/v3/pkg/w32"
)

var procGetDpiForSystem = syscall.NewLazyDLL("user32.dll").NewProc("GetDpiForSystem")

// menuIconSize 回傳選單項目圖示的邊長 (像素). Windows 以 SM_CXMENUCHECK 為選單項目左側
// 圖片的尺寸, 該值隨 DPI 變化: 系統提供 GetSystemMetricsForDpi 時, 以主視窗的 DPI 查詢,
// 主視窗尚未建立時取系統 DPI; 否則使用 GetSystemMetrics. 建立選單時決定, 其後 DPI 改變
// (例如視窗移至另一台螢幕) 不重新計算, 於下次重建選單 (語言變更) 時更新.
func (s *Shell) menuIconSize() int {
	size := 0
	if w32.HasGetSystemMetricsForDpiFunc() {
		dpi := systemDpi()
		if w := s.main.Load(); w != nil {
			if hwnd := uintptr(w.NativeWindow()); hwnd != 0 {
				if d := int(w32.GetDpiForWindow(w32.HWND(hwnd))); d > 0 {
					dpi = d
				}
			}
		}
		size = w32.GetSystemMetricsForDpi(w32.SM_CXMENUCHECK, w32.UINT(dpi))
	}
	if size <= 0 {
		size = w32.GetSystemMetrics(w32.SM_CXMENUCHECK)
	}
	if size < 8 {
		return 0
	}
	return size
}

// systemDpi 回傳系統 DPI, 無法取得時為 96.
func systemDpi() int {
	if procGetDpiForSystem.Find() != nil {
		return 96
	}
	if r, _, _ := procGetDpiForSystem.Call(); r > 0 {
		return int(r)
	}
	return 96
}

// menuIsDark 回傳 Wails 是否會把主視窗的選單繪為深色底, 條件與 Wails 3.1.0 的
// updateTheme 一致. 本專案不設定 Windows 的 Theme 選項, 預設為 SystemDefault, 故視窗
// 的深淺色取自系統的應用程式主題 (IsCurrentlyDarkMode). 高對比模式與不支援主題的系統
// (低於 Windows 10 1809) 不套用深色選單; 另外 Windows 繪製選單文字所依據的行程層級
// 設定 (ShouldAppsUseDarkMode) 為淺色時, Wails 同樣不繪深色底.
func (s *Shell) menuIsDark() bool {
	if w32.IsCurrentlyHighContrastMode() || !w32.SupportsThemes() {
		return false
	}
	return w32.IsCurrentlyDarkMode() && (w32.ShouldAppsUseDarkMode == nil || w32.ShouldAppsUseDarkMode())
}
