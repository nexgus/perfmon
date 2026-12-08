package main

/*
#cgo CFLAGS: -x objective-c
#cgo LDFLAGS: -framework Foundation
#import <Foundation/Foundation.h>
#include <stdlib.h>

// setAppleLanguages 把本程式的語言偏好設為 lang 一種語言.
static void setAppleLanguages(const char *lang) {
	NSString *s = [NSString stringWithUTF8String:lang];
	[[NSUserDefaults standardUserDefaults] setObject:@[s] forKey:@"AppleLanguages"];
}
*/
import "C"

import (
	"unsafe"

	"rsm/internal/settings"
)

// applyNativeLanguage 把介面語言寫入本程式的 macOS 語言偏好 (AppleLanguages), 使系統提供的
// 介面 (存檔視窗, 選擇檔案視窗, Edit 選單中系統加入的項目, WebView 的右鍵選單等) 與介面語言
// 一致. 系統於程式首次查詢語系時讀取此偏好並保留至程式結束, 故須於建立 Wails 應用程式之前
// 呼叫; 程式執行中切換語言時, 系統提供的介面於下次啟動才改變. 語言須列於 Info.plist 的
// CFBundleLocalizations 才會被系統採用.
func applyNativeLanguage(lang settings.Language) {
	tag := "en"
	if lang == settings.LanguageTraditionalChinese {
		tag = "zh-Hant"
	}
	cs := C.CString(tag)
	defer C.free(unsafe.Pointer(cs))
	C.setAppleLanguages(cs)
}
