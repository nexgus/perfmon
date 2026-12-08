#!/bin/bash
# 建置 Remote System Monitor 的遠端程式 rsysmon 與本機 GUI rsm, 傳入 --all 時另行打包安裝包.
# 全部於 macOS 上建置, 可用 bash 或 zsh 執行.
#
# 用法: bash build.sh [-a|--all] [-R|--release]
#   不傳入選項時建置三個執行檔: 遠端程式 (linux/amd64), GUI (darwin/arm64) 與
#   GUI (windows/amd64).
#   -a, --all     另建置 macOS 的 .app 與 .pkg, 以及 Windows 的 .msi.
#   -R, --release 以發行版建置 GUI 與安裝包, 不含除錯記錄.
#
# 未傳入 --release 時建置除錯版. 除錯版 GUI 以 Go 建置標籤 diag 與 devtools 建置,
# 前端以 VITE_RSM_DIAG=1 建置, 執行時把原有日誌, 前端錯誤與使用者操作寫入
# 日誌檔 diag.log. 日誌檔位於啟動時間命名的子目錄下, 根目錄在 macOS 為
# ~/Library/Logs/Remote System Monitor-diag/, 在 Windows 為 %LocalAppData%\Remote System Monitor\diag\.
# 除錯版的兩個 GUI 執行檔與三個安裝包, 檔名皆在完整版本字串之後加上 -debug.
#
# 建置順序為遠端程式, 前端與第三方授權清單, gopls 檢查, GUI 執行檔, 最後打包. GUI 以
# go:embed 內嵌剛建好的遠端程式. 第三方授權清單每次建置皆重新產生, 寫入
# frontend/src/third-party-licenses.json, 產生過程不需網路. gopls 檢查由
# scripts/gopls-check.sh 進行, 有任何診斷即中止建置; 檢查須在 go:embed 所需的檔案皆已
# 產生之後進行, 故排在 GUI 執行檔之前.
#
# 每次建置皆以 npm audit 檢查前端相依套件的弱點. 弱點公告隨時可能新增, 故只警告不中止
# 建置; 有弱點或無法完成檢查時, 於建置結束後在產出清單之下列出完整報告.
#
# 產出放 bin/, 檔名帶完整版本字串 x.y.z[-stage.N]+<commit>[-dirty]:
#   rsysmon-<完整版本>-linux-amd64.bin
#   rsm-<完整版本>-darwin-arm64
#   rsm-<完整版本>-windows-amd64.exe
#   rsm-<完整版本>-darwin-arm64.app    (--all)
#   RemoteSystemMonitor-<完整版本>-darwin-arm64.pkg    (--all)
#   RemoteSystemMonitor-<完整版本>-windows-amd64.msi   (--all)
#   上列 GUI 執行檔與安裝包為發行版的檔名; 除錯版例如
#   rsm-<完整版本>-debug-darwin-arm64.
#   rsm                                   指向本次 darwin 執行檔的符號連結
# 建置前先將 bin/ 內的舊產出依版本段歸檔至 bin/archive/<版本>/.

# 取得本檔路徑並判斷是否被 source. bash 與 zsh 取法不同, zsh 的語法以 eval 包住,
# 否則 bash 在解析階段即報錯.
BUILD_SOURCED=0
if [ -n "${ZSH_VERSION:-}" ]; then
    eval 'BUILD_SCRIPT=${(%):-%x}'
    case "${ZSH_EVAL_CONTEXT:-}" in
        *file*) BUILD_SOURCED=1 ;;
    esac
elif [ -n "${BASH_VERSION:-}" ]; then
    BUILD_SCRIPT=${BASH_SOURCE[0]}
    if [ "${BASH_SOURCE[0]}" != "$0" ]; then
        BUILD_SOURCED=1
    fi
else
    echo "Error: build.sh must be run with bash or zsh." >&2
    exit 1
fi

# 本檔會切換目錄並在錯誤時結束, 被 source 時會影響呼叫端的 shell, 故拒絕執行.
if [ "$BUILD_SOURCED" = 1 ]; then
    echo "Error: run build.sh with bash or zsh instead of sourcing it." >&2
    return 1
fi

set -eo pipefail

# 萬用字元沒有符合的檔案時展開為空, 兩種 shell 的預設行為不同, 於此統一.
if [ -n "${ZSH_VERSION:-}" ]; then
    setopt NULL_GLOB
else
    shopt -s nullglob
fi

cd "$(dirname "$BUILD_SCRIPT")"
ROOT_DIR=$(pwd)

