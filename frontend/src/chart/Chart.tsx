// 可重複使用的曲線圖. 以 canvas 繪製, 縱軸固定為 0 至 100, 橫軸為 [from, to] 的
// 時刻 (Unix 微秒). 元件只負責繪製, 游標與游標下方的時刻標籤, 不查詢資料, 也不認得監看
// 畫面或歷史畫面; 資料的換算見 chart/gpuSeries.ts, chart/hostSeries.ts 與 chart/scale.ts. 曲線的數值不以浮動提示顯示, 改由小卡的
// 讀數或圖例 (ChartLegend) 顯示讀數所示時刻的數值.
import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { onThemeChange } from "../theme";
import { formatClock, formatClockShort } from "../format";
import { isMac } from "../platform";
import { useLineWidth } from "../state/app";
import { useStore, type Store } from "../state/store";
import type { SharedHover } from "./hoverStore";
import { PinIcon, ScaleIcon } from "../components/Icons";

export interface ChartSeries {
  key: string;
  // color 為曲線顏色的 CSS 變數名稱, 例如 "--curve-1".
  color: string;
  // label 為圖例的名稱.
  label: string;
  // scale 只於換算曲線提供, 依序為 0, 滿刻度的一半與滿刻度的數字文字, 用於右側刻度; scaleUnit 為
  // 其單位, 顯示於右側刻度欄的下方, 沒有單位時為空字串.
  scale?: [string, string, string];
  scaleUnit?: string;
  // avg 為已換算至 0 至 100 的平均值, min 與 max 為降採樣時的最小與最大值, 長度皆
  // 與 ChartData.times 相同; 留空的位置為 null.
  avg: (number | null)[];
  min?: (number | null)[];
  max?: (number | null)[];
  // widest 為圖例數值可能的最長文字, 圖例的數值以此固定寬度, 數值變化時圖例不移動.
  widest?: string;
  // onRemove 省略時圖例不可移除該曲線; 提供時圖例於名稱右側顯示 ✕ 按鍵, removeLabel 為其
  // 滑鼠提示文字.
  onRemove?: () => void;
  removeLabel?: string;
}

export interface ChartGap {
  start: number;
  end: number;
  // detail 為說明框中顯示於起訖時刻之下的原因.
  detail: string;
  // title 省略時說明框的第一行為 gapTitle 組出的 "No data 起 - 訖"; 歷史畫面於
  // 記錄檔起訖之外的時段傳入自己的說明.
  title?: string;
}

export interface ChartData {
  // binned 為真時, times[i] 為第 i 個像素範圍的起點, 每個像素範圍的長度為 binSpan;
  // 為假時 times 為每筆取樣的時刻.
  binned: boolean;
  binSpan: number;
  times: number[];
  // breaks 的元素 i 表示第 i 點與第 i+1 點之間須斷開.
  breaks: number[];
  gaps: ChartGap[];
}

// ChartMarks 為沿繪圖區頂端畫出的時段標記, 例如歷史畫面最大值的出現處. runs 的每個元素
// 為一段的起訖時刻 (Unix 微秒); color 為顏色的 CSS 變數名稱.
export interface ChartMarks {
  runs: [number, number][];
  color: string;
}

// ChartLegendExtra 為圖例最後附加的一項, 例如時段標記的說明.
export interface ChartLegendExtra {
  key: string;
  label: string;
  color: string;
}

export interface ChartProps {
  from: number;
  to: number;
  data: ChartData | null;
  series: ChartSeries[];
  ariaLabel: string;
  // gapTitle 回傳無資料時段說明框的第一行, 例如 "No data 14:29:44 - 14:30:08".
  gapTitle: (start: string, end: string) => string;
  // onWidth 回報曲線圖繪圖區的實際寬度 (CSS 像素), 供呼叫端決定查詢的像素寬度.
  onWidth?: (width: number) => void;
  // hoverStore 為同一畫面的曲線圖共用的滑鼠狀態. 滑鼠所在的曲線圖寫入所指的時刻, 其餘
  // 曲線圖於同一時刻畫出游標與時刻標籤.
  hoverStore: Store<SharedHover>;
  // cursorDate 為真時游標下方的時刻標籤於 HH:MM:SS 之前加上 MM-DD, 用於起訖時刻不在同一天
  // 的記錄檔.
  cursorDate?: boolean;
  // pinned 為固定時刻, 位於 [from, to] 內時畫一條固定線. onPin 於點選繪圖區時回報該處
  // 的時刻. 兩者皆省略時 (監看畫面) 不啟用.
  pinned?: number | null;
  onPin?: (t: number) => void;
  // edge 於歷史畫面傳入, 啟用邊緣提示, 邊緣自動捲動與橫向滾動; 省略時 (監看畫面) 不啟用.
  edge?: ChartEdge;
  // onZoom 回報繪圖區上按住 Ctrl (macOS 另可按住 ⌘) 的滾輪或觸控板捏合. factor 為顯示範圍
  // 長度的倍數, 大於 1 為加長; at 為游標位置佔繪圖區寬度的比例. 省略時不攔截這些操作.
  onZoom?: (factor: number, at: number) => void;
  // marks 為時段標記, 省略時不畫.
  marks?: ChartMarks | null;
  // rightAxis 為真時保留右側刻度欄, 否則不保留, 繪圖區延伸至右緣. 由呼叫端依該小卡勾選的曲線
  // 決定, 見 devices/DeviceArea.tsx.
  rightAxis: boolean;
  // scaleKey 為右側刻度所屬曲線的 key, 該曲線須有 scale; null 或省略時右側刻度留白, 寬度仍保留.
  scaleKey?: string | null;
  // highlight 為由名稱找曲線所凸顯的曲線 key, 即滑鼠所在的圖例項或讀數名稱; 該曲線未畫出, null 或
  // 省略時不凸顯. 滑鼠在本張圖的繪圖區時改依滑鼠所指的曲線凸顯.
  highlight?: string | null;
}

// ChartEdge 為曲線圖的橫向捲動介面. canLeft 與 canRight 表示該側還有資料可捲動.
// active 為正在自動捲動的方向 (-1 往較早, 1 往較晚, 0 為未捲動). onEdge 於游標在邊緣區
// 停留夠久時回報方向, 離開邊緣區時回報 0. onPan 回報橫向滾動的位移, 單位為繪圖區寬度
// 的倍數, 正值往較晚的時間.
// scrollable 表示捲動範圍長於顯示範圍, 才能按住 Shift 拖曳平移. flinging 表示慣性捲動
// 進行中. onHold 回報按住滑鼠 (平移, 選取或尚未超過門檻) 的開始與結束. onStop 停止慣性
// 捲動, 回傳先前是否正在滑動. onDrag 將顯示範圍左緣設為指定時刻 (Unix 微秒, 超出範圍時
// 限制於捲動範圍內). onFling 於平移放開時回報起始速度 (手的水平速度, 像素/秒) 與繪圖區
// 寬度.
// 未按住 Shift 的拖曳為選取時段: fitRange 把拖曳所涵蓋的起訖時刻換算為放開後實際的顯示
// 範圍 (短於下限時擴展, 並限制於捲動範圍內). onSelecting 回報選取的開始與結束 (含取消).
// onRange 於放開時以 fitRange 的結果回報新的顯示範圍. rangeLabel 回傳選取區標籤的文字.
export interface ChartEdge {
  canLeft: boolean;
  canRight: boolean;
  active: number;
  scrollable: boolean;
  flinging: boolean;
  onEdge: (dir: number) => void;
  onPan: (frac: number) => void;
  onHold: (held: boolean) => void;
  onStop: () => boolean;
  onDrag: (left: number) => void;
  onFling: (vx: number, width: number) => void;
  fitRange: (a: number, b: number) => [number, number];
  onSelecting: (on: boolean) => void;
  onRange: (from: number, to: number) => void;
  rangeLabel: (from: number, to: number) => string;
}

