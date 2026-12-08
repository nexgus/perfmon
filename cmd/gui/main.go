// Command rsm 為本機 GUI "Remote System Monitor", 以 Wails 3 開啟主視窗.
package main

import (
	"crypto/sha256"
	"encoding/hex"
	"log"
	"log/slog"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"

	"github.com/wailsapp/wails/v3/pkg/application"

	"rsm/assets/icon"
	"rsm/cmd/gui/backend"
	"rsm/cmd/gui/shell"
	"rsm/frontend"
	"rsm/internal/appinfo"
	"rsm/internal/remotebin"
	"rsm/internal/settings"
)

func main() {
	// 除錯建置於此建立日誌檔並替換 slog 的預設 logger, 須早於 backend 與 shell 的建立.
	closeDiag := diagStart()
	defer closeDiag()

	// 內嵌的遠端程式為 GUI 上傳至遠端的唯一來源, 缺少即為建置錯誤. 此處的引用
	// 同時避免連結器將未被引用的內嵌資料移除.
	if len(remotebin.Binary) == 0 {
		log.Fatal("embedded remote program is empty")
	}

	// 環境變數 RSM_DATA_DIR 有值時以其為應用程式資料目錄, 供測試使用, 避免寫入
	// 真實的資料目錄.
	dataDir := os.Getenv("RSM_DATA_DIR")
	if dataDir == "" {
		var err error
		dataDir, err = settings.DefaultDir()
		if err != nil {
			log.Fatal(err)
		}
	}
	b := backend.New(dataDir, slog.Default())
	sh := shell.New(b, slog.Default())
	// 須早於 application.New, 系統提供的介面才會採用此語言.
	applyNativeLanguage(b.Store().Snapshot().Language)

	app := application.New(application.Options{
		Name: appinfo.Name,
		Icon: appIcon(),
		Services: append([]application.Service{
			application.NewService(&appinfo.Service{}),
		}, b.Services()...),
		Assets: application.AssetOptions{
			Handler: application.AssetFileServerFS(frontend.Assets()),
		},
		// 同一資料目錄只允許一個實例. 再次啟動時新的實例直接結束, 原本的實例顯示
		// 主視窗並移至最前. 資料目錄不同的實例讀寫不同的設定, 可同時執行.
		SingleInstance: &application.SingleInstanceOptions{
			UniqueID: instanceID(dataDir),
			OnSecondInstanceLaunch: func(application.SecondInstanceData) {
				sh.ShowMain()
			},
		},
		// 任何方式要求結束時, 有主機連線中或重新連線中即先由主視窗確認.
		ShouldQuit: sh.ShouldQuit,
		// 終端機的 Ctrl+C 與 SIGTERM 不經由視窗, 無人可回應確認視窗, 改由下方的
		// 處理直接結束.
		DisableDefaultSignalHandler: true,
		// WebView2 內建介面 (輸入欄的右鍵選單等) 的語言. Wails 3.1.0 未開放 WebView2 的
		// Language 設定項, 故以啟動參數指定; 參數無效時 WebView2 依 Windows 的顯示語言.
		// 只於建立 WebView2 時讀取, 切換語言後於下次啟動生效.
		Windows: application.WindowsOptions{
			AdditionalBrowserArgs: []string{"--lang=" + webviewLanguage(b.Store().Snapshot().Language)},
		},
		Mac: application.MacOptions{
			// 最後一個視窗關閉時不由 macOS 自動結束程式; 關閉主視窗即結束程式 (含
			// 結束前的確認) 由 shell 處理.
			ApplicationShouldTerminateAfterLastWindowClosed: false,
		},
	})
	diagAttach(app)
	// 主視窗於程式啟動後依記住的大小與位置開啟, 見 shell.Attach.
	sh.Attach(app)

	// 收到 SIGINT 或 SIGTERM 時不經確認即結束; 結束過程照常中斷連線, 存檔並銷毀密碼.
	sigs := make(chan os.Signal, 1)
	signal.Notify(sigs, os.Interrupt, syscall.SIGTERM)
	go func() {
		<-sigs
		sh.ConfirmQuit()
	}()

	err := app.Run()
	// 服務的 ServiceShutdown 已於結束時中斷連線並存檔; 再呼叫一次以涵蓋 Run 異常
	// 返回的情形, 重複呼叫不做任何事.
	b.Close()
	if err != nil {
		log.Fatal(err)
	}
}

// instanceID 傳回單一實例鎖定所用的識別字串, 由 bundle ID 與資料目錄路徑的雜湊值組成.
// Wails 以此字串作為 macOS 鎖定檔的檔名與 Windows 具名 mutex 的名稱, 故路徑以雜湊值
// 代替, 避免其中的路徑分隔字元.
func instanceID(dataDir string) string {
	if abs, err := filepath.Abs(dataDir); err == nil {
		dataDir = abs
	}
	sum := sha256.Sum256([]byte(dataDir))
	return "io.github.nexgus.rsm." + hex.EncodeToString(sum[:8])
}

// appIcon 傳回交給 Wails 的應用程式圖示. macOS 直接執行未包裝於 .app 的執行檔時, Dock
// 沒有圖示可用, 以內嵌的應用程式圖示補上. 執行檔位於 .app 之內時傳回 nil, 由 .app 內的
// Assets.car 或 rsm.icns 提供圖示, 以保留 macOS 26 起的圖示樣式; Wails 一經設定圖示
// 即覆蓋 .app 的圖示. Windows 的視窗圖示取自執行檔內的圖示資源, 此圖示僅在資源缺少時
// 才被採用.
func appIcon() []byte {
	if runtime.GOOS == "darwin" {
		exe, err := os.Executable()
		if err == nil && strings.HasSuffix(filepath.Dir(exe), ".app/Contents/MacOS") {
			return nil
		}
	}
	return icon.App
}

// webviewLanguage 傳回介面語言對應的 WebView2 語言標記.
func webviewLanguage(lang settings.Language) string {
	if lang == settings.LanguageTraditionalChinese {
		return "zh-TW"
	}
	return "en-US"
}
