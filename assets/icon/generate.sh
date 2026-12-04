#!/usr/bin/env bash
# 由圖示母版 (app.svg, app-foreground.svg) 產生所有衍生圖檔, 放在本目錄:
#   app-1024.png                           應用程式圖示的 1024 x 1024 點陣圖.
#   rsm.icns                               macOS .app 使用的圖示.
#   rsm.ico                                Windows 執行檔與 msi 使用的圖示, 亦為監看中動畫
#                                          停止後的 Windows 視窗圖示.
#   frontend/src/about/app-icon.png        關於視窗顯示的圖示, 128 x 128, 保留透明背景.
#   screen-layer.png                       rsm.icon 的前景圖層, 由 app-foreground.svg 產生,
#                                          並複製為 rsm.icon/Assets/screen-layer.png.
#   Assets.car                             macOS 26 起使用的圖示, 由 rsm.icon 編譯.
#   anim-mac-<00-19>.png                   監看中動畫的 macOS Dock 圖示影格, 512 x 512,
#                                          與 app-1024.png 相同構圖.
#   anim-win-<00-19>.ico                   監看中動畫的 Windows 視窗圖示影格, 每個 .ico 含
#                                          16, 20, 24, 32, 40, 48, 64 像素七種尺寸.
#   docs/images/icon.png                   README 標題前的圖示動畫, 由 anim-mac 影格縮為
#                                          80 x 80 組成的動畫 PNG (APNG), 保留半透明邊緣;
#                                          README 以 40 x 40 顯示, 圖檔為其兩倍供高解析度螢幕.
# 動畫影格以 app.svg 為底, 只把螢幕內折線的路徑換成該格的路徑, 由 frame_path 計算.
# Windows 影格 48 像素以下 (含) 的各尺寸直接以該尺寸由 SVG 渲染, 不由大圖縮小; 64 像素
# 由 512 像素的影格縮小.
#
# rsm.icon 為 Icon Composer 建立的文件, 背景為 #1d5fd1, 預設與深色外觀相同, 前景圖層為
# screen-layer.png. 本腳本將新產生的 screen-layer.png 複製到 rsm.icon/Assets/ 後編譯,
# 不修改 icon.json.
#
# 相依工具: Chrome (或 Chromium), ImageMagick 7 的 magick, ffmpeg, macOS 的 sips 與 iconutil.
# 編譯 Assets.car 另需 Xcode 26 以上的 actool; 沒有時略過該步驟, 保留既有的 Assets.car.
# Chrome 的位置依序取環境變數 CHROME, /Applications/Google Chrome.app, Chromium.
#
# 執行方式: bash assets/icon/generate.sh
# 母版更動時須重新執行本腳本, 並一併提交所有衍生檔.
#
# 渲染 SVG 一律使用 Chrome, 不可讓 ImageMagick 直接讀 SVG. 本機的 ImageMagick 沒有
# rsvg delegate, 內建的 MSVG renderer 不支援 mask 且算不準 stroke, 會產出錯誤的形狀.

set -eo pipefail

ICON_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
WORK=$(mktemp -d -t rsm-icon)
trap 'rm -rf "$WORK"' EXIT

find_chrome() {
    if [ -n "${CHROME:-}" ]; then
        printf '%s\n' "$CHROME"
        return
    fi
    local c
    for c in "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
        "/Applications/Chromium.app/Contents/MacOS/Chromium"; do
        if [ -x "$c" ]; then
            printf '%s\n' "$c"
            return
        fi
    done
    echo "Error: Chrome not found, set the CHROME environment variable." >&2
    return 1
}
CHROME=$(find_chrome)

# chrome_shot PNG URL [Chrome 選項...] 以 Chrome headless 將 URL 截圖為 PNG, 逾 60 秒視為
# 卡住. Chrome 於背景更新後, 執行中的舊版與磁碟上的新版並存期間, 另行啟動偶爾因找不到
# 框架檔案而失敗, 故失敗時重試一次. 兩次皆失敗時回傳 1, Chrome 的輸出留在 chrome.log.
chrome_shot() {
    local png=$1 url=$2 try
    shift 2
    for try in 1 2; do
        rm -f "$png"
        if perl -e 'alarm 60; exec @ARGV' "$CHROME" --headless --disable-gpu --hide-scrollbars \
            --force-device-scale-factor=1 --user-data-dir="$WORK/chrome-profile" "$@" \
            --screenshot="$png" "$url" >"$WORK/chrome.log" 2>&1 && [ -s "$png" ]; then
            return 0
        fi
    done
    return 1
}

