// 匯出圖片: 把歷史畫面裝置區目前的樣子組成一張 PNG. 做法為取畫面上各裝置小卡的版面, 文字與曲線圖
// 的 canvas, 重新排在離屏的 canvas 上 (見 domPaint.ts), 因此圖片與畫面一致, 且不含操作元件, 顯示範圍
// 指示器與滑鼠游標. 曲線圖的 canvas 為畫面已繪好者, 由畫面上的狀態決定畫出的內容, 匯出時滑鼠不在曲線圖上,
// 因此沒有懸停凸顯. 讀數關閉時, 小卡只留標題列, 圖例與曲線圖, 其餘部分上移, 小卡的高度隨之縮短.
import { drawChart, lastDrawArgs } from "../chart/Chart";
import { paintBox, paintTree, type Skip } from "./domPaint";

// 圖片的像素密度, 為畫面的 2 倍.
export const IMAGE_SCALE = 2;

// 標題列與裝置區之間的距離, 標題列的高度 (CSS 像素).
const TITLE_HEIGHT = 22;
const TITLE_GAP = 10;
// 標題列的上方留白同小卡之間的間距; 左緣與小卡的內容對齊 (外框加內距).
const TITLE_TOP = 10;
const TITLE_INSET = 15;

// ImageTitle 為圖片頂端的標題列, 各項依序排列, 空字串者不畫.
export interface ImageTitle {
  host: string;
  address: string;
  range: string;
  description: string;
}

export interface ImageOptions {
  title: ImageTitle;
  readouts: boolean;
}

// 匯出時不畫的元素: 操作元件, 游標與選取, 顯示範圍指示器, 時刻標籤與卡片標題列中的控制項.
const skipSelector = [
  ".dev-grip",
  ".dev-hide",
  ".card-max",
  ".history-title",
  ".pin-tag",
  ".chart-cursor",
  ".chart-select",
  ".chart-select-label",
  ".chart-tip",
  ".chart-time",
  ".chart-time-measure",
  ".range-btn",
  ".range-track",
  ".dev-head button",
  ".chart-legend button",
  ".chart-legend-scale-icon:not(.on)",
].join(",");

const skip: Skip = (el) => {
  if (el.matches(skipSelector)) {
    return true;
  }
  const parent = el.parentElement;
  return !!parent?.classList.contains("card-zoom-time") && !el.classList.contains("dev-head-readout");
};

// colors 為讀取色彩變數的元素, 即畫面外的淺色容器; 讀取的是該元素的計算值, 不受目前外觀影響.
let colors: Element = document.documentElement;

function cssVar(name: string): string {
  return getComputedStyle(colors).getPropertyValue(name).trim();
}

function px(v: string): number {
  return parseFloat(v) || 0;
}

// rel 回傳 el 相對於 base 左上角的矩形.
function rel(el: Element, base: DOMRect): DOMRect {
  const r = el.getBoundingClientRect();
  return new DOMRect(r.left - base.left, r.top - base.top, r.width, r.height);
}

// drawTitle 畫標題列, 回傳其佔用的高度 (含與裝置區的距離), 沒有內容時為 0. 各項之間以間隔隔開, 放不下時
// 描述以省略號截斷.
function drawTitle(ctx: CanvasRenderingContext2D, title: ImageTitle, width: number): number {
  const items: { text: string; font: string; color: string }[] = [];
  const sans = cssVar("--font-sans");
  const mono = cssVar("--font-mono");
  if (title.host) {
    items.push({ text: title.host, font: `600 14px ${sans}`, color: cssVar("--text") });
  }
  if (title.address) {
    items.push({ text: title.address, font: `400 12px ${mono}`, color: cssVar("--text-2") });
  }
  if (title.range) {
    items.push({ text: title.range, font: `400 12px ${mono}`, color: cssVar("--text-2") });
  }
  if (title.description) {
    items.push({ text: title.description, font: `400 12px ${mono}`, color: cssVar("--text-2") });
  }
  if (items.length === 0) {
    return 0;
  }
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  let x = TITLE_INSET;
  const y = TITLE_TOP + TITLE_HEIGHT / 2;
  items.forEach((it, i) => {
    ctx.font = it.font;
    ctx.fillStyle = it.color;
    let text = it.text;
    const room = width - TITLE_INSET - x;
    if (i === items.length - 1 && ctx.measureText(text).width > room) {
      const dots = "\u2026";
      while (text.length > 1 && ctx.measureText(text + dots).width > room) {
        text = text.slice(0, -1);
      }
      text += dots;
    }
    ctx.fillText(text, x, y);
    x += ctx.measureText(text).width + 12;
  });
  return TITLE_TOP + TITLE_HEIGHT + TITLE_GAP;
}

