package shell

/*
#cgo CFLAGS: -x objective-c
#cgo LDFLAGS: -framework Cocoa
#import <Cocoa/Cocoa.h>

// setMenuIcons 走訪 menu 的所有項目, 標題為 titles[i] 者設為 symbols[i] 的 SF Symbol,
// 標題為 pasteTitle 者改以系統標準動作 pasteAsPlainText: 執行.
static void setMenuIcons(NSMenu *menu, NSArray<NSString *> *titles, NSArray<NSString *> *symbols, NSString *pasteTitle) {
	for (NSMenuItem *item in [menu itemArray]) {
		if (item.submenu != nil) {
			setMenuIcons(item.submenu, titles, symbols, pasteTitle);
		}
		if (item.isSeparatorItem) {
			continue;
		}
		NSUInteger i = [titles indexOfObject:item.title];
		if (i != NSNotFound) {
			item.image = [NSImage imageWithSystemSymbolName:symbols[i] accessibilityDescription:nil];
		}
		if ([item.title isEqualToString:pasteTitle]) {
			[item setTarget:nil];
			[item setAction:@selector(pasteAsPlainText:)];
		}
	}
}

// applyMenuIcons 於主執行緒處理目前的主選單. 字串於本函數內轉為 NSString, 返回後不再讀取
// 傳入的 C 字串. 以 dispatch_async 排入主佇列, 故於已排入的選單設定之後執行.
static void applyMenuIcons(const char **titles, const char **symbols, int count, const char *pasteTitle) {
	NSMutableArray<NSString *> *t = [NSMutableArray arrayWithCapacity:count];
	NSMutableArray<NSString *> *s = [NSMutableArray arrayWithCapacity:count];
	for (int i = 0; i < count; i++) {
		[t addObject:[NSString stringWithUTF8String:titles[i]]];
		[s addObject:[NSString stringWithUTF8String:symbols[i]]];
	}
	NSString *paste = [NSString stringWithUTF8String:pasteTitle];
	dispatch_async(dispatch_get_main_queue(), ^{
		setMenuIcons([NSApp mainMenu], t, s, paste);
	});
}
*/
import "C"

import "unsafe"

// menuSymbols 為 macOS 選單中自訂項目的 SF Symbols 圖示, key 為項目文字的語言資源鍵.
// macOS 只為動作是系統標準 selector 的項目自動加上圖示, 這些自訂項目不會, 故逐一指定.
// 變更圖示時只需改此表, 符號名稱可於 SF Symbols 應用程式查詢.
var menuSymbols = []struct{ key, symbol string }{
	{"menu.about", "info.circle"},
	{"menu.settingsMac", "gearshape"},
	{"menu.quitMac", "xmark.square"},
	{"menu.licenses", "doc.text"},
}

// applyMenuIcons 為目前的主選單設定自訂項目的圖示, 並把 "Paste and Match Style" 的動作改為
// 系統標準的 pasteAsPlainText:, 由 WebView 處理 (Wails 的該項目沒有動作, 點選無作用).
// 項目以當次建立選單時所用的文字比對, 故語言切換後仍正確. 須於每次 app.Menu.Set 之後
// 呼叫, 因為 Wails 於建立選單時才產生 NSMenuItem. 於 Wails 尚未建立原生選單時 (程式
// 啟動前) 呼叫沒有作用.
func (s *Shell) applyMenuIcons() {
	n := len(menuSymbols)
	titles := C.malloc(C.size_t(n) * C.size_t(unsafe.Sizeof(uintptr(0))))
	symbols := C.malloc(C.size_t(n) * C.size_t(unsafe.Sizeof(uintptr(0))))
	defer C.free(titles)
	defer C.free(symbols)
	tp := unsafe.Slice((**C.char)(titles), n)
	sp := unsafe.Slice((**C.char)(symbols), n)
	for i, m := range menuSymbols {
		tp[i] = C.CString(s.text(m.key))
		sp[i] = C.CString(m.symbol)
		defer C.free(unsafe.Pointer(tp[i]))
		defer C.free(unsafe.Pointer(sp[i]))
	}
	paste := C.CString(s.text("menu.pasteAndMatchStyle"))
	defer C.free(unsafe.Pointer(paste))
	C.applyMenuIcons((**C.char)(titles), (**C.char)(symbols), C.int(n), paste)
}