# usage 輸出用法說明.
function usage {
    echo "usage: build.sh [-a|--all] [-R|--release]"
    echo "  -a, --all      also build the .app, .pkg and .msi installers"
    echo "  -R, --release  build without diagnostic logging (default: debug build with diagnostic logging)"
}

BUILD_ALL=0
BUILD_RELEASE=0
while [ "$#" -gt 0 ]; do
    case "$1" in
        -a|--all) BUILD_ALL=1 ;;
        -R|--release) BUILD_RELEASE=1 ;;
        *)
            echo "Error: unknown option: $1" >&2
            usage >&2
            exit 2
            ;;
    esac
    shift
done

# 除錯版的前端環境變數, Go 建置標籤與 GUI 及安裝包的檔名後綴; 發行版三者皆不加.
DIAG_FRONTEND=1
GUI_TAGS="production,devtools,diag"
DEBUG_SUFFIX="-debug"
if [ "$BUILD_RELEASE" = 1 ]; then
    DIAG_FRONTEND=""
    GUI_TAGS="production"
    DEBUG_SUFFIX=""
fi

OUT_DIR=bin
APP_NAME="Remote System Monitor"
BUNDLE_ID=io.github.nexgus.rsm
# macOS 第一次連線區域網路主機時, 系統詢問是否允許的說明文字.
LOCAL_NETWORK_EN="Remote System Monitor needs to connect to hosts on the same network as this computer to read their CPU and GPU status."
LOCAL_NETWORK_ZH="Remote System Monitor 需要連線至與這台電腦位於同一個網路的主機，才能讀取該主機的 CPU 與 GPU 狀態。"
# macOS 最低版本與 scripts/setup-go-env.sh 共用, 定義於 scripts/macos-min.sh.
. scripts/macos-min.sh
LICENSES_JSON=frontend/src/third-party-licenses.json

# 讀取版本並檢查格式, 各數字不補零.
VERSION_FILE=internal/version/version.go
if [ "$(grep -c '^const VERSION = ' "$VERSION_FILE")" != 1 ]; then
    echo "Error: expected exactly one VERSION constant in $VERSION_FILE." >&2
    exit 1
fi
VER=$(sed -n 's/^const VERSION = "\(.*\)"$/\1/p' "$VERSION_FILE")
NUM='(0|[1-9][0-9]*)'
if ! printf '%s\n' "$VER" | grep -Eqx "${NUM}\.${NUM}\.${NUM}(-(alpha|beta|rc)\.${NUM})?"; then
    echo "Error: VERSION \"$VER\" in $VERSION_FILE is not of the form x.y.z[-stage.N]." >&2
    exit 1
fi

# 前端的版號須與 VERSION 相同.
FRONTEND_VER=$(node -p 'require("./frontend/package.json").version')
if [ "$FRONTEND_VER" != "$VER" ]; then
    echo "Error: version \"$FRONTEND_VER\" in frontend/package.json differs from VERSION \"$VER\" in $VERSION_FILE." >&2
    exit 1
fi

# Commit hash 取最後一次改動產品路徑的 commit 的前 7 個字元, 產品路徑有未提交的
# 修改 (含未追蹤的檔案) 時加上 -dirty; 產品路徑清單見 scripts/product_commit.sh.
# 不在 git 儲存庫內或沒有任何 commit 改動過產品路徑時為 unknown.
if ! COMMIT=$(bash scripts/product_commit.sh 2>/dev/null); then
    COMMIT=unknown
fi
# GUI 的完整版本字串與 version.Full() 相同, commit 為 unknown 時不含 "+<commit>" 一段.
if [ "$COMMIT" = unknown ]; then
    FULLVER="$VER"
else
    FULLVER="${VER}+${COMMIT}"
fi
# MSI Product Version 與 Info.plist 的版本欄位只接受純數字.
PUREVER="${VER%%-*}"
# 建置時間為 ISO 8601 extended 格式, BSD date 的 %z 不含冒號, 以 sed 補上.
BUILDDATE=$(date +%Y-%m-%dT%H:%M:%S%z | sed -E 's/([+-][0-9]{2})([0-9]{2})$/\1:\2/')
VERLD="-X rsm/internal/version.GitCommitHash=${COMMIT} -X rsm/internal/version.BuildDate=${BUILDDATE}"

CLI_OUT="rsysmon-${FULLVER}-linux-amd64.bin"
MAC_OUT="rsm-${FULLVER}${DEBUG_SUFFIX}-darwin-arm64"
WIN_OUT="rsm-${FULLVER}${DEBUG_SUFFIX}-windows-amd64.exe"
APP_OUT="rsm-${FULLVER}${DEBUG_SUFFIX}-darwin-arm64.app"
PKG_OUT="RemoteSystemMonitor-${FULLVER}${DEBUG_SUFFIX}-darwin-arm64.pkg"
MSI_OUT="RemoteSystemMonitor-${FULLVER}${DEBUG_SUFFIX}-windows-amd64.msi"

