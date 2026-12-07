#!/bin/bash
# 以 gopls 檢查全部受版本控管的 Go 檔案, 範圍為 info 等級以上的診斷, 與 VS Code 問題
# 清單所列者相同. 有任何診斷時列出並以結束碼 1 結束. 可用 bash 或 zsh 執行.
#
# 用法: bash scripts/gopls-check.sh
#
# gopls check 即使回報診斷, 結束碼仍為 0, 故以輸出是否為空判定結果. 前端的打包產出,
# 前端 bindings 與 GUI 內嵌的遠端程式不受版本控管, 須先以 build.sh 產生, 否則 go:embed
# 找不到檔案而回報錯誤.

# 取得本檔路徑並判斷是否被 source. bash 與 zsh 取法不同, zsh 的語法以 eval 包住,
# 否則 bash 在解析階段即報錯.
CHECK_SOURCED=0
if [ -n "${ZSH_VERSION:-}" ]; then
    eval 'CHECK_SCRIPT=${(%):-%x}'
    case "${ZSH_EVAL_CONTEXT:-}" in
        *file*) CHECK_SOURCED=1 ;;
    esac
elif [ -n "${BASH_VERSION:-}" ]; then
    CHECK_SCRIPT=${BASH_SOURCE[0]}
    if [ "${BASH_SOURCE[0]}" != "$0" ]; then
        CHECK_SOURCED=1
    fi
else
    echo "Error: gopls-check.sh must be run with bash or zsh." >&2
    exit 1
fi

# 本檔會切換目錄並在錯誤時結束, 被 source 時會影響呼叫端的 shell, 故拒絕執行.
if [ "$CHECK_SOURCED" = 1 ]; then
    echo "Error: run gopls-check.sh with bash or zsh instead of sourcing it." >&2
    return 1
fi

set -eo pipefail

cd "$(dirname "$CHECK_SCRIPT")/.."

if ! command -v gopls >/dev/null 2>&1; then
    echo "Error: gopls not found in PATH. Install it with: go install golang.org/x/tools/gopls@latest" >&2
    exit 1
fi

echo "Checking Go code with gopls..."
if ! OUT=$(git ls-files -z '*.go' | xargs -0 gopls check -severity=info 2>&1); then
    printf '%s\n' "$OUT" >&2
    echo "Error: gopls check failed." >&2
    exit 1
fi
if [ -n "$OUT" ]; then
    printf '%s\n' "$OUT" >&2
    echo "Error: gopls reported the diagnostics above." >&2
    exit 1
fi
echo "gopls reported no diagnostics."
