//go:build !windows

package shell

// menuIconSize 於非 Windows 平台回傳 0, 表示選單項目不設圖片.
func (s *Shell) menuIconSize() int { return 0 }

// menuIsDark 於非 Windows 平台回傳 false.
func (s *Shell) menuIsDark() bool { return false }
