# macOS 版 GUI 的最低系統版本, 由 build.sh 與 scripts/setup-go-env.sh 以 source 讀入.
# build.sh 以 CGO_CFLAGS, CGO_LDFLAGS 與 -extldflags 指定 -mmacosx-version-min,
# setup-go-env.sh 把同一值寫入本機 Go 的使用者設定, 供直接執行的 go 指令使用.
#
# 需求為所有 Apple silicon 的 Mac 皆能執行. Go 1.27 需要 macOS 13 Ventura 以上, 而
# 所有 Apple silicon 機型皆可升級至 macOS 13, 故取 13.0. 此值須等於 Go 連結器的
# 預設值, 見 $(go env GOROOT)/src/cmd/link/internal/ld/macho.go; 升級 Go 後若出現
# "built for newer macOS version than being linked" 警告, 須同步調整.
MACOS_MIN=13.0