# render_svg SVG PNG SIZE [背景色] 以 Chrome headless 將 SVG 渲染為 SIZE x SIZE 的 PNG.
render_svg() {
    local svg=$1 png=$2 size=$3 bg=${4:-}
    local args=(--window-size="$size,$size")
    if [ -n "$bg" ]; then
        args+=(--default-background-color="$bg")
    fi
    if ! chrome_shot "$png" "file://$svg" "${args[@]}"; then
        echo "Error: failed to render $svg" >&2
        cat "$WORK/chrome.log" >&2
        return 1
    fi
}

# render_svg_at SVG PNG SIZE 以 CSS 將 SVG 直接排版為 SIZE x SIZE 後渲染, 背景透明, 保留
# 色彩. 小尺寸時可得到對齊像素格的結果, 不經由大圖縮小. 用於 Windows 動畫影格的各尺寸.
render_svg_at() {
    local svg=$1 png=$2 size=$3
    {
        printf '<!doctype html><style>html,body{margin:0;background:transparent}'
        printf 'svg{display:block;width:%spx;height:%spx}</style>' "$size" "$size"
        sed 's/<?xml[^>]*>//' "$svg"
    } >"$WORK/wrap.html"
    if ! chrome_shot "$png" "file://$WORK/wrap.html" --window-size="$size,$size" \
        --default-background-color=00000000; then
        echo "Error: failed to render $svg at $size px" >&2
        cat "$WORK/chrome.log" >&2
        return 1
    fi
}

# 監看中動畫的參數, 須與 icon.go 的 AnimFrameCount 及 AnimFrameInterval 一致.
ANIM_FRAMES=20
ANIM_INTERVAL_MS=70
# STATIC_PATH 為 app.svg 中靜止時的折線路徑, 影格以該格的路徑取代之.
STATIC_PATH='M20,26 L25,26 L30,16 L36,37 L41,26 L51,26'

# frame_path F 印出影格 F 的折線路徑. 折線基線 y = 26, 起點 x1 = 20 (提示符號尖端), 終點
# x2 = 51; 波形的相對座標為 (0,0), (5,-10), (11,11), (16,0), 寬 W = 16, 週期
# P = x2 - x1 + W. 影格 F 的波形起點為 x1 - W + F * P / ANIM_FRAMES, 起點相差 P 的整數倍者
# 同時存在. 頂點為 x1, x2 與落在兩者之間的所有波形頂點, 依 x 排序; 波形以外的 y 為基線.
frame_path() {
    awk -v f="$1" -v frames="$ANIM_FRAMES" '
    function fmt(v,   s) {
        s = sprintf("%.2f", v)
        sub(/0+$/, "", s)
        sub(/\.$/, "", s)
        return s
    }
    function yat(x,   i, s, k, t) {
        for (i = -2; i <= 2; i++) {
            s = x0 + i * P
            if (x < s || x > s + W) continue
            for (k = 1; k < 4; k++) {
                if (x >= s + dx[k] && x <= s + dx[k + 1]) {
                    t = (x - s - dx[k]) / (dx[k + 1] - dx[k])
                    return base + dy[k] + t * (dy[k + 1] - dy[k])
                }
            }
        }
        return base
    }
    BEGIN {
        x1 = 20; x2 = 51; base = 26; W = 16; P = x2 - x1 + W
        split("0 5 11 16", dx, " ")
        split("0 -10 11 0", dy, " ")
        x0 = x1 - W + f * P / frames
        n = 0
        xs[++n] = x1
        xs[++n] = x2
        for (i = -2; i <= 2; i++) {
            for (k = 1; k <= 4; k++) {
                x = x0 + i * P + dx[k]
                if (x > x1 && x < x2) xs[++n] = x
            }
        }
        for (i = 2; i <= n; i++) {
            v = xs[i]
            for (j = i - 1; j >= 1 && xs[j] > v; j--) xs[j + 1] = xs[j]
            xs[j + 1] = v
        }
        out = "M" fmt(xs[1]) "," fmt(yat(xs[1]))
        for (i = 2; i <= n; i++) out = out " L" fmt(xs[i]) "," fmt(yat(xs[i]))
        print out
    }'
}

# frame_svg F OUT SIZE 以 app.svg 為底寫出影格 F 的 SVG, 寬高為 SIZE.
frame_svg() {
    local d
    d=$(frame_path "$1")
    sed -e "s|d=\"$STATIC_PATH\"|d=\"$d\"|" \
        -e "s|width=\"1024\" height=\"1024\"|width=\"$3\" height=\"$3\"|" \
        "$ICON_DIR/app.svg" >"$2"
    if ! grep -q "d=\"$d\"" "$2"; then
        echo "Error: app.svg has no polyline path \"$STATIC_PATH\"" >&2
        return 1
    fi
}

