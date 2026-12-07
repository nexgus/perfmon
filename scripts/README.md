# scripts

本目錄收錄建置用的輔助工具與維護用的腳本.

## licgen/

產生第三方授權清單, 輸出為前端的 JSON 資料檔, 於關於視窗的 "第三方授權" 分頁顯示. 清單涵蓋 Go 本身, Go 的相依套件 (含套件內子目錄自帶授權檔的程式碼), 前端的 npm 相依套件, 以及 `licenses/other-materials.json` 所列的其他素材, 產生過程不需網路.

本工具為獨立的 Go module, 由 `build.sh` 於每次建置時呼叫, 不需手動執行.

## syso/

由 `.ico` 產生 Windows 執行檔的資源檔 (.syso), 只寫入圖示資源, 不寫入 application manifest. 建置 Windows 版 GUI 時, Go 把該資源檔連結進執行檔, 作為視窗與檔案總管所顯示的圖示.

本工具為獨立的 Go module, 由 `build.sh` 於建置 Windows 版時呼叫, 不需手動執行.

## macos-min.sh

定義 macOS 版 GUI 的最低系統版本, 由 `build.sh` 與 `setup-go-env.sh` 讀入, 不需手動執行. 需求為所有 Apple silicon 的 Mac 皆能執行; Go 1.27 需要 macOS 13 Ventura 以上, 而所有 Apple silicon 機型皆可升級至 macOS 13, 故取 13.0. 升級 Go 後若最低版本改變, 只需修改本檔.

## setup-go-env.sh

把 `macos-min.sh` 的最低系統版本寫入本機 Go 的使用者設定 (`go env -w` 的 `CGO_CFLAGS` 與 `GOFLAGS`), 使直接執行的 `go test`, `go build` 與 `go run` 皆以該版本編譯與連結. 只在 macOS 上需要, 建立開發環境時執行一次; 升級 Go 而改變最低版本後須重新執行. 可重複執行, 既有的其他參數保留不動.

未設定時, Go 內建的 C 程式碼與部分 Wails 程式碼依本機系統版本編譯, 而 Wails 的連結參數把連結時的最低版本寫死為 10.13 (arm64 下即 11.0), 執行 `go test` 時連結器因而輸出 "built for newer macOS version than being linked" 警告. 連結端的參數須附加在 Wails 的參數之後才能生效, 寫在專案程式碼內無法保證順序, 故以 `GOFLAGS` 的 `-ldflags=-extldflags` 指定. 命令列另行傳入 `-ldflags` 時 (例如 `build.sh`) 以命令列為準.

```bash
bash scripts/setup-go-env.sh
```

## gopls-check.sh

以 gopls 檢查全部受版本控管的 Go 檔案, 範圍為 info 等級以上的診斷, 與 VS Code 問題清單所列者相同. 有任何診斷時列出並以失敗結束. 由 `build.sh` 於建置 GUI 之前呼叫, 有診斷即中止建置; 修改 Go 程式後也可單獨執行.

gopls check 即使回報診斷, 結束碼仍為 0, 故本腳本以 gopls 的輸出是否為空判定結果. Go 程式以 go:embed 內嵌的前端產出與遠端程式由 `build.sh` 產生, 不受版本控管, 因此須至少建置過一次才能單獨執行.

```bash
bash scripts/gopls-check.sh
```

## product_commit.sh

印出最後一次改動產品路徑的 commit, 由 `build.sh` 與 `release.sh` 呼叫, 不需手動執行. 產品路徑為內容會進入產出的路徑, 清單寫在本腳本內; 新增此類路徑時須同步更新該清單. 只改動文件等非產品路徑的 commit 不改變建置產出檔名中的 commit hash, 因此不需重新建置即可發布.

不傳入選項時印出 commit hash 的前 7 個字元, 產品路徑有未提交的修改 (含未追蹤的檔案) 時加上 `-dirty`; 傳入 `--full` 時印出完整的 commit hash.

## reset-settings.sh, reset-settings.bat

清除 Remote System Monitor 的所有設定, 使程式下次啟動時以預設值啟動, 等同首次安裝. 記錄檔保留不動.

刪除的對象為資料目錄下的 `settings.json`, 以及程式留下的 `settings.json.*` 備份與暫存檔. 設定包括主機清單, 視窗大小與位置, 外觀, 語言, 曲線, 以及各主機的收合, 排序與過濾狀態. 資料目錄下的 `history/` 存放記錄檔, 不受影響.

| 平台 | 腳本 | 資料目錄 |
|---|---|---|
| macOS | `reset-settings.sh` | `~/Library/Application Support/Remote System Monitor/` |
| Windows | `reset-settings.bat` | `%LOCALAPPDATA%\Remote System Monitor\` |

環境變數 `RSM_DATA_DIR` 有值時, 兩支腳本皆以其為資料目錄, 與 GUI 的判定方式相同.

執行方式如下:

```bash
bash scripts/reset-settings.sh
```

```bat
scripts\reset-settings.bat
```

Windows 上亦可直接雙擊 `reset-settings.bat`, 執行結束時視窗暫停, 待按任意鍵後關閉.

腳本先列出將刪除的檔案, 輸入 `y` 後才刪除; 傳入 `-y` 時不詢問, 直接刪除. Remote System Monitor 執行中時腳本拒絕清除, 因程式每次變更設定皆把記憶體中的完整設定寫回檔案, 刪除的設定會被寫回; 先行結束程式再執行腳本即可.

`~/.ssh/known_hosts` 與 OpenSSH 共用, 不屬於 Remote System Monitor 的設定, 腳本不修改. WebView 的快取與遠端主機上的 `~/.rsysmon/` 亦不影響設定, 腳本不處理.
