package shell

import (
	"context"
	"time"

	"rsm/assets/icon"
)

// 有主機監看中時播放監看中動畫, macOS 的 Dock 圖示與 Windows 主視窗的圖示 (工作列) 依序
// 顯示 icon 套件的影格, 每格 icon.AnimFrameInterval, 不斷循環; 沒有主機監看中時恢復為
// 靜止的應用程式圖示. 各平台的顯示方式見 showAnimFrame 與 restoreAppIcon.

// updateAppIcon 依是否有主機監看中 (連線並取樣中) 啟動或停止監看中動畫, 停止後恢復靜止
// 的應用程式圖示. 停止動畫時等待 goroutine 返回, 該 goroutine 不取用 iconM, 主執行緒上的
// 程式亦不取用 iconM, 故持有 iconM 等待不會死結.
func (s *Shell) updateAppIcon(monitoring bool) {
	s.iconM.Lock()
	defer s.iconM.Unlock()
	if monitoring == s.monitoring {
		return
	}
	s.monitoring = monitoring
	if monitoring {
		s.anim = s.startAnim()
		return
	}
	if s.anim != nil {
		s.anim.stop()
		s.anim = nil
	}
	s.restoreAppIcon()
}

// animator 為監看中動畫的計時器 goroutine, 以 startAnim 建立, 以 stop 停止.
type animator struct {
	cancel context.CancelFunc
	done   chan struct{}
}

// stop 通知 goroutine 結束並等待其返回, 返回後不會再有任何影格被設定.
func (a *animator) stop() {
	a.cancel()
	<-a.done
}

// startAnim 自影格 0 起播放監看中動畫, 於應用程式的 context 結束時自動停止. 呼叫端須持有
// iconM, goroutine 本身不取用 iconM.
func (s *Shell) startAnim() *animator {
	ctx, cancel := context.WithCancel(s.app.Context())
	a := &animator{cancel: cancel, done: make(chan struct{})}
	go func() {
		defer close(a.done)
		s.showAnimFrame(0)
		ticker := time.NewTicker(icon.AnimFrameInterval)
		defer ticker.Stop()
		for i := 1; ; i++ {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
			}
			s.showAnimFrame(i % icon.AnimFrameCount)
		}
	}()
	return a
}