// TICK_CHAR 為刻度文字一個字元的寬度 (10px 等寬字型), TICK_GAP 為相鄰刻度文字之間的最小
// 間距, 單位皆為像素.
const TICK_CHAR = 6;
const TICK_GAP = 16;
// CURSOR_SNAP_PX 為游標吸附取樣點的最大距離 (像素). 讀數取滑鼠所指時刻的數值時使用同一個
// 距離, 使讀數有值與曲線圖畫出游標的條件一致.
export const CURSOR_SNAP_PX = 8;
// TICK_STEPS 為時間刻度可用的間隔, 單位為秒, 由小到大.
const TICK_STEPS = [
  1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200, 86400, 172800, 604800,
];
const EDGE_ZONE = 24;
const EDGE_DWELL_MS = 300;
// 按下後移動超過此距離 (像素) 才視為拖曳.
const DRAG_THRESHOLD = 4;
// 放開前取樣速度的時間窗 (毫秒), 與低於此速度 (像素/秒) 不滑動的門檻.
const VELOCITY_WINDOW_MS = 100;
const FLING_MIN_SPEED = 300;
// 縮放時每 ZOOM_WHEEL_UNIT 的滾動量 (像素) 使長度乘以或除以 ZOOM_WHEEL_FACTOR, 不足時依比例
// 連續變化. 滾動量以行為單位時每行以 WHEEL_LINE 像素計.
const ZOOM_WHEEL_UNIT = 100;
const ZOOM_WHEEL_FACTOR = 1.25;
const WHEEL_LINE = 16;
// 時段標記的高度與最小寬度 (像素).
const MARK_HEIGHT = 4;
const MARK_MIN_WIDTH = 6;

// WebKitGesture 為 macOS WKWebView 的觸控板捏合事件, scale 為兩指距離相對於開始時的比例.
interface WebKitGesture extends UIEvent {
  scale: number;
  clientX?: number;
}

// Gesture 為按住滑鼠的手勢. select 為真表示按下時未按住 Shift, 拖曳為選取時段, 否則為
// 平移. px0 為按下處相對於繪圖區左緣的位置. captured 表示已擷取 pointer, 選取一律擷取,
// 平移只在可平移時擷取. panning 與 selecting 為已超過門檻, 開始平移或選取.
interface Gesture {
  pointerId: number;
  x0: number;
  y0: number;
  px0: number;
  from0: number;
  span0: number;
  select: boolean;
  captured: boolean;
  pannable: boolean;
  panning: boolean;
  selecting: boolean;
  samples: { t: number; x: number }[];
}

function cssVar(el: Element, name: string): string {
  return getComputedStyle(el).getPropertyValue(name).trim();
}

// Hover 為一張曲線圖的游標. 有取樣點時 t 為游標所吸附的取樣點的時刻, x 為其位置; 位於
// 無資料時段時 t 為 null, gap 為該時段, 只畫說明框, 不畫游標與時刻標籤. i 為所吸附的取樣點的
// 序號, 位於無資料時段時為 -1; y 為滑鼠相對於繪圖區頂端的縱座標, 只於滑鼠在本張圖上時提供,
// 其餘為 null.
interface Hover {
  x: number;
  t: number | null;
  gap: ChartGap | null;
  i: number;
  y: number | null;
}

// 重疊的曲線輪流上色時, 每個色段沿橫軸的長度 (CSS 像素); 不隨縮放或顯示範圍改變.
const OVERLAP_STRIPE = 10;
// 曲線線寬的基準值 (CSS 像素), 孤立點圓點的半徑以所用線寬相對於此值的比例縮放. 實際線寬取自設定, 亦為判定兩條曲線於畫面上重疊的垂直距離門檻.
const LINE_WIDTH = 1.5;
// 重疊判定以位元遮罩記錄同組成員, 曲線數超過此值時不進行輪流上色, 也不凸顯.
const MAX_OVERLAP_SERIES = 16;
// 凸顯的曲線的線寬為所選線寬加上此值, 以及其餘曲線改為淡色時的不透明度 (淡色帶另乘以此值).
const HIGHLIGHT_EXTRA = 1;
const FADED_ALPHA = 0.3;
// 滑鼠與曲線的垂直距離 (像素) 超過此值時, 由曲線找名稱不凸顯該曲線.
const HIGHLIGHT_PX = 8;
// 繪圖區上下各保留的最小距離 (像素); 實際距離不小於凸顯線寬的一半, 使位於 0 與 100 的曲線不被 canvas 的邊緣裁切.
const PLOT_PAD = 1.5;

// yScale 回傳把 0 至 100 的值換算為繪圖區縱座標的函數, 繪製與滑鼠的距離判定共用.
// lineWidth 為所選的曲線線寬.
function yScale(height: number, lineWidth: number): (v: number) => number {
  const pad = Math.max(PLOT_PAD, (lineWidth + HIGHLIGHT_EXTRA) / 2);
  return (v) => pad + (1 - v / 100) * (height - 2 * pad);
}

function isBreak(breaks: Set<number>, i: number): boolean {
  return breaks.has(i);
}

// pointTime 回傳第 i 點於橫軸上的時刻; 降採樣時取像素範圍的中點.
function pointTime(d: ChartData, i: number): number {
  return d.binned ? d.times[i] + d.binSpan / 2 : d.times[i];
}

// overlapMasks 判定每個線段 (第 i 點至第 i+1 點) 上各曲線於畫面上是否重疊, 回傳以 "曲線序 * 點數 + i" 索引的位元遮罩.
// 遮罩為該線段上與此曲線同組的所有曲線 (含自身) 的位元, 0 表示未與其他曲線重疊; 無任何重疊時回傳 null.
// 兩條曲線在線段兩端的垂直距離皆小於線寬即為重疊, 依左端縱座標排序後相鄰者符合條件即歸入同一組.
function overlapMasks(
  series: ChartSeries[],
  n: number,
  breaks: Set<number>,
  yOf: (v: number) => number,
  lineWidth: number,
): Uint16Array | null {
  const m = series.length;
  if (m < 2 || m > MAX_OVERLAP_SERIES || n < 2) {
    return null;
  }
  const ys = series.map((s) => {
    const y = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const v = s.avg[i];
      y[i] = v === null || v === undefined ? NaN : yOf(v);
    }
    return y;
  });
  let out: Uint16Array | null = null;
  const act = new Int8Array(m);
  for (let i = 0; i < n - 1; i++) {
    if (isBreak(breaks, i)) {
      continue;
    }
    let c = 0;
    for (let k = 0; k < m; k++) {
      if (Number.isNaN(ys[k][i]) || Number.isNaN(ys[k][i + 1])) {
        continue;
      }
      let j = c++;
      while (j > 0 && ys[act[j - 1]][i] > ys[k][i]) {
        act[j] = act[j - 1];
        j--;
      }
      act[j] = k;
    }
    let runStart = 0;
    for (let j = 1; j <= c; j++) {
      const joined =
        j < c &&
        Math.abs(ys[act[j]][i] - ys[act[j - 1]][i]) < lineWidth &&
        Math.abs(ys[act[j]][i + 1] - ys[act[j - 1]][i + 1]) < lineWidth;
      if (joined) {
        continue;
      }
      if (j - runStart >= 2) {
        let mask = 0;
        for (let q = runStart; q < j; q++) {
          mask |= 1 << act[q];
        }
        if (!out) {
          out = new Uint16Array(m * n);
        }
        for (let q = runStart; q < j; q++) {
          out[act[q] * n + i] = mask;
        }
      }
      runStart = j;
    }
  }
  return out;
}

