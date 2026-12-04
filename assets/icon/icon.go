// Package icon 內嵌應用程式圖示與監看中動畫的影格. 圖檔由同目錄的 generate.sh 自圖示
// 母版產生, 母版更動後以 bash assets/icon/generate.sh 重新產生並一併提交.
package icon

import (
	"embed"
	"fmt"
	"time"
)

// App 為應用程式圖示的 1024 x 1024 點陣圖, 保留透明的外緣.
//
//go:embed app-1024.png
var App []byte

// WinApp 為 Windows 執行檔使用的應用程式圖示 (rsm.ico), 含 16 至 256 像素七種尺寸, 用於
// 監看中動畫停止後恢復視窗圖示.
//
//go:embed rsm.ico
var WinApp []byte

// 監看中動畫的影格數與每格的顯示時間, 影格數須與 generate.sh 的 ANIM_FRAMES 一致.
const (
	AnimFrameCount    = 20
	AnimFrameInterval = 70 * time.Millisecond
)

//go:embed anim-mac-*.png anim-win-*.ico
var animFS embed.FS

// MacAnimFrames 為監看中動畫的 macOS Dock 圖示影格, 每格為 512 x 512 的 PNG, 構圖與 App
// 相同; 索引為影格編號.
var MacAnimFrames = loadFrames("anim-mac-%02d.png")

// WinAnimFrames 為監看中動畫的 Windows 視窗圖示影格, 每格為含 16, 20, 24, 32, 40, 48, 64
// 像素七種尺寸的 .ico; 索引為影格編號.
var WinAnimFrames = loadFrames("anim-win-%02d.ico")

// loadFrames 依檔名格式讀出全部影格. 影格缺少屬於建置錯誤, 直接 panic.
func loadFrames(format string) [AnimFrameCount][]byte {
	var frames [AnimFrameCount][]byte
	for i := range frames {
		b, err := animFS.ReadFile(fmt.Sprintf(format, i))
		if err != nil {
			panic(err)
		}
		frames[i] = b
	}
	return frames
}
