//go:build !windows

package backend

import "rsm/internal/settings"

// prepareSystemDialog 於 Windows 以外的平台不做任何事. macOS 的系統視窗語言於程式啟動時決定.
func prepareSystemDialog(settings.Language) {}