// drawStripes 以 mask 內各曲線的顏色沿橫軸輪流畫出一條線段, 色段長度固定為 OVERLAP_STRIPE.
// shiftIdx 與 shiftFrac 為顯示範圍左緣的絕對位移 (整數個色段與餘數), 使色段跟隨時刻移動.
function drawStripes(
  ctx: CanvasRenderingContext2D,
  mask: number,
  colors: string[],
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  shiftIdx: number,
  shiftFrac: number,
): void {
  const members: number[] = [];
  for (let k = 0; mask >> k !== 0; k++) {
    if (mask & (1 << k)) {
      members.push(k);
    }
  }
  const cnt = members.length;
  const dx = x1 - x0;
  let x = x0;
  let cell = Math.floor((x0 + shiftFrac) / OVERLAP_STRIPE);
  ctx.lineCap = "butt";
  while (x < x1) {
    const end = Math.min(x1, (cell + 1) * OVERLAP_STRIPE - shiftFrac);
    const abs = shiftIdx + cell;
    ctx.strokeStyle = colors[members[((abs % cnt) + cnt) % cnt]];
    ctx.beginPath();
    ctx.moveTo(x, dx > 0 ? y0 + ((y1 - y0) * (x - x0)) / dx : y0);
    ctx.lineTo(end, dx > 0 ? y0 + ((y1 - y0) * (end - x0)) / dx : y1);
    ctx.stroke();
    x = end;
    cell++;
  }
}

// draw 繪製整張曲線圖. overlap 為 overlapMasks 的結果; hl 為凸顯的曲線 (series 序號的位元遮罩), 0 為不凸顯.
function draw(
  canvas: HTMLCanvasElement,
  width: number,
  height: number,
  from: number,
  to: number,
  data: ChartData | null,
  series: ChartSeries[],
  marks: ChartMarks | null | undefined,
  overlap: Uint16Array | null,
  hl: number,
  lineWidth: number,
): void {
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.round(width * dpr));
  const h = Math.max(1, Math.round(height * dpr));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  const span = Math.max(1, to - from);
  const xOf = (t: number) => ((t - from) / span) * width;
  const yOf = yScale(height, lineWidth);

  ctx.strokeStyle = cssVar(canvas, "--grid");
  ctx.lineWidth = 1;
  for (const v of [25, 50, 75]) {
    const y = Math.round(yOf(v)) + 0.5;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
    ctx.stroke();
  }
  for (const tick of timeTicks(from, to, width)) {
    const x = Math.round(tick.x) + 0.5;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
    ctx.stroke();
  }
  if (!data) {
    return;
  }

  ctx.fillStyle = cssVar(canvas, "--gap-fill");
  for (const g of data.gaps) {
    const x0 = Math.max(0, xOf(g.start));
    const x1 = Math.min(width, xOf(g.end));
    if (x1 > x0) {
      ctx.fillRect(x0, 0, x1 - x0, height);
    }
  }

  const n = data.times.length;
  const breaks = new Set(data.breaks);
  const xs = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    xs[i] = xOf(pointTime(data, i));
  }
  const bandOpacity = Number(cssVar(canvas, "--band-opacity")) || 0.16;

  // 連續的一段為相鄰皆有值且其間未斷開的點; 曲線與淡色帶皆以段為單位繪製.
  const segments = (vals: (number | null)[]): [number, number][] => {
    const out: [number, number][] = [];
    let start = -1;
    for (let i = 0; i < n; i++) {
      const ok = vals[i] !== null && vals[i] !== undefined;
      if (ok && start < 0) {
        start = i;
      }
      if (start >= 0 && (!ok || i === n - 1 || isBreak(breaks, i))) {
        const end = ok ? i : i - 1;
        out.push([start, end]);
        start = -1;
      }
    }
    return out;
  };

  const colors = series.map((s) => cssVar(canvas, s.color));
  // 色段相位錨定於絕對時刻: 顯示範圍左緣的絕對像素位移拆成整數個色段與餘數, 以免大數相加損失精度.
  const shift = (from / span) * width;
  const shiftIdx = Math.floor(shift / OVERLAP_STRIPE);
  const shiftFrac = shift - shiftIdx * OVERLAP_STRIPE;

  // 凸顯時先以淡色畫其餘曲線, 再以粗線把凸顯的曲線畫在其上. 輪流上色只在同一輪的曲線之間進行,
  // 多條凸顯的曲線重疊時因此仍各自看得到.
  const passes =
    hl === 0
      ? [{ mask: -1, alpha: 1, lineWidth }]
      : [
          { mask: ~hl, alpha: FADED_ALPHA, lineWidth },
          { mask: hl, alpha: 1, lineWidth: lineWidth + HIGHLIGHT_EXTRA },
        ];
  for (const pass of passes) {
    series.forEach((s, sk) => {
      if (pass.mask !== -1 && !(pass.mask & (1 << sk))) {
        return;
      }
      const color = colors[sk];
      if (data.binned && s.min && s.max) {
        const lo = s.min;
        const hi = s.max;
        ctx.globalAlpha = bandOpacity * pass.alpha;
        ctx.fillStyle = color;
        for (const [a, b] of segments(s.avg)) {
          ctx.beginPath();
          for (let i = a; i <= b; i++) {
            const v = hi[i] ?? s.avg[i] ?? 0;
            if (i === a) {
              ctx.moveTo(xs[i] - (a === b ? 0.75 : 0), yOf(v));
            } else {
              ctx.lineTo(xs[i], yOf(v));
            }
          }
          if (a === b) {
            ctx.lineTo(xs[a] + 0.75, yOf(hi[a] ?? s.avg[a] ?? 0));
            ctx.lineTo(xs[a] + 0.75, yOf(lo[a] ?? s.avg[a] ?? 0));
          }
          for (let i = b; i >= a; i--) {
            const v = lo[i] ?? s.avg[i] ?? 0;
            ctx.lineTo(xs[i] - (a === b && i === a ? 0.75 : 0), yOf(v));
          }
          ctx.closePath();
          ctx.fill();
        }
      }
      ctx.globalAlpha = pass.alpha;
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = pass.lineWidth;
      ctx.lineJoin = "round";
      const base = sk * n;
      for (const [a, b] of segments(s.avg)) {
        if (a === b) {
          ctx.beginPath();
          ctx.arc(xs[a], yOf(s.avg[a] as number), (1.25 * pass.lineWidth) / LINE_WIDTH, 0, Math.PI * 2);
          ctx.fill();
          continue;
        }
        let open = false;
        for (let i = a; i < b; i++) {
          // 只保留同一輪的成員; 剩下不到兩條時照常畫出.
          let mask = overlap ? overlap[base + i] & pass.mask : 0;
          if ((mask & (mask - 1)) === 0) {
            mask = 0;
          }
          if (mask === 0) {
            if (!open) {
              ctx.beginPath();
              ctx.moveTo(xs[i], yOf(s.avg[i] as number));
              open = true;
            }
            ctx.lineTo(xs[i + 1], yOf(s.avg[i + 1] as number));
            continue;
          }
          if (open) {
            ctx.stroke();
            open = false;
          }
          if ((mask & -mask) !== 1 << sk) {
            continue;
          }
          drawStripes(ctx, mask, colors, xs[i], yOf(s.avg[i] as number), xs[i + 1], yOf(s.avg[i + 1] as number), shiftIdx, shiftFrac);
          ctx.strokeStyle = color;
        }
        if (open) {
          ctx.stroke();
        }
      }
    });
  }
  ctx.globalAlpha = 1;

  // 時段標記畫在曲線之上; 寬度不足最小寬度時以該段的中點為中心加寬, 不超出繪圖區.
  if (marks && marks.runs.length > 0) {
    ctx.fillStyle = cssVar(canvas, marks.color);
    for (const [start, end] of marks.runs) {
      if (end < from || start > to) {
        continue;
      }
      let x0 = Math.max(0, xOf(start));
      let x1 = Math.min(width, xOf(end));
      if (x1 - x0 < MARK_MIN_WIDTH) {
        const mid = (xOf(start) + xOf(end)) / 2;
        x0 = Math.min(Math.max(0, mid - MARK_MIN_WIDTH / 2), Math.max(0, width - MARK_MIN_WIDTH));
        x1 = Math.min(width, x0 + MARK_MIN_WIDTH);
      }
      ctx.fillRect(x0, 0, x1 - x0, MARK_HEIGHT);
    }
  }
}

