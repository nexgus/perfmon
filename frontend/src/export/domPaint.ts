// 把畫面上一段 DOM 子樹畫到 canvas, 供匯出圖片使用. 位置, 大小與文字內容取自畫面上實際的版面
// (getBoundingClientRect 與 Range), 顏色與字型取自 getComputedStyle, 因此匯出的圖片與畫面一致,
// 不另行重做一份版面. 支援的範圍只限於裝置小卡用到者: 單色底與框線, 圓角, 文字 (含省略號), canvas,
// SVG 圖示與固定時刻的虛線; 不處理漸層 (虛線除外), 陰影與 CSS 變形以外的效果.

// Skip 回報子樹中的某個元素是否不畫 (連同其子孫).
export type Skip = (el: Element) => boolean;

export interface Paint {
  ctx: CanvasRenderingContext2D;
  // dx 與 dy 為畫面座標換算為圖片座標的位移 (CSS 像素), 縮放由 ctx 的轉換處理.
  dx: number;
  dy: number;
  skip: Skip;
}

function px(v: string): number {
  return parseFloat(v) || 0;
}

// radii 回傳四個角的圓角半徑, 依左上, 右上, 右下, 左下; 百分比以較短邊計.
function radii(cs: CSSStyleDeclaration, w: number, h: number): [number, number, number, number] {
  const one = (v: string) => {
    const first = v.split(" ")[0];
    const r = first.endsWith("%") ? (parseFloat(first) * Math.min(w, h)) / 100 : px(first);
    return Math.max(0, Math.min(r, Math.min(w, h) / 2));
  };
  return [one(cs.borderTopLeftRadius), one(cs.borderTopRightRadius), one(cs.borderBottomRightRadius), one(cs.borderBottomLeftRadius)];
}

function roundPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: [number, number, number, number]): void {
  ctx.beginPath();
  ctx.moveTo(x + r[0], y);
  ctx.lineTo(x + w - r[1], y);
  ctx.arcTo(x + w, y, x + w, y + r[1], r[1]);
  ctx.lineTo(x + w, y + h - r[2]);
  ctx.arcTo(x + w, y + h, x + w - r[2], y + h, r[2]);
  ctx.lineTo(x + r[3], y + h);
  ctx.arcTo(x, y + h, x, y + h - r[3], r[3]);
  ctx.lineTo(x, y + r[0]);
  ctx.arcTo(x, y, x + r[0], y, r[0]);
  ctx.closePath();
}

function transparent(color: string): boolean {
  return color === "transparent" || color === "rgba(0, 0, 0, 0)";
}

// paintBox 於 (x, y, w, h) 畫元素 el 本身的底色與框線.
export function paintBox(ctx: CanvasRenderingContext2D, el: Element, x: number, y: number, w: number, h: number): void {
  const cs = getComputedStyle(el);
  const r = radii(cs, w, h);
  if (!transparent(cs.backgroundColor)) {
    ctx.fillStyle = cs.backgroundColor;
    roundPath(ctx, x, y, w, h, r);
    ctx.fill();
  }
  const bw = [px(cs.borderTopWidth), px(cs.borderRightWidth), px(cs.borderBottomWidth), px(cs.borderLeftWidth)];
  if (bw.every((v) => v === 0)) {
    return;
  }
  if (bw.every((v) => v === bw[0]) && cs.borderTopStyle !== "none") {
    const half = bw[0] / 2;
    ctx.strokeStyle = cs.borderTopColor;
    ctx.lineWidth = bw[0];
    roundPath(ctx, x + half, y + half, w - bw[0], h - bw[0], [Math.max(0, r[0] - half), Math.max(0, r[1] - half), Math.max(0, r[2] - half), Math.max(0, r[3] - half)]);
    ctx.stroke();
    return;
  }
  const sides: [number, string, number, number, number, number][] = [
    [bw[0], cs.borderTopColor, x, y, w, bw[0]],
    [bw[1], cs.borderRightColor, x + w - bw[1], y, bw[1], h],
    [bw[2], cs.borderBottomColor, x, y + h - bw[2], w, bw[2]],
    [bw[3], cs.borderLeftColor, x, y, bw[3], h],
  ];
  for (const [width, color, sx, sy, sw, sh] of sides) {
    if (width > 0) {
      ctx.fillStyle = color;
      ctx.fillRect(sx, sy, sw, sh);
    }
  }
}

// ellipsisLimit 回傳文字節點所在元素的省略號限制: 元素設定 text-overflow: ellipsis 且內容被截斷時,
// 為文字可用的右緣 (畫面座標), 否則為 null.
function ellipsisLimit(el: HTMLElement, cs: CSSStyleDeclaration): number | null {
  if (cs.textOverflow !== "ellipsis" || el.scrollWidth <= el.clientWidth + 1) {
    return null;
  }
  const r = el.getBoundingClientRect();
  return r.right - px(cs.borderRightWidth) - px(cs.paddingRight);
}

