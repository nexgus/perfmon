//go:build windows

package backend

import (
	"fmt"

	"github.com/wailsapp/wails/v3/pkg/w32"
	"golang.org/x/sys/windows/registry"
)

// windowsOSInfo 回傳 Windows 的產品名稱, 功能更新版本 (例如 25H2) 與完整組建號 (例如 26200.9457),
// 取不到的項目為空字串. 登錄檔的 ProductName 於 Windows 11 仍為 Windows 10, ReleaseId 自 20H2 起
// 固定為 2009, 因此名稱改取系統的品牌字串, 版本取 DisplayVersion, 組建號由 CurrentBuildNumber 與 UBR 組成.
func windowsOSInfo() (name, displayVersion, build string) {
	name = w32.GetBranding()
	key, err := registry.OpenKey(registry.LOCAL_MACHINE, `SOFTWARE\Microsoft\Windows NT\CurrentVersion`, registry.QUERY_VALUE)
	if err != nil {
		return name, "", ""
	}
	defer key.Close()
	displayVersion, _, _ = key.GetStringValue("DisplayVersion")
	// Windows 10 20H2 以前沒有 DisplayVersion, 改用當時的 ReleaseId.
	if displayVersion == "" {
		displayVersion, _, _ = key.GetStringValue("ReleaseId")
	}
	if current, _, err := key.GetStringValue("CurrentBuildNumber"); err == nil && current != "" {
		build = current
		if ubr, _, err := key.GetIntegerValue("UBR"); err == nil {
			build = fmt.Sprintf("%s.%d", current, ubr)
		}
	}
	return name, displayVersion, build
}