// nearestIndex 回傳最接近時刻 t 且有任一曲線有值的點, 距離超過 maxDist 時回傳 -1.
function nearestIndex(d: ChartData, series: ChartSeries[], t: number, maxDist: number): number {
  const n = d.times.length;
  if (n === 0) {
    return -1;
  }
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (pointTime(d, mid) < t) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  const has = (i: number) => series.some((s) => s.avg[i] !== null && s.avg[i] !== undefined);
  let best = -1;
  let bestDist = Infinity;
  for (let i = Math.max(0, lo - 4); i <= Math.min(n - 1, lo + 4); i++) {
    const dist = Math.abs(pointTime(d, i) - t);
    if (has(i) && dist < bestDist) {
      best = i;
      bestDist = dist;
    }
  }
  return bestDist <= maxDist ? best : -1;
}

// nearestCurves 回傳由曲線找名稱所凸顯的曲線, 以 series 序號的位元遮罩表示, 沒有時為 0. 先取第 i 點上
// 與滑鼠 (縱座標 y) 垂直距離最小的曲線, 距離以平均值的位置計算, 超過 HIGHLIGHT_PX 即為 0; 再加入
// 第 i 點左右兩個線段上與它重疊的曲線, 重疊依 overlapMasks 判定, 與輪流上色一致.
function nearestCurves(
  series: ChartSeries[],
  overlap: Uint16Array | null,
  n: number,
  i: number,
  y: number,
  yOf: (v: number) => number,
): number {
  if (series.length > MAX_OVERLAP_SERIES) {
    return 0;
  }
  let best = -1;
  let bestDist = Infinity;
  series.forEach((s, k) => {
    const v = s.avg[i];
    if (v === null || v === undefined) {
      return;
    }
    const dist = Math.abs(yOf(v) - y);
    if (dist < bestDist) {
      best = k;
      bestDist = dist;
    }
  });
  if (best < 0 || bestDist > HIGHLIGHT_PX) {
    return 0;
  }
  let mask = 1 << best;
  if (overlap) {
    if (i < n - 1) {
      mask |= overlap[best * n + i];
    }
    if (i > 0) {
      mask |= overlap[best * n + i - 1];
    }
  }
  return mask;
}

interface TimeTick {
  // t 為刻度的時刻 (Unix 微秒), x 為其於繪圖區的水平位置 (像素).
  t: number;
  x: number;
  label: string;
}