echo "Rendering masters..."
render_svg "$ICON_DIR/app.svg" "$ICON_DIR/app-1024.png" 1024 00000000
render_svg "$ICON_DIR/app-foreground.svg" "$ICON_DIR/screen-layer.png" 1024 00000000
mkdir -p "$ICON_DIR/rsm.icon/Assets"
cp "$ICON_DIR/screen-layer.png" "$ICON_DIR/rsm.icon/Assets/screen-layer.png"

echo "Building rsm.icns..."
ICONSET="$WORK/rsm.iconset"
mkdir -p "$ICONSET"
for s in 16 32 128 256 512; do
    sips -z "$s" "$s" "$ICON_DIR/app-1024.png" --out "$ICONSET/icon_${s}x${s}.png" >/dev/null
    sips -z "$((s * 2))" "$((s * 2))" "$ICON_DIR/app-1024.png" --out "$ICONSET/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns "$ICONSET" -o "$ICON_DIR/rsm.icns"

echo "Building rsm.ico..."
magick "$ICON_DIR/app-1024.png" -define icon:auto-resize=256,128,64,48,32,24,16 "$ICON_DIR/rsm.ico"

echo "Building about window icon..."
magick "$ICON_DIR/app-1024.png" -resize 128x128 "$ICON_DIR/../../frontend/src/about/app-icon.png"

echo "Building animation frames..."
WIN_SIZES="16 20 24 32 40 48"
for ((n = 0; n < ANIM_FRAMES; n++)); do
    nn=$(printf '%02d' "$n")
    frame_svg "$n" "$WORK/frame-$nn.svg" 512
    render_svg "$WORK/frame-$nn.svg" "$ICON_DIR/anim-mac-$nn.png" 512 00000000
    sizes=()
    for s in $WIN_SIZES; do
        render_svg_at "$WORK/frame-$nn.svg" "$WORK/win-$nn-$s.png" "$s"
        sizes+=("$WORK/win-$nn-$s.png")
    done
    magick "$ICON_DIR/anim-mac-$nn.png" -resize 64x64 "$WORK/win-$nn-64.png"
    sizes+=("$WORK/win-$nn-64.png")
    magick "${sizes[@]}" -type TrueColorAlpha "$ICON_DIR/anim-win-$nn.ico"
done

# GIF 只有全透明與不透明兩種像素, 圓角邊緣會呈鋸齒狀, 故 README 的動畫改用 APNG.
echo "Building README icon animation..."
for ((n = 0; n < ANIM_FRAMES; n++)); do
    nn=$(printf '%02d' "$n")
    magick "$ICON_DIR/anim-mac-$nn.png" -resize 80x80 "$WORK/readme-$nn.png"
done
ffmpeg -y -loglevel error -framerate "1000/$ANIM_INTERVAL_MS" -i "$WORK/readme-%02d.png" \
    -plays 0 -f apng "$ICON_DIR/../../docs/images/icon.png"

# actool_major 印出 actool 的主版本號, 沒有 actool 時印出 0.
actool_major() {
    if [ ! -x /usr/bin/actool ]; then
        echo 0
        return
    fi
    # 版本資訊為 plist, 鍵名含句點, 無法以 plutil 的路徑取值, 改以文字比對.
    local v
    v=$(/usr/bin/actool --version 2>/dev/null \
        | grep -A1 'short-bundle-version' | sed -n 's/.*<string>\([0-9]*\).*/\1/p')
    echo "${v:-0}"
}

if [ "$(actool_major)" -ge 26 ] 2>/dev/null; then
    echo "Building Assets.car..."
    mkdir -p "$WORK/car"
    /usr/bin/actool "$ICON_DIR/rsm.icon" --compile "$WORK/car" \
        --notices --warnings --errors \
        --output-partial-info-plist "$WORK/car/partial.plist" \
        --app-icon rsm --enable-on-demand-resources NO --development-region en \
        --target-device mac --minimum-deployment-target 13.0 --platform macosx >/dev/null
    cp "$WORK/car/Assets.car" "$ICON_DIR/Assets.car"
else
    echo "Warning: actool 26+ not found (install Xcode 26+), keeping the existing Assets.car." >&2
fi

echo "Outputs:"
for f in app-1024.png screen-layer.png anim-mac-00.png anim-mac-19.png; do
    printf '  %s: ' "$f"
    magick identify -format '%wx%h %[channels]\n' "$ICON_DIR/$f"
done
for f in anim-win-00.ico anim-win-19.ico; do
    printf '  %s: ' "$f"
    magick identify -format '%wx%h ' "$ICON_DIR/$f"
    echo
done
magick identify -format '  app-icon.png: %wx%h %[channels]\n' "$ICON_DIR/../../frontend/src/about/app-icon.png"
magick identify "$ICON_DIR/rsm.ico"