// CardParts 為一張裝置小卡於畫面上的各部分, 位置相對於裝置區的左上角 (CSS 像素).
interface CardParts {
  card: HTMLElement;
  box: DOMRect;
  head: HTMLElement;
  readouts: HTMLElement | null;
  legend: HTMLElement | null;
  chart: HTMLElement;
  rect: { head: DOMRect; readouts: DOMRect | null; legend: DOMRect | null; chart: DOMRect; top: DOMRect };
  // plotTop 為繪圖區的頂端; 其與曲線圖頂端之差為顯示範圍指示器所佔的一列 (匯出時去掉).
  plotTop: number;
}

function partsOf(card: HTMLElement, base: DOMRect): CardParts | null {
  const top = card.querySelector<HTMLElement>(":scope > .dev-top");
  const head = top?.querySelector<HTMLElement>(":scope > .dev-head");
  const chart = card.querySelector<HTMLElement>(":scope > .dev-chart");
  if (!top || !head || !chart) {
    return null;
  }
  const readouts = top.querySelector<HTMLElement>(":scope > .dev-readouts");
  const legend = top.querySelector<HTMLElement>(":scope > .chart-legend");
  const plot = chart.querySelector<HTMLElement>(".chart-plot");
  return {
    card,
    box: rel(card, base),
    head,
    readouts,
    legend,
    chart,
    rect: {
      head: rel(head, base),
      readouts: readouts ? rel(readouts, base) : null,
      legend: legend ? rel(legend, base) : null,
      chart: rel(chart, base),
      top: rel(top, base),
    },
    plotTop: plot ? rel(plot, base).top : rel(chart, base).top,
  };
}

// 小卡內各部分的尺寸. headOffset 為標題列頂端與小卡頂端之距 (外框與上內距), gap 為上段與曲線圖之距,
// chartHeight 為去掉顯示範圍指示器後的曲線圖高度, below 為曲線圖底端與小卡底端之距.
function metrics(c: CardParts) {
  return {
    headOffset: c.rect.head.top - c.box.top,
    gap: c.rect.chart.top - (c.rect.top.top + c.rect.top.height),
    chartHeight: c.rect.chart.height - (c.plotTop - c.rect.chart.top),
    below: c.box.top + c.box.height - (c.rect.chart.top + c.rect.chart.height),
  };
}

// renderDeviceArea 把裝置區 area 目前的樣子畫成一張 canvas. area 內的各 .dev-card 即要畫出的小卡 (卡片
// 放大時只有一張). 版面為: 標題列 (有內容時), 其下為各列小卡, 每列的小卡等高, 列距與小卡間距同畫面.
export async function renderDeviceArea(source: HTMLElement, opts: ImageOptions): Promise<HTMLCanvasElement> {
  // 在畫面外建立一份不顯示的裝置區複本, 使用淺色配色 (.force-light), 寬度與畫面上的相同, 版面因此相同.
  // 曲線圖的 canvas 於複本中以記下的參數重畫, 顏色取自複本的計算值; 畫面上的裝置區不受影響.
  const box = source.getBoundingClientRect();
  const stage = document.createElement("div");
  stage.className = "force-light export-stage";
  stage.setAttribute("aria-hidden", "true");
  stage.style.width = `${box.width}px`;
  stage.style.height = `${box.height}px`;
  const area = source.cloneNode(true) as HTMLElement;
  // 複本中不畫的元素直接移除, 版面隨之自然重排 (例如放大的小卡標題列去掉來源標示後, 其餘靠左).
  area.querySelectorAll(skipSelector).forEach((el) => el.remove());
  area.querySelectorAll(".card-zoom-time > :not(.dev-head-readout)").forEach((el) => el.remove());
  stage.appendChild(area);
  document.body.appendChild(stage);
  colors = stage;
  try {
    const from = source.querySelectorAll<HTMLCanvasElement>(".chart-plot canvas");
    area.querySelectorAll<HTMLCanvasElement>(".chart-plot canvas").forEach((c, i) => {
      const a = from[i] ? lastDrawArgs(from[i]) : undefined;
      if (a) {
        drawChart(c, a.width, a.height, a.from, a.to, a.data, a.series, a.marks, a.overlap, 0, a.lineWidth);
      }
    });
    await document.fonts.ready;
    await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
    return await compose(area, opts);
  } finally {
    colors = document.documentElement;
    stage.remove();
  }
}