// paintText 畫元素 el 的一個文字節點. 逐字取得畫面上的位置, 折行, 字距與省略號因此與畫面相同.
function paintText(p: Paint, node: Text, el: HTMLElement, cs: CSSStyleDeclaration): void {
  const { ctx } = p;
  const text = node.data;
  if (text.trim() === "") {
    return;
  }
  ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
  ctx.fillStyle = cs.color;
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  const upper = cs.textTransform === "uppercase";
  const limit = ellipsisLimit(el, cs);
  const dots = "\u2026";
  const dotsW = limit === null ? 0 : ctx.measureText(dots).width;
  const range = document.createRange();
  for (let i = 0; i < text.length; i++) {
    range.setStart(node, i);
    range.setEnd(node, i + 1);
    const r = range.getClientRects()[0];
    if (!r || (r.width === 0 && /\s/.test(text[i]))) {
      continue;
    }
    const ch = upper ? text[i].toUpperCase() : text[i];
    if (limit !== null && r.right + dotsW > limit) {
      ctx.fillText(dots, r.left + p.dx, baseline(ctx, ch, r) + p.dy);
      return;
    }
    if (/\s/.test(ch)) {
      continue;
    }
    ctx.fillText(ch, r.left + p.dx, baseline(ctx, ch, r) + p.dy);
  }
}

// baseline 回傳一個字元的基線縱座標 (畫面座標). 範圍的矩形為字型的內容區, 高度為上緣加下緣.
function baseline(ctx: CanvasRenderingContext2D, ch: string, r: DOMRect): number {
  const m = ctx.measureText(ch);
  const asc = m.fontBoundingBoxAscent;
  const desc = m.fontBoundingBoxDescent;
  if (!(asc > 0)) {
    return r.bottom - r.height * 0.22;
  }
  return r.top + (r.height - (asc + desc)) / 2 + asc;
}

const svgCache = new Map<string, Promise<HTMLImageElement | null>>();

// svgImage 把畫面上的 SVG 圖示轉為圖片: currentColor 與 var(--x) 以計算後的值代入, 因為獨立的
// SVG 圖片不繼承頁面的樣式.
function svgImage(svg: SVGSVGElement, w: number, h: number): Promise<HTMLImageElement | null> {
  const color = getComputedStyle(svg).color;
  const root = getComputedStyle(svg);
  const clone = svg.cloneNode(true) as SVGSVGElement;
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  clone.setAttribute("width", String(w));
  clone.setAttribute("height", String(h));
  clone.setAttribute("color", color);
  let markup = new XMLSerializer().serializeToString(clone);
  markup = markup.replace(/currentColor/g, color).replace(/var\((--[\w-]+)\)/g, (_, name: string) => root.getPropertyValue(name).trim());
  let img = svgCache.get(markup);
  if (!img) {
    img = new Promise((resolve) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => resolve(null);
      i.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`;
    });
    svgCache.set(markup, img);
  }
  return img;
}

// paintPin 畫固定時刻的虛線: 主文字色, 畫 4 px 留 3 px.
function paintPin(p: Paint, el: Element, r: DOMRect): void {
  const color = getComputedStyle(el).getPropertyValue("--text").trim();
  p.ctx.fillStyle = color;
  for (let y = 0; y < r.height; y += 7) {
    p.ctx.fillRect(r.left + p.dx, r.top + y + p.dy, Math.max(1, r.width), Math.min(4, r.height - y));
  }
}

// paintTree 畫 root 與其所有子孫. 元素依文件順序繪製, 後者蓋住前者, 與一般的文件流相同.
export async function paintTree(p: Paint, root: Element): Promise<void> {
  if (p.skip(root)) {
    return;
  }
  const cs = getComputedStyle(root);
  if (cs.display === "none" || cs.visibility === "hidden") {
    return;
  }
  const r = root.getBoundingClientRect();
  const { ctx } = p;
  ctx.save();
  const opacity = Number(cs.opacity);
  if (opacity < 1) {
    ctx.globalAlpha *= opacity;
  }
  if (root.classList.contains("chart-pin")) {
    paintPin(p, root, r);
    ctx.restore();
    return;
  }
  paintBox(ctx, root, r.left + p.dx, r.top + p.dy, r.width, r.height);
  if (root instanceof HTMLCanvasElement) {
    if (root.width > 0 && root.height > 0) {
      ctx.drawImage(root, r.left + p.dx, r.top + p.dy, r.width, r.height);
    }
    ctx.restore();
    return;
  }
  if (root instanceof SVGSVGElement) {
    const img = await svgImage(root, r.width, r.height);
    if (img) {
      ctx.drawImage(img, r.left + p.dx, r.top + p.dy, r.width, r.height);
    }
    ctx.restore();
    return;
  }
  if (cs.overflowX !== "visible" || cs.overflowY !== "visible") {
    ctx.beginPath();
    ctx.rect(r.left + p.dx, r.top + p.dy, r.width, r.height);
    ctx.clip();
  }
  for (const node of Array.from(root.childNodes)) {
    if (node instanceof Text) {
      if (root instanceof HTMLElement) {
        paintText(p, node, root, cs);
      }
    } else if (node instanceof Element) {
      await paintTree(p, node);
    }
  }
  ctx.restore();
}
