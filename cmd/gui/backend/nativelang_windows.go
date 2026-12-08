package backend

import (
	"unsafe"

	"github.com/wailsapp/wails/v3/pkg/application"
	"golang.org/x/sys/windows"

	"rsm/internal/settings"
)

var procSetThreadPreferredUILanguages = windows.NewLazySystemDLL("kernel32.dll").NewProc("SetThreadPreferredUILanguages")

// prepareSystemDialog 於開啟系統的存檔或選擇檔案視窗之前呼叫, 把主執行緒的偏好介面語言設為
// lang, 使視窗的文字與介面語言一致. Wails 於主執行緒開啟這些視窗, 偏好介面語言只作用於設定它
// 的執行緒, 故於主執行緒設定. 系統未安裝該語言或視窗不採用此設定時, 視窗依 Windows 的顯示語言.
func prepareSystemDialog(lang settings.Language) {
	tag := "en-US"
	if lang == settings.LanguageTraditionalChinese {
		tag = "zh-TW"
	}
	// 語言清單為以兩個 NUL 結尾的多重字串.
	buf, err := windows.UTF16FromString(tag)
	if err != nil {
		return
	}
	buf = append(buf, 0)
	application.InvokeSync(func() {
		var n uint32
		procSetThreadPreferredUILanguages.Call(windows.MUI_LANGUAGE_NAME,
			uintptr(unsafe.Pointer(&buf[0])), uintptr(unsafe.Pointer(&n)))
	})
}