async function compose(area: HTMLElement, opts: ImageOptions): Promise<HTMLCanvasElement> {
  const base = area.getBoundingClientRect();
  const width = Math.round(base.width);
  const cards = [...area.querySelectorAll<HTMLElement>(".dev-card")].map((c) => partsOf(c, base)).filter((c): c is CardParts => c !== null);

  // 同一列的小卡有相同的頂端; 列依頂端的先後排列.
  const rows: CardParts[][] = [];
  for (const c of cards) {
    const row = rows.find((r) => Math.abs(r[0].box.top - c.box.top) < 2);
    if (row) {
      row.push(c);
    } else {
      rows.push([c]);
    }
  }
  rows.sort((a, b) => a[0].box.top - b[0].box.top);

  // 上段 (標題列, 讀數, 圖例) 的間距取自畫面; 所有小卡的上段等高, 取各小卡所需高度的最大者.
  const topGap = cards[0] ? px(getComputedStyle(cards[0].head.parentElement as Element).rowGap) : 8;
  const topHeight = (c: CardParts) => {
    const hs = [c.rect.head.height];
    if (opts.readouts && c.rect.readouts) {
      hs.push(c.rect.readouts.height);
    }
    if (c.rect.legend) {
      hs.push(c.rect.legend.height);
    }
    return hs.reduce((a, b) => a + b, 0) + topGap * (hs.length - 1);
  };
  const topMax = Math.max(0, ...cards.map(topHeight));
  const heightOf = (c: CardParts) => {
    const m = metrics(c);
    return m.headOffset + topMax + m.gap + m.chartHeight + m.below;
  };

  // 各小卡於圖片裝置區內的頂端與高度; 列與列的距離同畫面.
  const place = new Map<CardParts, { y: number; h: number }>();
  let y = 0;
  rows.forEach((row, i) => {
    const h = Math.max(...row.map(heightOf));
    for (const c of row) {
      place.set(c, { y, h });
    }
    const next = rows[i + 1];
    y += h + (next ? next[0].box.top - (row[0].box.top + row[0].box.height) : 0);
  });

  const canvas = document.createElement("canvas");
  const measure = document.createElement("canvas").getContext("2d");
  const ctx = canvas.getContext("2d");
  if (!ctx || !measure) {
    throw new Error("canvas is not available");
  }
  const titleH = drawTitle(measure, opts.title, width);
  const height = Math.max(1, Math.ceil(titleH + y));
  canvas.width = width * IMAGE_SCALE;
  canvas.height = height * IMAGE_SCALE;
  ctx.scale(IMAGE_SCALE, IMAGE_SCALE);
  ctx.fillStyle = cssVar("--bg");
  ctx.fillRect(0, 0, width, height);
  drawTitle(ctx, opts.title, width);

  for (const c of cards) {
    const at = place.get(c);
    if (!at) {
      continue;
    }
    const m = metrics(c);
    const top = titleH + at.y;
    paintBox(ctx, c.card, c.box.left, top, c.box.width, at.h);
    // 畫面座標換算為圖片座標: 元素於區域內的位置 r (相對於裝置區) 移至 target.
    const paint = (el: Element, r: DOMRect, target: number) =>
      paintTree({ ctx, dx: -base.left, dy: target - r.top - base.top, skip }, el);
    let cursor = top + m.headOffset;
    const pieces: [HTMLElement, DOMRect][] = [[c.head, c.rect.head]];
    if (opts.readouts && c.readouts && c.rect.readouts) {
      pieces.push([c.readouts, c.rect.readouts]);
    }
    if (c.legend && c.rect.legend) {
      pieces.push([c.legend, c.rect.legend]);
    }
    for (const [el, r] of pieces) {
      await paint(el, r, cursor);
      cursor += r.height + topGap;
    }
    // 曲線圖去掉最上面的顯示範圍指示器一列, 繪圖區的頂端接在上段之後.
    await paint(c.chart, new DOMRect(0, c.plotTop, 0, 0), top + m.headOffset + topMax + m.gap);
  }
  return canvas;
}

// toPNG 回傳 canvas 的 PNG, 為不含前綴的 base64.
export function toPNG(canvas: HTMLCanvasElement): string {
  return canvas.toDataURL("image/png").replace(/^data:image\/png;base64,/, "");
}

// imageFileName 回傳預設檔名 <主機名稱>-<YYYYMMDD-HHMMSS>.png, 時刻為顯示範圍的開始時刻; 主機名稱中
// 不可用於檔名的字元換成 _.
export function imageFileName(host: string, fromUs: number): string {
  const d = new Date(fromUs / 1000);
  const p2 = (n: number) => (n < 10 ? `0${n}` : String(n));
  const stamp = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;
  // eslint-disable-next-line no-control-regex
  const safe = host.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").trim() || "recording";
  return `${safe}-${stamp}.png`;
}
