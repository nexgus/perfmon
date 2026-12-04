package shell

import (
	"syscall"
	"unsafe"

	"rsm/assets/icon"
)

// Wails 的 App.SetIcon 在 Windows 不做任何事, 故自行以 WM_SETICON 設定主視窗的大圖示與
// 小圖示.

var (
	user32                       = syscall.NewLazyDLL("user32.dll")
	procCreateIconFromResourceEx = user32.NewProc("CreateIconFromResourceEx")
	procDestroyIcon              = user32.NewProc("DestroyIcon")
	procGetSystemMetrics         = user32.NewProc("GetSystemMetrics")
	procSendMessageW             = user32.NewProc("SendMessageW")
)

const (
	wmSetIcon  = 0x0080
	iconSmall  = 0
	iconBig    = 1
	smCxIcon   = 11
	smCxSmIcon = 49
	// iconVersion 為 CreateIconFromResourceEx 要求的圖示格式版本 3.0.
	iconVersion = 0x00030000
)

// windowIcons 為目前設在主視窗上, 由本程式建立的大圖示與小圖示 handle, 換上新的圖示後
// 銷毀. 只由動畫的 goroutine 或持有 iconM 且動畫已停止的 restoreAppIcon 存取, 兩者不會
// 同時執行.
var windowIcons [2]uintptr

func (s *Shell) showAnimFrame(frame int) {
	s.setWindowIcon(icon.WinAnimFrames[frame])
}

// restoreAppIcon 將主視窗的圖示恢復為執行檔的應用程式圖示.
func (s *Shell) restoreAppIcon() {
	s.setWindowIcon(icon.WinApp)
}

// setWindowIcon 自 ico 依系統的大圖示與小圖示尺寸各挑一張設為主視窗的圖示, 並銷毀先前
// 由本程式建立的圖示. Wails 於建立視窗時設定的圖示不由本程式銷毀. 跨執行緒的
// SendMessage 於主視窗的執行緒處理完畢後才返回, 故返回後銷毀舊圖示是安全的.
func (s *Shell) setWindowIcon(ico []byte) {
	w := s.main.Load()
	if w == nil {
		return
	}
	hwnd := uintptr(w.NativeWindow())
	if hwnd == 0 {
		return
	}
	kinds := [2]struct{ which, metric, fallback uintptr }{
		{iconBig, smCxIcon, 32},
		{iconSmall, smCxSmIcon, 16},
	}
	for i, k := range kinds {
		size, _, _ := procGetSystemMetrics.Call(k.metric)
		if size == 0 {
			size = k.fallback
		}
		h := createIcon(ico, int(size))
		if h == 0 {
			continue
		}
		procSendMessageW.Call(hwnd, wmSetIcon, k.which, h)
		if windowIcons[i] != 0 {
			procDestroyIcon.Call(windowIcons[i])
		}
		windowIcons[i] = h
	}
}

// createIcon 自 ico 挑出最適合 size 的影像並建立 size x size 的圖示, 失敗時回傳 0.
func createIcon(ico []byte, size int) uintptr {
	img := icoImage(ico, size)
	if len(img) == 0 {
		return 0
	}
	h, _, _ := procCreateIconFromResourceEx.Call(
		uintptr(unsafe.Pointer(&img[0])), uintptr(len(img)), 1, iconVersion,
		uintptr(size), uintptr(size), 0)
	return h
}