WORK_DIR=$(mktemp -d -t rsm-build)
trap 'rm -rf "$WORK_DIR"' EXIT

# require_command 確認指定的命令存在, 否則中止.
function require_command {
    if ! command -v "$1" >/dev/null 2>&1; then
        echo "Error: $1 not found in PATH." >&2
        exit 1
    fi
}

# ensure_wixl 確保 wixl 已安裝, 缺少時以 Homebrew 安裝 msitools.
function ensure_wixl {
    if command -v wixl >/dev/null 2>&1; then
        return
    fi
    echo "wixl not found, installing msitools via Homebrew..."
    require_command brew
    brew install msitools
}

# ensure_npm_deps 於 node_modules 不存在或比 package-lock.json 舊時以 npm ci 安裝. 弱點
# 由 check_npm_audit 每次建置檢查, 安裝時不輸出弱點摘要與募款提示.
function ensure_npm_deps {
    if [ -f frontend/node_modules/.package-lock.json ] \
        && ! [ frontend/package-lock.json -nt frontend/node_modules/.package-lock.json ]; then
        return
    fi
    echo "Installing frontend dependencies (npm ci)..."
    (cd frontend && npm ci --no-audit --no-fund)
}

# check_npm_audit 以 npm audit 檢查前端相依套件的弱點. 有弱點或無法完成檢查時 npm audit
# 以非 0 結束, 此時把報告存入 NPM_AUDIT, 於建置結束後列出.
NPM_AUDIT=""
function check_npm_audit {
    local out
    echo "Checking frontend dependencies (npm audit)..."
    if out=$(cd frontend && npm audit 2>&1); then
        return
    fi
    NPM_AUDIT=$out
}

# archive_old_outputs 將 bin/ 內的舊產出依檔名中的版本段搬至
# bin/archive/<版本>/, 同名者覆蓋. 涵蓋 rsm-*, RemoteSystemMonitor-*, rsysmon-* 與
# 更名前遺留的 perfmon-*, 不符合這些樣式的項目原地保留, 版本段無法解析者歸入
# bin/archive/unknown/.
function archive_old_outputs {
    mkdir -p "$OUT_DIR/archive"
    local f base ver
    for f in "$OUT_DIR"/*; do
        base=$(basename "$f")
        case "$base" in
            archive) continue ;;
            rsm-*|RemoteSystemMonitor-*|rsysmon-*|perfmon-*) ;;
            *) continue ;;
        esac
        ver=$(printf '%s\n' "$base" | sed -E -n 's/^(rsm|RemoteSystemMonitor|rsysmon|perfmon)-([0-9]+\.[0-9]+\.[0-9]+(-(alpha|beta|rc)\.[0-9]+)?(\+([0-9a-f]{7}|unknown)(-dirty)?)?)-.*/\2/p')
        if [ -z "$ver" ]; then
            ver=unknown
        fi
        mkdir -p "$OUT_DIR/archive/$ver"
        rm -rf "$OUT_DIR/archive/$ver/$base"
        mv "$f" "$OUT_DIR/archive/$ver/"
        echo "  archived $base -> archive/$ver/"
    done
}

# build_frontend 以 Vite 建置前端, 並將實際打包進產出的 npm 套件寫入 $1.
function build_frontend {
    (cd frontend && RSM_NPM_PACKAGES="$1" VITE_RSM_DIAG="$DIAG_FRONTEND" npm run build)
}

