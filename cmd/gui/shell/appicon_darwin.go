package shell

/*
#cgo CFLAGS: -x objective-c
#cgo LDFLAGS: -framework Cocoa
#import <Cocoa/Cocoa.h>

// dockImages 保存監看中動畫的影格與恢復用的靜止圖示, 索引 0 至 frames - 1 為影格, 最後
// 一格為靜止圖示. 靜止圖示為 nil 時表示還原為 .app 的圖示. 各格建立後一直持有, 不釋放.
#define DOCK_SLOTS 64
static NSImage *dockImages[DOCK_SLOTS];

// loadDockImage 以 data 建立 slot 格的圖片並持有之. NSData 於本函數內複製傳入的位元組,
// 返回後不再讀取 data. 本函數可能於非主執行緒呼叫, 故以 autorelease pool 包住.
static void loadDockImage(int slot, const void *data, int length) {
	if (slot < 0 || slot >= DOCK_SLOTS) {
		return;
	}
	@autoreleasepool {
		NSData *bytes = [NSData dataWithBytes:data length:length];
		NSImage *image = [[NSImage alloc] initWithData:bytes];
		[dockImages[slot] release];
		dockImages[slot] = image;
	}
}

// showDockImage 於主執行緒將 Dock 圖示設為 slot 格的圖片. 以 dispatch_async 排入主佇列,
// 故依呼叫順序生效. block 只讀取已建立的圖片, 不讀取 Go 的記憶體.
static void showDockImage(int slot) {
	if (slot < 0 || slot >= DOCK_SLOTS) {
		return;
	}
	dispatch_async(dispatch_get_main_queue(), ^{
		[NSApp setApplicationIconImage:dockImages[slot]];
	});
}
*/
import "C"

import (
	"sync"
	"unsafe"

	"rsm/assets/icon"
)

// stillSlot 為恢復用的靜止圖示所在的格.
const stillSlot = icon.AnimFrameCount

// 影格數加上靜止圖示超過 C 端的格數時, 陣列長度為負而無法編譯.
var _ [C.DOCK_SLOTS - stillSlot - 1]struct{}

var dockImagesOnce sync.Once

// loadDockImages 於第一次使用時建立全部影格與靜止圖示的 NSImage, 此後重複使用, 不再建立.
// 不經由 Wails 的 App.SetIcon, 因其每次呼叫皆建立新的 NSImage 且未釋放, 並於非同步的
// block 中才讀取傳入的資料. 靜止圖示的規則與 main 交給 Wails 的圖示相同, 未包裝於 .app 的
// 執行檔為內嵌的應用程式圖示; 位於 .app 之內時 Wails 未設定圖示, 該格維持 nil, 設定後即
// 還原為 .app 的圖示 (Assets.car 或 rsm.icns).
func (s *Shell) loadDockImages() {
	dockImagesOnce.Do(func() {
		for i, b := range icon.MacAnimFrames {
			loadDockImage(i, b)
		}
		if ic := s.app.Config().Icon; len(ic) > 0 {
			loadDockImage(stillSlot, ic)
		}
	})
}

func loadDockImage(slot int, b []byte) {
	if len(b) == 0 {
		return
	}
	C.loadDockImage(C.int(slot), unsafe.Pointer(&b[0]), C.int(len(b)))
}

// showAnimFrame 將 Dock 圖示設為監看中動畫的影格.
func (s *Shell) showAnimFrame(frame int) {
	s.loadDockImages()
	C.showDockImage(C.int(frame))
}

// restoreAppIcon 將 Dock 圖示恢復為啟動時的圖示, 排在先前已排入的影格之後生效.
func (s *Shell) restoreAppIcon() {
	s.loadDockImages()
	C.showDockImage(C.int(stillSlot))
}
