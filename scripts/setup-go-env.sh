#!/bin/bash
# 把 macOS 的最低系統版本 (scripts/macos-min.sh) 寫入本機 Go 的使用者設定 (go env -w),
# 使直接執行的 go test, go build 與 go run 皆以該版本編譯與連結. 只在 macOS 上需要,
# 可用 bash 或 zsh 執行, 不可 source. 升級 Go 而改變最低版本後須重新執行.
#
# 用法: bash scripts/setup-go-env.sh
#
# 未設定時, Go 內建的 C 程式碼與部分 Wails 程式碼依本機系統版本編譯, 而 Wails 的連結
# 參數把連結時的最低版本寫死為 10.13 (arm64 下即 11.0), 連結器因而輸出 "built for
# newer macOS version than being linked" 警告. 編譯端以 CGO_CFLAGS 指定; 連結端須
# 附加在 Wails 的參數之後才能生效, 故以 GOFLAGS 的 -ldflags=-extldflags 指定. 兩者
# 只影響本機的 Go 建置; 命令列另行傳入 -ldflags 時 (例如 build.sh) 以命令列為準.

SETUP_SOURCED=0
if [ -n "${ZSH_VERSION:-}" ]; then
    eval 'SETUP_SCRIPT=${(%):-%x}'
    case "${ZSH_EVAL_CONTEXT:-}" in
        *file*) SETUP_SOURCED=1 ;;
    esac
elif [ -n "${BASH_VERSION:-}" ]; then
    SETUP_SCRIPT=${BASH_SOURCE[0]}
    if [ "${BASH_SOURCE[0]}" != "$0" ]; then
        SETUP_SOURCED=1
    fi
else
    echo "Error: setup-go-env.sh must be run with bash or zsh." >&2
    exit 1
fi

# 本檔會切換目錄並在錯誤時結束, 被 source 時會影響呼叫端的 shell, 故拒絕執行.
if [ "$SETUP_SOURCED" = 1 ]; then
    echo "Error: run setup-go-env.sh with bash or zsh instead of sourcing it." >&2
    return 1
fi

set -eo pipefail

if [ "$(uname -s)" != Darwin ]; then
    echo "Not macOS; nothing to set."
    exit 0
fi

cd "$(dirname "$SETUP_SCRIPT")/.."
. scripts/macos-min.sh

# 移除既有的 -mmacosx-version-min 後附加新值, 保留其餘的編譯參數.
cflags=$(go env CGO_CFLAGS | sed -E 's/(^| )-mmacosx-version-min=[^ ]*//g; s/^ +//')
cflags="${cflags:+$cflags }-mmacosx-version-min=${MACOS_MIN}"

# GOFLAGS 只能有一個 -ldflags; 既有的 -ldflags 不是本腳本寫入者時無法合併, 中止.
ldflag="-ldflags=-extldflags=-mmacosx-version-min=${MACOS_MIN}"
goflags=$(go env GOFLAGS | sed -E 's/(^| )-ldflags=-extldflags=-mmacosx-version-min=[^ ]*//g; s/^ +//')
case " $goflags " in
    *" -ldflags"*)
        echo "Error: GOFLAGS already contains -ldflags ($(go env GOFLAGS)); remove it first." >&2
        exit 1
        ;;
esac
goflags="${goflags:+$goflags }${ldflag}"

go env -w "CGO_CFLAGS=${cflags}" "GOFLAGS=${goflags}"
echo "CGO_CFLAGS=$(go env CGO_CFLAGS)"
echo "GOFLAGS=$(go env GOFLAGS)"