# build_app 組出 .app bundle. 圖示有兩份, CFBundleIconName 指向 assets/icon/Assets.car
# (含深色外觀), CFBundleIconFile 指向 assets/icon/rsm.icns, 兩個鍵與 actool 產生的
# Info.plist 片段相同.
function build_app {
    local app="$OUT_DIR/$APP_OUT"
    rm -rf "$app"
    mkdir -p "$app/Contents/MacOS"
    mkdir -p "$app/Contents/Resources"
    cp "$OUT_DIR/$MAC_OUT" "$app/Contents/MacOS/rsm"
    cp assets/icon/rsm.icns "$app/Contents/Resources/rsm.icns"
    cp assets/icon/Assets.car "$app/Contents/Resources/Assets.car"
    cat > "$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>CFBundleIdentifier</key>
	<string>${BUNDLE_ID}</string>
	<key>CFBundleName</key>
	<string>${APP_NAME}</string>
	<key>CFBundleDisplayName</key>
	<string>${APP_NAME}</string>
	<key>CFBundleExecutable</key>
	<string>rsm</string>
	<key>CFBundleIconFile</key>
	<string>rsm</string>
	<key>CFBundleIconName</key>
	<string>rsm</string>
	<key>CFBundlePackageType</key>
	<string>APPL</string>
	<key>CFBundleVersion</key>
	<string>${PUREVER}</string>
	<key>CFBundleShortVersionString</key>
	<string>${PUREVER}</string>
	<key>LSMinimumSystemVersion</key>
	<string>${MACOS_MIN}</string>
	<key>NSHighResolutionCapable</key>
	<true/>
	<key>CFBundleDevelopmentRegion</key>
	<string>en</string>
	<key>CFBundleLocalizations</key>
	<array>
		<string>en</string>
		<string>zh-Hant</string>
	</array>
	<key>NSLocalNetworkUsageDescription</key>
	<string>${LOCAL_NETWORK_EN}</string>
</dict>
</plist>
PLIST
    plutil -lint -s "$app/Contents/Info.plist"
    # 系統提供的介面 (存檔視窗, 系統加入的選單項目, WebView 的右鍵選單, 區域網路權限的
    # 詢問) 依程式的語系顯示. CFBundleLocalizations 宣告支援的語系, 程式啟動時再依介面
    # 語言設定選定其一; 區域網路權限的說明文字各語系一份.
    mkdir -p "$app/Contents/Resources/en.lproj" "$app/Contents/Resources/zh-Hant.lproj"
    printf '"NSLocalNetworkUsageDescription" = "%s";\n' "$LOCAL_NETWORK_EN" \
        > "$app/Contents/Resources/en.lproj/InfoPlist.strings"
    printf '"NSLocalNetworkUsageDescription" = "%s";\n' "$LOCAL_NETWORK_ZH" \
        > "$app/Contents/Resources/zh-Hant.lproj/InfoPlist.strings"
    plutil -lint -s "$app/Contents/Resources/en.lproj/InfoPlist.strings" \
        "$app/Contents/Resources/zh-Hant.lproj/InfoPlist.strings"
    # 以 ad-hoc 方式重新簽章整個 bundle, 簽章識別碼設為 bundle identifier. 連結器
    # 自動產生的簽章識別碼為 a.out 且不涵蓋 Info.plist, macOS 的區域網路隱私權
    # 以簽章辨識程式, 兩個識別碼不一致時無法對應.
    codesign --force --sign - --identifier "$BUNDLE_ID" "$app"
    codesign --verify --strict "$app"
}

# build_pkg 將 .app 打包為安裝至 /Applications 的 .pkg, 不簽章. 元件設為不可
# 重新定位, 使 Installer 固定安裝至 /Applications, 不追蹤其他位置的同 bundle
# identifier 副本.
function build_pkg {
    local root="$WORK_DIR/pkgroot" plist="$WORK_DIR/component.plist"
    local component="$WORK_DIR/rsm-component.pkg" dist="$WORK_DIR/distribution.xml"
    local scripts="$WORK_DIR/pkgscripts"
    rm -rf "$root" "$scripts"
    mkdir -p "$root" "$scripts"
    cat > "$scripts/postinstall" <<'POSTINSTALL'
#!/bin/sh
# 安裝完成後移除更名前的舊版應用程式, 只處理這一個路徑.
rm -rf "/Applications/PerfMon.app"
exit 0
POSTINSTALL
    chmod 755 "$scripts/postinstall"
    cp -R "$OUT_DIR/$APP_OUT" "$root/${APP_NAME}.app"
    pkgbuild --analyze --root "$root" "$plist" >/dev/null
    plutil -replace 0.BundleIsRelocatable -bool NO "$plist"
    pkgbuild --quiet --root "$root" --component-plist "$plist" \
        --scripts "$scripts" --identifier "$BUNDLE_ID" --version "$PUREVER" \
        --install-location /Applications "$component"
    productbuild --quiet --synthesize --package "$component" "$dist"
    # 加上安裝程式視窗的標題, 並將可安裝的硬體限定為 arm64, 因執行檔只含 arm64.
    sed -i '' \
        -e "s|<installer-gui-script minSpecVersion=\"[0-9]*\">|&<title>${APP_NAME}</title>|" \
        -e 's|hostArchitectures="[^"]*"|hostArchitectures="arm64"|' \
        "$dist"
    productbuild --quiet --distribution "$dist" --package-path "$WORK_DIR" "$OUT_DIR/$PKG_OUT"
}

