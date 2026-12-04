//go:build !windows

package backend

// windowsOSInfo 只於 Windows 有作用, 其他平台一律回傳空字串.
func windowsOSInfo() (name, displayVersion, build string) {
	return "", "", ""
}
