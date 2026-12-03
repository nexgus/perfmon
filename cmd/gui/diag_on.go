//go:build diag

package main

import (
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"

	"rsm/internal/version"
)

// diagFile 為除錯日誌檔, 未能建立時為 nil; diagMu 保護其寫入與關閉.
var (
	diagMu   sync.Mutex
	diagFile *os.File
)

// diagDir 傳回本次執行的日誌目錄, 以啟動時間命名.
func diagDir(now time.Time) string {
	stamp := now.Format("20060102-150405")
	switch runtime.GOOS {
	case "darwin":
		if home, err := os.UserHomeDir(); err == nil {
			return filepath.Join(home, "Library", "Logs", "Remote System Monitor-diag", stamp)
		}
	case "windows":
		if base := os.Getenv("LocalAppData"); base != "" {
			return filepath.Join(base, "Remote System Monitor", "diag", stamp)
		}
	}
	return filepath.Join(os.TempDir(), "Remote System Monitor-diag", stamp)
}

// diagTee 把輸出同時寫入 stderr 與日誌檔. 檔案先寫, stderr 的錯誤 (例如 Windows
// GUI 程式沒有可用的標準錯誤) 不影響檔案.
type diagTee struct{}

func (diagTee) Write(p []byte) (int, error) {
	diagMu.Lock()
	if diagFile != nil {
		_, _ = diagFile.Write(p)
	}
	diagMu.Unlock()
	_, _ = os.Stderr.Write(p)
	return len(p), nil
}

// diagStart 建立日誌目錄並開啟日誌檔, 把 slog 的預設 logger 改為同時寫入 stderr 與
// 日誌檔, 並寫入啟動紀錄. 傳回的函數於程式結束時關閉日誌檔.
func diagStart() func() {
	now := time.Now()
	dir := diagDir(now)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		fmt.Fprintln(os.Stderr, "warning: cannot create diag directory:", err)
		return func() {}
	}
	path := filepath.Join(dir, "diag.log")
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		fmt.Fprintln(os.Stderr, "warning: cannot open diag log:", err)
		return func() {}
	}
	diagMu.Lock()
	diagFile = f
	diagMu.Unlock()
	slog.SetDefault(slog.New(slog.NewTextHandler(io.Writer(diagTee{}), nil)))
	diagWrite(fmt.Sprintf("%s [start] version=%s pid=%d os=%s arch=%s log=%s",
		now.Format("2006-01-02 15:04:05.000"), version.Full(), os.Getpid(),
		runtime.GOOS, runtime.GOARCH, path))
	return func() {
		diagMu.Lock()
		defer diagMu.Unlock()
		if diagFile != nil {
			_ = diagFile.Sync()
			_ = diagFile.Close()
			diagFile = nil
		}
	}
}

// diagWrite 將一行寫入日誌檔並立即 Sync.
func diagWrite(lines ...string) {
	diagMu.Lock()
	defer diagMu.Unlock()
	if diagFile == nil {
		return
	}
	var sb strings.Builder
	for _, l := range lines {
		sb.WriteString(l)
		sb.WriteByte('\n')
	}
	_, _ = diagFile.WriteString(sb.String())
	_ = diagFile.Sync()
}

// diagAttach 監聽前端送來的 diag:log 事件, 每個元素寫成日誌檔的一行.
func diagAttach(app *application.App) {
	app.Event.On("diag:log", func(ev *application.CustomEvent) {
		var lines []string
		switch d := ev.Data.(type) {
		case []any:
			for _, v := range d {
				if s, ok := v.(string); ok {
					lines = append(lines, "[web] "+s)
				}
			}
		case string:
			lines = append(lines, "[web] "+d)
		}
		if len(lines) > 0 {
			diagWrite(lines...)
		}
	})
}