function formatDay(us: number): string {
  const d = new Date(us / 1000);
  return `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// timeTicks 回傳時間軸的刻度. 刻度落在依本機時間對齊的整齊時刻, 間隔取 TICK_STEPS 中使刻度
// 文字不互相重疊的最小者; 刻度隨顯示範圍移動, 同一刻度永遠代表同一時刻.
function timeTicks(from: number, to: number, width: number): TimeTick[] {
  const span = to - from;
  if (span <= 0 || width <= 0) {
    return [];
  }
  const step = TICK_STEPS.find((s) => {
    const chars = s >= 60 ? 5 : 8;
    return ((s * 1e6) / span) * width >= chars * TICK_CHAR + TICK_GAP;
  });
  if (step === undefined) {
    return [];
  }
  const fmt = step >= 86400 ? formatDay : step >= 60 ? formatClockShort : formatClock;
  const stepMs = step * 1000;
  const out: TimeTick[] = [];
  // 對齊以本機時間計算: 先加上時區偏移, 取整後再減回.
  const offsetOf = (ms: number) => -new Date(ms).getTimezoneOffset() * 60000;
  const fromMs = from / 1000;
  let local = Math.ceil((fromMs + offsetOf(fromMs)) / stepMs) * stepMs;
  for (let guard = 0; guard < 1000; guard++, local += stepMs) {
    const ms = local - offsetOf(local);
    const t = ms * 1000;
    if (t > to) {
      break;
    }
    out.push({ t, x: ((t - from) / span) * width, label: fmt(t) });
  }
  return out;
}

// ChartLegend 為曲線圖的圖例, 每項依序為曲線顏色, 刻度圖示 (只有換算曲線), 名稱與數值, 可移除的
// 曲線於數值右側另有 ✕ 按鍵. values 為各曲線 (以 key 為鍵) 的數值文字, null
// 為沒有數值, 此時以淡色顯示 naText; values 中沒有該鍵時不顯示數值, 例如數值已列於讀數的曲線.
// 數值的寬度依 widest 固定. 刻度圖示於右側刻度所屬的曲線 (scaleKey) 為實心, 其餘為空心; 空心圖示
// 為按鍵, 點選即以 onScale 回報該曲線, 滑鼠停留時提示 scaleTip. 圖例由呼叫端放置於繪圖區上方.
// 曲線的各項以 data-curve 標示曲線的 key, 供呼叫端判定滑鼠所在的項目以凸顯該曲線; extra 不是曲線, 不標示.
export const ChartLegend = memo(function ChartLegend({
  series,
  values,
  naText,
  extra,
  scaleKey,
  scaleTip,
  onScale,
}: {
  series: ChartSeries[];
  values: Record<string, string | null>;
  naText: string;
  extra?: ChartLegendExtra | null;
  scaleKey?: string | null;
  scaleTip?: string;
  onScale?: (key: string) => void;
}) {
  return (
    <div className="chart-legend">
      {series.map((s) => {
        const v = values[s.key] ?? null;
        return (
          <span key={s.key} className="chart-legend-item" data-curve={s.key}>
            <span className="chart-legend-swatch" style={{ background: `var(${s.color})` }} />
            {s.scale &&
              (s.key === scaleKey ? (
                <span className="chart-legend-scale-icon on" style={{ color: `var(${s.color})` }}>
                  <ScaleIcon filled />
                </span>
              ) : (
                <button
                  type="button"
                  className="chart-legend-scale-icon"
                  style={{ color: `var(${s.color})` }}
                  title={scaleTip}
                  aria-label={scaleTip ? `${s.label}: ${scaleTip}` : undefined}
                  onClick={() => onScale?.(s.key)}
                >
                  <ScaleIcon filled={false} />
                </button>
              ))}
            {s.label}
            {s.key in values && (
              <span
                className={v === null ? "chart-legend-value na" : "chart-legend-value"}
                style={s.widest ? { minWidth: `${s.widest.length}ch` } : undefined}
              >
                {v ?? naText}
              </span>
            )}
            {s.onRemove && (
              <button
                type="button"
                className="chart-legend-remove"
                aria-label={s.removeLabel}
                title={s.removeLabel}
                onClick={s.onRemove}
              >
                ✕
              </button>
            )}
          </span>
        );
      })}
      {extra && (
        <span key={extra.key} className="chart-legend-item">
          <span className="chart-legend-swatch chart-legend-mark" style={{ background: `var(${extra.color})` }} />
          {extra.label}
        </span>
      )}
    </div>
  );
});

// 曲線圖的高度由外層的版面決定, 繪圖區的寬與高皆隨外框改變而重繪.
function ChartImpl({
  from,
  to,
  data,
  series,
  ariaLabel,
  gapTitle,
  onWidth,
  hoverStore,
  cursorDate,
  pinned,
  onPin,
  edge,
  onZoom,
  marks,
  rightAxis,
  scaleKey,
  highlight,
}: ChartProps) {
  const boxRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const { width, height } = size;
  const [theme, setTheme] = useState(0);
  const [hover, setHover] = useState<Hover | null>(null);
  const pointer = useRef<number | null>(null);
  // pointerY 為滑鼠相對於繪圖區頂端的縱座標, 滑鼠不在本張圖上時為 null.
  const pointerY = useRef<number | null>(null);
  const edgeRef = useRef(edge);
  edgeRef.current = edge;
  const zoomRef = useRef(onZoom);
  zoomRef.current = onZoom;
  const widthRef = useRef(0);
  widthRef.current = width;
  const zone = useRef(0);
  const reported = useRef(false);
  const dwell = useRef<number | undefined>(undefined);
  const fromRef = useRef(from);
  fromRef.current = from;
  const toRef = useRef(to);
  toRef.current = to;
  const gesture = useRef<Gesture | null>(null);
  const skipClick = useRef(false);
  // held 為按住中的手勢種類, 未按住時為 null.
  const [held, setHeld] = useState<"pan" | "select" | null>(null);
  const [panning, setPanning] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [shift, setShift] = useState(false);
  const selRange = useRef<[number, number] | null>(null);
  const labelRef = useRef<HTMLDivElement>(null);
  const [labelWidth, setLabelWidth] = useState(0);
  const timeRef = useRef<HTMLSpanElement>(null);
  const [cursorW, setCursorW] = useState(0);
  // measureRef 為量測時刻標籤各部分寬度用的隱藏複本; fit 為時刻標籤列出的名稱數.
  const measureRef = useRef<HTMLSpanElement>(null);
  const [fit, setFit] = useState(0);
  const flinging = edge?.flinging ?? false;
  const hasEdge = edge !== undefined;
  const id = useId();
  const shared = useStore(hoverStore, (h) => h);
  const busy = panning || flinging || shared.panning || shared.select !== null;

  // 滑鼠所指的時刻寫入共用狀態; 離開時只清除自己寫入的.
  const publish = useCallback(
    (t: number | null) => {
      hoverStore.update((h) => (t === null ? (h.src === id ? { ...h, t: null, src: null } : h) : { ...h, t, src: id }));
    },
    [hoverStore, id],
  );

  // 本張曲線圖的平移同步至共用狀態, 卸載時清除自己寫入的狀態.
  useEffect(() => {
    if (!panning) {
      return;
    }
    hoverStore.update((h) => ({ ...h, panning: true }));
    return () => hoverStore.update((h) => ({ ...h, panning: false }));
  }, [panning, hoverStore]);
  useEffect(
    () => () => {
      hoverStore.update((h) => {
        const next = h.src === id ? { ...h, t: null, src: null } : h;
        return next.select?.src === id ? { ...next, select: null } : next;
      });
    },
    [hoverStore, id],
  );

  // 結束選取並清除共用的選取區.
  const endSelect = useCallback(() => {
    selRange.current = null;
    setSelecting(false);
    edgeRef.current?.onSelecting(false);
    hoverStore.update((h) => (h.select?.src === id ? { ...h, select: null } : h));
  }, [hoverStore, id]);

  // 清除邊緣區的停留計時, 並在已回報捲動時回報停止.
  const resetZone = useCallback(() => {
    window.clearTimeout(dwell.current);
    dwell.current = undefined;
    zone.current = 0;
    if (reported.current) {
      reported.current = false;
      edgeRef.current?.onEdge(0);
    }
  }, []);

  // 結束按住的手勢. commit 為真表示放開滑鼠: 平移依放開前的速度啟動慣性捲動, 選取以
  // 所選時段為新的顯示範圍. 取消, Esc, 失去焦點與失去 pointer capture 時兩者皆不進行.
  const finishGesture = useCallback(
    (commit: boolean) => {
      const g = gesture.current;
      gesture.current = null;
      if (!g || !g.captured) {
        return;
      }
      const el = boxRef.current;
      if (el && el.hasPointerCapture(g.pointerId)) {
        el.releasePointerCapture(g.pointerId);
      }
      setHeld(null);
      edgeRef.current?.onHold(false);
      if (g.select) {
        if (g.selecting) {
          const r = selRange.current;
          if (commit && r) {
            edgeRef.current?.onRange(r[0], r[1]);
          }
          endSelect();
        }
        return;
      }
      if (!g.panning) {
        return;
      }
      setPanning(false);
      if (!commit) {
        return;
      }
      const now = performance.now();
      const win = g.samples.filter((s) => now - s.t <= VELOCITY_WINDOW_MS);
      if (win.length < 2) {
        return;
      }
      const dt = (now - win[0].t) / 1000;
      const vx = (win[win.length - 1].x - win[0].x) / Math.max(dt, 0.001);
      if (Math.abs(vx) >= FLING_MIN_SPEED) {
        edgeRef.current?.onFling(vx, widthRef.current);
      }
    },
    [endSelect],
  );

  // 卸載與視窗失去焦點時停止邊緣捲動, 並結束按住的手勢.
  useEffect(() => {
    const onBlur = () => {
      resetZone();
      finishGesture(false);
    };
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("blur", onBlur);
      resetZone();
    };
  }, [resetZone, finishGesture]);

  // 選取進行中按 Esc 取消選取. 以擷取階段監聽並 preventDefault, 歷史畫面據此不清除固定
  // 時刻.
  useEffect(() => {
    if (!selecting) {
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        finishGesture(false);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [selecting, finishGesture]);

  // 追蹤 Shift 是否按住, 供游標樣式判斷可否平移 (歷史畫面).
  useEffect(() => {
    if (!hasEdge) {
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Shift") {
        setShift(e.type === "keydown");
      }
    };
    const onBlur = () => setShift(false);
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKey);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKey);
      window.removeEventListener("blur", onBlur);
    };
  }, [hasEdge]);

  // 滾輪與捏合. React 的 wheel 監聽為 passive, 無法 preventDefault, 故直接掛在元素上.
  // 按住 Ctrl (macOS 另可按住 ⌘) 的滾輪縮放, 不捲動; Chromium 核心的 WebView 亦以此形式
  // 送出觸控板捏合. 其餘只攔截橫向移動與 Shift 加滾輪 (歷史畫面), 純垂直滾動留給內容區.
  // macOS 的 WKWebView 可能改以 gesturestart, gesturechange, gestureend 送出捏合, 一併
  // 處理; 捏合進行中略過按住 Ctrl 的滾輪, 避免重複縮放.
  const hasZoom = onZoom !== undefined;
  useEffect(() => {
    const box = boxRef.current;
    if (!box || (!hasEdge && !hasZoom)) {
      return;
    }
    let pinch: number | null = null;
    const at = (clientX: number | undefined) => {
      const rect = box.getBoundingClientRect();
      const x = clientX === undefined ? (pointer.current ?? rect.width / 2) : clientX - rect.left;
      return Math.min(1, Math.max(0, x / Math.max(1, rect.width)));
    };
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || (isMac && e.metaKey)) {
        const zoom = zoomRef.current;
        if (!zoom) {
          return;
        }
        e.preventDefault();
        let d = e.deltaY;
        if (pinch !== null || d === 0) {
          return;
        }
        if (e.deltaMode === 1) {
          d *= WHEEL_LINE;
        } else if (e.deltaMode === 2) {
          d *= box.clientHeight;
        }
        zoom(Math.pow(ZOOM_WHEEL_FACTOR, d / ZOOM_WHEEL_UNIT), at(e.clientX));
        return;
      }
      const ed = edgeRef.current;
      if (!ed || (!ed.canLeft && !ed.canRight)) {
        return;
      }
      let d = e.deltaX;
      if (d === 0 && e.shiftKey) {
        d = e.deltaY;
      }
      if (d === 0) {
        return;
      }
      if (e.deltaMode === 1) {
        d *= WHEEL_LINE;
      } else if (e.deltaMode === 2) {
        d *= widthRef.current;
      }
      e.preventDefault();
      ed.onPan(d / Math.max(1, widthRef.current));
    };
    const onGestureStart = (e: Event) => {
      if (!zoomRef.current) {
        return;
      }
      e.preventDefault();
      pinch = (e as WebKitGesture).scale || 1;
    };
    const onGestureChange = (e: Event) => {
      const zoom = zoomRef.current;
      if (!zoom || pinch === null) {
        return;
      }
      e.preventDefault();
      const g = e as WebKitGesture;
      if (g.scale > 0) {
        zoom(pinch / g.scale, at(g.clientX));
        pinch = g.scale;
      }
    };
    const onGestureEnd = (e: Event) => {
      if (pinch !== null) {
        e.preventDefault();
        pinch = null;
      }
    };
    box.addEventListener("wheel", onWheel, { passive: false });
    box.addEventListener("gesturestart", onGestureStart);
    box.addEventListener("gesturechange", onGestureChange);
    box.addEventListener("gestureend", onGestureEnd);
    return () => {
      box.removeEventListener("wheel", onWheel);
      box.removeEventListener("gesturestart", onGestureStart);
      box.removeEventListener("gesturechange", onGestureChange);
      box.removeEventListener("gestureend", onGestureEnd);
    };
  }, [hasEdge, hasZoom]);

  // sizeRef 為最後一次交給 setSize 的值. 量得的大小與它比較, 而不在更新函數內與佇列中的
  // 狀態比較: 佇列中可能留有尚未處理的更新, 更新函數收到的舊狀態因而可能不是畫面上的值,
  // 比較結果永遠不同, 每次量測都產生新的狀態而無限重繪.
  const sizeRef = useRef(size);
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) {
      return;
    }
    const measure = () => {
      const w = Math.floor(box.clientWidth);
      const h = Math.floor(box.clientHeight);
      const old = sizeRef.current;
      if (old.width !== w || old.height !== h) {
        sizeRef.current = { width: w, height: h };
        setSize(sizeRef.current);
      }
    };
    const ro = new ResizeObserver(measure);
    ro.observe(box);
    measure();
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (width > 0) {
      onWidth?.(width);
    }
  }, [width, onWidth]);

  useEffect(() => onThemeChange(() => setTheme((n) => n + 1)), []);

  const lineWidth = useLineWidth();

  // 重疊判定供繪製與由曲線找名稱共用, 兩者因此一致.
  const overlap = useMemo(
    () =>
      data && height > 0 ? overlapMasks(series, data.times.length, new Set(data.breaks), yScale(height, lineWidth), lineWidth) : null,
    [data, series, height, lineWidth],
  );

  // 由名稱找曲線時, 該曲線在本張圖且有畫出 (顯示範圍內有值) 才凸顯.
  const nameMask = useMemo(() => {
    if (!highlight || series.length > MAX_OVERLAP_SERIES) {
      return 0;
    }
    const k = series.findIndex((s) => s.key === highlight);
    return k >= 0 && series[k].avg.some((v) => v !== null && v !== undefined) ? 1 << k : 0;
  }, [highlight, series]);

  // own 為真表示滑鼠在本張曲線圖上: 該處為無資料時段時顯示說明框. 其餘曲線圖只在該時刻有
  // 取樣點時畫游標與時刻標籤.
  const describe = useCallback(
    (x: number, own: boolean): Hover | null => {
      if (width <= 0) {
        return null;
      }
      const span = Math.max(1, to - from);
      const t = from + (x / width) * span;
      if (data) {
        const gap = data.gaps.find((g) => t >= g.start && t <= g.end);
        if (gap) {
          return own ? { x, t: null, gap, i: -1, y: pointerY.current } : null;
        }
        const i = nearestIndex(data, series, t, (span / width) * CURSOR_SNAP_PX);
        if (i >= 0) {
          const pt = pointTime(data, i);
          return { x: ((pt - from) / span) * width, t: pt, gap: null, i, y: own ? pointerY.current : null };
        }
      }
      return null;
    },
    [data, series, from, to, width],
  );

  // 資料更新時, 滑鼠仍停在圖上則以新資料重算游標.
  useEffect(() => {
    if (pointer.current !== null) {
      setHover(describe(pointer.current, true));
    }
  }, [describe]);

  // 滑鼠在其他曲線圖上時, 依共用的時刻重算本張圖的游標與時刻標籤.
  const remoteT = shared.src !== id ? shared.t : null;
  const remote = useMemo((): Hover | null => {
    if (remoteT === null || width <= 0) {
      return null;
    }
    return describe(((remoteT - from) / Math.max(1, to - from)) * width, false);
  }, [remoteT, describe, from, to, width]);

  // 捲動使顯示範圍移動時, 游標不動而所指的時刻改變, 須重新回報.
  useEffect(() => {
    if (pointer.current !== null && width > 0) {
      publish(from + (pointer.current / width) * (to - from));
    }
    // 只在顯示範圍改變時回報.
  }, [from, to]);

  // 依游標位置判斷是否進入或離開邊緣區. 按住與慣性捲動期間不判斷.
  const checkZone = useCallback(
    (x: number) => {
      const z = x <= EDGE_ZONE ? -1 : x >= widthRef.current - EDGE_ZONE ? 1 : 0;
      if (z !== zone.current) {
        resetZone();
        zone.current = z;
        if (z !== 0) {
          dwell.current = window.setTimeout(() => {
            dwell.current = undefined;
            reported.current = true;
            edgeRef.current?.onEdge(z);
          }, EDGE_DWELL_MS);
        }
      }
    },
    [resetZone],
  );

  // 按住與慣性捲動結束後, 游標仍在邊緣區則重新計時.
  useEffect(() => {
    if (hasEdge && held === null && !flinging && pointer.current !== null) {
      checkZone(pointer.current);
    }
  }, [hasEdge, held, flinging, checkZone]);

  const onMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.min(Math.max(0, e.clientX - rect.left), rect.width);
    pointer.current = x;
    pointerY.current = e.clientY - rect.top - e.currentTarget.clientTop;
    if (edge) {
      setShift(e.shiftKey);
    }
    if (edge && !gesture.current?.captured && !edge.flinging) {
      checkZone(x);
    }
    setHover(describe(x, true));
    publish(from + (x / Math.max(1, width)) * (to - from));
  };
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!edge || e.button !== 0) {
      return;
    }
    const stopped = edge.onStop();
    skipClick.current = stopped;
    const select = !e.shiftKey;
    const pannable = !select && edge.scrollable;
    const captured = select || pannable;
    const rect = e.currentTarget.getBoundingClientRect();
    gesture.current = {
      pointerId: e.pointerId,
      x0: e.clientX,
      y0: e.clientY,
      px0: Math.min(Math.max(0, e.clientX - rect.left), rect.width),
      from0: from,
      span0: Math.max(1, to - from),
      select,
      captured,
      pannable,
      panning: false,
      selecting: false,
      samples: [{ t: performance.now(), x: e.clientX }],
    };
    if (captured) {
      e.currentTarget.setPointerCapture(e.pointerId);
      resetZone();
      setHeld(select ? "select" : "pan");
      edge.onHold(true);
    }
  };
  // updateSelect 依游標的水平位置更新選取區; 位置限制於繪圖區內, 上下位置不影響.
  const updateSelect = (g: Gesture, clientX: number) => {
    const ed = edgeRef.current;
    const box = boxRef.current;
    if (!ed || !box) {
      return;
    }
    const rect = box.getBoundingClientRect();
    const x = Math.min(Math.max(0, clientX - rect.left), rect.width);
    const w = Math.max(1, widthRef.current);
    const a = g.from0 + (g.px0 / w) * g.span0;
    const b = g.from0 + (x / w) * g.span0;
    const [s, t] = ed.fitRange(Math.min(a, b), Math.max(a, b));
    selRange.current = [s, t];
    hoverStore.update((h) => ({ ...h, select: { from: s, to: t, src: id } }));
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const g = gesture.current;
    if (!g) {
      return;
    }
    const now = performance.now();
    g.samples.push({ t: now, x: e.clientX });
    while (g.samples.length > 2 && now - g.samples[0].t > 2 * VELOCITY_WINDOW_MS) {
      g.samples.shift();
    }
    if (g.select) {
      if (!g.selecting && Math.abs(e.clientX - g.x0) > DRAG_THRESHOLD) {
        g.selecting = true;
        skipClick.current = true;
        setSelecting(true);
        edgeRef.current?.onSelecting(true);
      }
      if (g.selecting) {
        updateSelect(g, e.clientX);
      }
      return;
    }
    if (!g.panning && Math.hypot(e.clientX - g.x0, e.clientY - g.y0) > DRAG_THRESHOLD) {
      skipClick.current = true;
      if (g.pannable) {
        g.panning = true;
        setPanning(true);
      }
    }
    if (g.panning) {
      edgeRef.current?.onDrag(g.from0 - ((e.clientX - g.x0) / Math.max(1, widthRef.current)) * g.span0);
    }
  };
  const onPointerUp = () => finishGesture(true);
  const onPointerCancel = () => finishGesture(false);
  const onClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (skipClick.current) {
      skipClick.current = false;
      return;
    }
    if (!onPin) {
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.min(Math.max(0, e.clientX - rect.left), rect.width);
    onPin(from + (x / Math.max(1, width)) * (to - from));
  };
  const onLeave = () => {
    resetZone();
    pointer.current = null;
    pointerY.current = null;
    setHover(null);
    publish(null);
  };

  const pinX =
    pinned !== null && pinned !== undefined && width > 0 && pinned >= from && pinned <= to
      ? ((pinned - from) / Math.max(1, to - from)) * width
      : null;
  const shown = hover ?? remote;

  // 選取區為所有曲線圖共用的時段; 正在拖曳的曲線圖另於選取區上方顯示起訖時刻與長度的標籤,
  // 以選取區中央為準, 限制於繪圖區內.
  const sel = shared.select;
  const selX0 = sel && width > 0 ? Math.max(0, ((sel.from - from) / Math.max(1, to - from)) * width) : null;
  const selX1 = sel && width > 0 ? Math.min(width, ((sel.to - from) / Math.max(1, to - from)) * width) : null;
  const selLabel = sel && sel.src === id && edge ? edge.rangeLabel(sel.from, sel.to) : null;
  useLayoutEffect(() => {
    const w = labelRef.current?.offsetWidth ?? 0;
    setLabelWidth((old) => (old === w ? old : w));
  }, [selLabel, width]);
  const labelLeft =
    selX0 !== null && selX1 !== null
      ? Math.min(Math.max(0, (selX0 + selX1) / 2 - labelWidth / 2), Math.max(0, width - labelWidth))
      : 0;
  let plotClass = "chart-plot";
  if (panning) {
    plotClass = "chart-plot panning";
  } else if (held === "pan" || (held === null && edge && shift && edge.scrollable)) {
    plotClass = "chart-plot pannable";
  } else if (edge) {
    plotClass = "chart-plot selectable";
  }
  const gap = !busy && shown?.gap ? shown.gap : null;
  const tipLeft = gap && shown && shown.x <= width * 0.62 ? shown.x + 8 : undefined;
  const tipRight = gap && shown && shown.x > width * 0.62 ? width - shown.x + 8 : undefined;

  // 滑鼠在本張圖上時凸顯滑鼠所指的曲線, 否則凸顯滑鼠所在的圖例項或讀數名稱所對應的曲線. 平移, 慣性
  // 捲動與選取期間不凸顯, 與游標相同.
  const pointed = useMemo(
    () =>
      !busy && hover && hover.i >= 0 && hover.y !== null && data && height > 0
        ? nearestCurves(series, overlap, data.times.length, hover.i, hover.y, yScale(height, lineWidth))
        : 0,
    [busy, hover, data, series, overlap, height, lineWidth],
  );
  const hl = busy ? 0 : hover ? pointed : nameMask;
  useEffect(() => {
    const c = canvasRef.current;
    if (c && width > 0 && height > 0) {
      draw(c, width, height, from, to, data, series, marks, overlap, hl, lineWidth);
    }
  }, [width, height, from, to, data, series, marks, theme, overlap, hl, lineWidth]);

  // 游標下方的時刻標籤位於時間軸上, 以游標為中心, 限制於繪圖區內; 與其重疊的刻度文字不顯示.
  // 滑鼠所指的曲線依所畫曲線的順序列於時刻之後, 列到放得下為止, 其餘以 "+N" 表示條數; 至少列出一個
  // 名稱, 連第一個名稱加 "+N" 都放不下時該名稱以省略號截斷. 寬度取實際繪出的寬度, 最寬為繪圖區的
  // 寬度; 與刻度文字的重疊判斷使用同一個寬度.
  const cursorT = !busy && shown && shown.t !== null ? shown.t : null;
  const cursorText = cursorT === null ? null : cursorDate ? `${formatDay(cursorT)} ${formatClock(cursorT)}` : formatClock(cursorT);
  const named = cursorT === null || pointed === 0 ? [] : series.filter((_, k) => pointed & (1 << k));
  // 名稱有兩個以上時, 以隱藏複本量出每個名稱的右緣與 "+N" 的寬度, 取放得下的最多名稱數. "+N" 以可能的
  // 最大 N 量測, 位數只會較少.
  useLayoutEffect(() => {
    const el = measureRef.current;
    if (!el) {
      return;
    }
    const kids = [...el.children] as HTMLElement[];
    const names = kids.slice(1, -1);
    const box = el.getBoundingClientRect();
    const plus = kids[kids.length - 1].getBoundingClientRect();
    const right = (k: number) => names[k - 1].getBoundingClientRect().right;
    const padR = box.right - plus.right;
    const plusW = plus.right - right(names.length);
    const ends = (k: number) => right(k) - box.left + padR;
    let k = names.length;
    if (ends(k) > width) {
      k = names.length - 1;
      while (k > 1 && ends(k) + plusW > width) {
        k--;
      }
    }
    setFit((old) => (old === k ? old : k));
  }, [cursorText, pointed, series, width]);
  const listed = named.length < 2 ? named : named.slice(0, Math.max(1, Math.min(fit, named.length)));
  const rest = named.length - listed.length;
  useLayoutEffect(() => {
    const w = timeRef.current?.offsetWidth ?? 0;
    setCursorW((old) => (old === w ? old : w));
  }, [cursorText, pointed, series, width, fit]);
  const cursorLeft = shown && cursorText !== null ? Math.min(Math.max(0, shown.x - cursorW / 2), Math.max(0, width - cursorW)) : 0;
  const ticks = timeTicks(from, to, width).filter((tick) => {
    const half = (tick.label.length * TICK_CHAR) / 2;
    if (tick.x - half < 0 || tick.x + half > width) {
      return false;
    }
    return cursorText === null || tick.x + half + 2 < cursorLeft || tick.x - half - 2 > cursorLeft + cursorW;
  });

  // 右側刻度標示所屬換算曲線的 0, 滿刻度的一半與滿刻度, 單位列於刻度欄下方與時間軸同一列, 皆以
  // 該曲線的顏色顯示.
  const scaleSeries = scaleKey ? series.find((s) => s.key === scaleKey && s.scale) : undefined;

  return (
    <div className={rightAxis ? "chart" : "chart no-right"}>
      <div className="chart-yaxis">
        <span>100</span>
        <span>50</span>
        <span>0</span>
      </div>
      <div
        className={plotClass}
        ref={boxRef}
        onMouseMove={onMove}
        onMouseLeave={onLeave}
        onClick={onClick}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onLostPointerCapture={onPointerCancel}
      >
        <canvas ref={canvasRef} role="img" aria-label={ariaLabel} />
        {pinX !== null && <div className="chart-pin" style={{ left: pinX }} />}
        {edge?.canLeft && (
          <div className="chart-edge chart-edge-left" aria-hidden="true">
            <span className={edge.active < 0 ? "chart-edge-arrow active" : "chart-edge-arrow"}>‹</span>
          </div>
        )}
        {edge?.canRight && (
          <div className="chart-edge chart-edge-right" aria-hidden="true">
            <span className={edge.active > 0 ? "chart-edge-arrow active" : "chart-edge-arrow"}>›</span>
          </div>
        )}
        {selX0 !== null && selX1 !== null && selX1 > selX0 && (
          <div className="chart-select" style={{ left: selX0, width: selX1 - selX0 }} />
        )}
        {selLabel !== null && (
          <div className="chart-select-label" ref={labelRef} style={{ left: labelLeft }}>
            {selLabel}
          </div>
        )}
        {cursorT !== null && shown && <div className="chart-cursor" style={{ left: shown.x }} />}
        {gap && (
          <div className="chart-tip" style={{ left: tipLeft, right: tipRight }}>
            <div className="chart-tip-head">{gap.title ?? gapTitle(formatClock(gap.start), formatClock(gap.end))}</div>
            <div>{gap.detail}</div>
          </div>
        )}
      </div>
      {rightAxis && (
        <div className="chart-yaxis-right" style={scaleSeries ? { color: `var(${scaleSeries.color})` } : undefined}>
          {scaleSeries?.scale && (
            <>
              <span>{scaleSeries.scale[2]}</span>
              <span>{scaleSeries.scale[1]}</span>
              <span>{scaleSeries.scale[0]}</span>
            </>
          )}
        </div>
      )}
      <div className="chart-xaxis">
        {ticks.map((tick) => (
          <span key={tick.t} style={{ left: tick.x }}>
            {tick.label}
          </span>
        ))}
        {cursorText !== null && (
          <span className="chart-time" ref={timeRef} style={{ left: cursorLeft, maxWidth: width }}>
            <span className="chart-time-clock">
              {hasEdge && <PinIcon size={10} />}
              {cursorText}
            </span>
            {listed.map((s) => (
              <span key={s.key} className="chart-time-curve">
                <span className="chart-time-swatch" style={{ background: `var(${s.color})` }} />
                <span className="chart-time-name">{s.label}</span>
              </span>
            ))}
            {rest > 0 && <span className="chart-time-more">+{rest}</span>}
          </span>
        )}
        {cursorText !== null && named.length >= 2 && (
          <div className="chart-time-measure" aria-hidden="true">
            <span className="chart-time" ref={measureRef}>
              <span className="chart-time-clock">
              {hasEdge && <PinIcon size={10} />}
              {cursorText}
            </span>
              {named.map((s) => (
                <span key={s.key} className="chart-time-curve">
                  <span className="chart-time-swatch" />
                  <span className="chart-time-name">{s.label}</span>
                </span>
              ))}
              <span className="chart-time-more">+{named.length - 1}</span>
            </span>
          </div>
        )}
      </div>
      {rightAxis && (
        <div className="chart-yaxis-unit" style={scaleSeries ? { color: `var(${scaleSeries.color})` } : undefined}>
          {scaleSeries?.scaleUnit}
        </div>
      )}
    </div>
  );
}

export const Chart = memo(ChartImpl);