# build_msi 由 msi/gui.wxs.in 產出 msi/gui.wxs, 再以 wixl 編譯 .msi, 不簽章.
function build_msi {
    sed -e "s/@VERSION@/${PUREVER}/g" -e "s/@WINEXE@/${WIN_OUT}/g" \
        msi/gui.wxs.in > msi/gui.wxs
    wixl -a x64 -o "$OUT_DIR/$MSI_OUT" msi/gui.wxs
}

require_command go
require_command npm
require_command gopls
if [ "$BUILD_ALL" = 1 ]; then
    ensure_wixl
fi
ensure_npm_deps
check_npm_audit
go mod download
go -C scripts/licgen mod download
go -C scripts/syso mod download

echo "=== Building Remote System Monitor ${FULLVER} ==="
mkdir -p "$OUT_DIR"
echo "Archiving previous outputs..."
archive_old_outputs

echo "Building remote program (linux/amd64)..."
GOOS=linux GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -buildvcs=false \
    -ldflags "-s -w" -o "$OUT_DIR/$CLI_OUT" ./cmd/cli
cp "$OUT_DIR/$CLI_OUT" internal/remotebin/rsysmon.bin

echo "Generating frontend bindings..."
go tool wails3 generate bindings -ts -clean=true -silent -d frontend/bindings ./cmd/gui

echo "Building frontend..."
NPM_LIST="$WORK_DIR/npm-packages.tsv"
build_frontend "$NPM_LIST"

# 授權清單讀取的 Go module 與 npm 套件皆已在本機, 以 GOPROXY=off 確保不連網.
echo "Generating third-party license list..."
GOPROXY=off go -C scripts/licgen run . -root "$ROOT_DIR" -npm "$NPM_LIST" > "$WORK_DIR/licenses.json"
if cmp -s "$WORK_DIR/licenses.json" "$LICENSES_JSON"; then
    echo "Third-party license list unchanged."
else
    mv "$WORK_DIR/licenses.json" "$LICENSES_JSON"
    # 清單本身是前端的資料檔, 內容變動後重新建置前端, 使產出含最新清單.
    echo "Third-party license list updated, rebuilding frontend..."
    build_frontend "$NPM_LIST"
fi

bash scripts/gopls-check.sh

echo "Building GUI (darwin/arm64)..."
GOOS=darwin GOARCH=arm64 CGO_ENABLED=1 \
    CGO_CFLAGS="-mmacosx-version-min=${MACOS_MIN}" \
    CGO_LDFLAGS="-mmacosx-version-min=${MACOS_MIN}" \
    go build -trimpath -tags "$GUI_TAGS" \
    -ldflags "-s -w -extldflags '-mmacosx-version-min=${MACOS_MIN}' ${VERLD}" \
    -o "$OUT_DIR/$MAC_OUT" ./cmd/gui
# 以相對路徑建立指向本次 macOS 執行檔的符號連結, 供直接以 bin/rsm 執行最新的
# 建置; 既有的連結由新的連結取代.
ln -sfn "$MAC_OUT" "$OUT_DIR/rsm"

# 由 assets/icon/rsm.ico 產生只含圖示資源的 .syso, 檔名帶 windows_amd64 使 Go
# 只在該平台連結. 所需的 module 皆已在本機, 以 GOPROXY=off 確保不連網.
echo "Generating Windows icon resource..."
GOPROXY=off go -C scripts/syso run . -ico "$ROOT_DIR/assets/icon/rsm.ico" \
    -out "$ROOT_DIR/cmd/gui/rsrc_windows_amd64.syso"

echo "Building GUI (windows/amd64)..."
GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -tags "$GUI_TAGS" \
    -ldflags "-s -w -H windowsgui ${VERLD}" \
    -o "$OUT_DIR/$WIN_OUT" ./cmd/gui

if [ "$BUILD_ALL" = 1 ]; then
    echo "Assembling ${APP_OUT}..."
    build_app
    echo "Building ${PKG_OUT}..."
    build_pkg
    echo "Building ${MSI_OUT}..."
    build_msi
fi

echo
echo "Built artifacts (${OUT_DIR}/):"
for f in "$CLI_OUT" "$MAC_OUT" "$WIN_OUT"; do
    echo "  $f"
done
echo "  rsm -> $MAC_OUT"
if [ "$BUILD_ALL" = 1 ]; then
    for f in "$APP_OUT" "$PKG_OUT" "$MSI_OUT"; do
        echo "  $f"
    done
fi

if [ -n "$NPM_AUDIT" ]; then
    echo
    echo "WARNING: npm audit reported vulnerabilities in the frontend dependencies, or could not run:"
    printf '%s\n' "$NPM_AUDIT" | sed 's/^/  /'
fi
