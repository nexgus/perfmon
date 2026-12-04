//go:build !darwin && !windows

package shell

// 其他平台沒有監看中動畫.

func (s *Shell) showAnimFrame(int) {}

func (s *Shell) restoreAppIcon() {}
