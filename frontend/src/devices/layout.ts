// 裝置小卡的排列. 預設排列依預設順序把小卡排成網格; 使用者移動小卡或調整寬度, 列高與裝置區
// 的高度後轉為自訂排列. 自訂排列依主機保留於記憶體, 監看畫面與歷史畫面共用, 程式結束時捨棄,
// 不寫入設定檔.
import type { DeviceKey } from "../state/app";
import { Store, useStore } from "../state/store";

// DEV_CARD_MIN 與 COMPACT_CARD_MIN 為裝置小卡與精簡小卡的最小寬度. 裝置小卡以 GPU 小卡最寬的
// 一行讀數 (TEMP, FAN 與含上限的 POWER) 可完整顯示, 且繁體中文與十進位單位下 MEM 一行的橫條仍
// 有約 60 像素為準; 精簡小卡以 GPU 的兩項主要數值可完整顯示為準. DEV_GAP 為小卡之間與列之間
// 的間隙. 三者皆為 CSS 像素, 由程式設定於裝置區, CSS 不另行定義.
export const DEV_CARD_MIN = 340;
export const COMPACT_CARD_MIN = 220;
export const DEV_GAP = 10;

// LayoutCard 為自訂排列中的一張小卡, w 為其寬度於同一列中的比例. LayoutRow 為一列, h 為其高度
// 於各列中的比例. 比例只與同一列 (或各列之間) 的其他值相比, 單位不拘.
export interface LayoutCard {
  key: DeviceKey;
  w: number;
}

export interface LayoutRow {
  cards: LayoutCard[];
  h: number;
}

// HostLayout 為一台主機的排列. rows 為 null 表示預設排列; height 為使用者調整後的裝置區高度
// (CSS 像素), null 表示預設高度. 只調整裝置區的高度也轉為自訂排列, rows 因此不為 null.
export interface HostLayout {
  rows: LayoutRow[] | null;
  height: number | null;
}

const defaultLayout: HostLayout = { rows: null, height: null };

const layoutStore = new Store<Record<string, HostLayout>>({});

// useHostLayout 回傳一台主機的排列.
export function useHostLayout(hostID: string): HostLayout {
  return useStore(layoutStore, (m) => m[hostID]) ?? defaultLayout;
}

export function setHostLayout(hostID: string, layout: HostLayout): void {
  layoutStore.update((m) => ({ ...m, [hostID]: layout }));
}

// resetHostLayout 恢復預設排列與裝置區的預設高度.
export function resetHostLayout(hostID: string): void {
  layoutStore.update((m) => {
    if (!(hostID in m)) {
      return m;
    }
    const next = { ...m };
    delete next[hostID];
    return next;
  });
}

// DisplayRow 為畫面上的一列. all 為該列的全部小卡, 含被隱藏與目前不存在的裝置, 依排列的順序;
// shown 為其中顯示的小卡. shown 為空的列不顯示, 但保留其位置, 小卡恢復顯示時回到原處.
// h 為列高的比例; custom 為假 (預設排列) 時各列平分多出的高度, h 不使用.
export interface DisplayRow {
  all: LayoutCard[];
  shown: LayoutCard[];
  h: number;
}

// perRow 回傳預設排列每列可放的張數.
export function perRow(width: number, min: number): number {
  if (width <= 0) {
    return Number.MAX_SAFE_INTEGER;
  }
  return Math.max(1, Math.floor((width + DEV_GAP) / (min + DEV_GAP)));
}

// packRows 依序把 keys 排成每列至多 k 張顯示中的小卡的多列, 寬度比例皆為 1. 不顯示的小卡隨其
// 前一張小卡放在同一列.
function packRows(keys: DeviceKey[], shown: (k: DeviceKey) => boolean, k: number, h: number): DisplayRow[] {
  const rows: DisplayRow[] = [];
  let cur: DisplayRow | null = null;
  for (const key of keys) {
    const card = { key, w: 1 };
    const visible = shown(key);
    if (!cur || (visible && cur.shown.length >= k)) {
      cur = { all: [], shown: [], h };
      rows.push(cur);
    }
    cur.all.push(card);
    if (visible) {
      cur.shown.push(card);
    }
  }
  return rows;
}

// fits 回報一列依比例分配寬度後, 每張顯示中的小卡是否皆不小於最小寬度.
function fits(cards: LayoutCard[], width: number, min: number): boolean {
  if (cards.length <= 1 || width <= 0) {
    return true;
  }
  const avail = width - (cards.length - 1) * DEV_GAP;
  const sum = cards.reduce((a, c) => a + c.w, 0);
  return cards.every((c) => (avail * c.w) / sum >= min - 0.5);
}

// wrapRow 把放不下的列拆開: 依比例分配寬度後有小卡小於最小寬度時, 該列右側的小卡依序移至其
// 下方的新列, 新列沿用原列的列高比例; 新列放不下時依同一規則再拆. 結果只用於顯示, 不寫回
// 自訂排列, 裝置區變寬後因此恢復使用者的排列.
function wrapRow(row: DisplayRow, shown: (k: DeviceKey) => boolean, width: number, min: number): DisplayRow[] {
  const out: DisplayRow[] = [];
  let rest = row.all;
  while (rest.length > 0) {
    const cur = rest.slice();
    const carry: LayoutCard[] = [];
    while (!fits(cur.filter((c) => shown(c.key)), width, min)) {
      carry.unshift(cur.pop() as LayoutCard);
    }
    out.push({ all: cur, shown: cur.filter((c) => shown(c.key)), h: row.h });
    rest = carry;
  }
  return out;
}

// displayRows 回傳畫面上的各列. present 為目前存在的裝置, 依預設順序; hidden 為被隱藏的裝置.
// 預設排列依寬度排成網格. 自訂排列依使用者的排列, 其中沒有的裝置依預設順序附加於最後一列之後,
// 放不下時換列; 目前不存在的裝置保留於列中而不顯示.
export function displayRows(
  layout: HostLayout,
  present: DeviceKey[],
  hidden: Set<DeviceKey>,
  width: number,
  min: number,
): DisplayRow[] {
  const exists = new Set(present);
  const shown = (k: DeviceKey) => exists.has(k) && !hidden.has(k);
  const k = perRow(width, min);
  if (!layout.rows) {
    return packRows(present, shown, k, 1);
  }
  const placed = new Set<DeviceKey>();
  const rows: DisplayRow[] = [];
  for (const r of layout.rows) {
    const all = r.cards.map((c) => ({ ...c }));
    all.forEach((c) => placed.add(c.key));
    rows.push(...wrapRow({ all, shown: [], h: r.h }, shown, width, min));
  }
  const shownH = rows.filter((r) => r.shown.length > 0);
  const avgH = shownH.length > 0 ? shownH.reduce((a, r) => a + r.h, 0) / shownH.length : 1;
  rows.push(
    ...packRows(
      present.filter((key) => !placed.has(key)),
      shown,
      k,
      avgH,
    ),
  );
  return rows;
}

// Measured 為畫面上各列的實際尺寸: widths 為顯示中小卡的寬度, heights 為顯示中各列的高度,
// 以 displayRows 的列序為索引; 不顯示的列沒有值. 單位皆為 CSS 像素.
export interface Measured {
  widths: Map<DeviceKey, number>;
  heights: Map<number, number>;
}

// snapshot 回傳以畫面上的排列為起點的自訂排列: 列與小卡的順序同畫面, 寬度與列高的比例取畫面上
// 的實際尺寸. 不顯示的小卡沿用其所在列的比例換算, 不顯示的列以顯示中各列的比例換算.
export function snapshot(rows: DisplayRow[], m: Measured): LayoutRow[] {
  let sumPx = 0;
  let sumH = 0;
  rows.forEach((r, i) => {
    const px = m.heights.get(i);
    if (px !== undefined) {
      sumPx += px;
      sumH += r.h;
    }
  });
  const rowScale = sumH > 0 ? sumPx / sumH : 1;
  return rows.map((r, i) => {
    let wPx = 0;
    let wSum = 0;
    for (const c of r.shown) {
      const px = m.widths.get(c.key);
      if (px !== undefined) {
        wPx += px;
        wSum += c.w;
      }
    }
    const scale = wSum > 0 ? wPx / wSum : 1;
    return {
      h: m.heights.get(i) ?? r.h * rowScale,
      cards: r.all.map((c) => ({ key: c.key, w: m.widths.get(c.key) ?? c.w * scale })),
    };
  });
}

// DropTarget 為移動小卡時放開後的位置: row 為 displayRows 的列序. kind 為 "into" 時插入該列,
// index 為插入處於該列顯示中小卡的位置 (0 為最左端); 為 "newRow" 時自成一列, 位於第 row 列
// 之前 (row 等於列數時位於最下).
export interface DropTarget {
  kind: "into" | "newRow";
  row: number;
  index: number;
}

// moveCard 回傳把 key 移至 target 後的自訂排列; rows 為 snapshot 的結果, 與 displayRows 的列序
// 相同. 插入既有的列時, 寬度比例取該列顯示中小卡的平均, 自成一列時列高比例取顯示中各列的平均.
// 原列移出後沒有任何小卡時刪除該列.
export function moveCard(rows: LayoutRow[], disp: DisplayRow[], key: DeviceKey, target: DropTarget): LayoutRow[] {
  const next = rows.map((r) => ({ h: r.h, cards: r.cards.slice() }));
  const src = next.find((r) => r.cards.some((c) => c.key === key));
  if (!src) {
    return rows;
  }
  const card = src.cards.find((c) => c.key === key) as LayoutCard;
  const shownSet = (i: number) => new Set(disp[i]?.shown.map((c) => c.key) ?? []);
  if (target.kind === "into") {
    const dst = next[target.row];
    const visible = shownSet(target.row);
    const shownCards = dst.cards.filter((c) => visible.has(c.key) && c.key !== key);
    const others = shownCards.length > 0 ? shownCards : dst.cards.filter((c) => c.key !== key);
    const w = others.length > 0 ? others.reduce((a, c) => a + c.w, 0) / others.length : 1;
    // 插入處之後的第一張顯示中的小卡; 沒有時插入於該列最後一張顯示中的小卡之後.
    const after = shownCards[target.index];
    src.cards.splice(src.cards.indexOf(card), 1);
    let at: number;
    if (after) {
      at = dst.cards.indexOf(after);
    } else {
      const last = shownCards[shownCards.length - 1];
      at = last ? dst.cards.indexOf(last) + 1 : dst.cards.length;
    }
    dst.cards.splice(at, 0, { key, w });
  } else {
    const visibleRows = next.filter((_, i) => (disp[i]?.shown.length ?? 0) > 0);
    const h = visibleRows.length > 0 ? visibleRows.reduce((a, r) => a + r.h, 0) / visibleRows.length : 1;
    const before = next[target.row];
    src.cards.splice(src.cards.indexOf(card), 1);
    const at = before ? next.indexOf(before) : next.length;
    next.splice(at, 0, { h, cards: [{ key, w: 1 }] });
  }
  return next.filter((r) => r.cards.length > 0);
}

// order 回傳各列顯示中的小卡, 由上而下, 由左而右, 供判斷移動是否改變排列與精簡狀態的順序.
export function shownOrder(rows: { cards: LayoutCard[] }[], shown: (k: DeviceKey) => boolean): DeviceKey[][] {
  return rows.map((r) => r.cards.filter((c) => shown(c.key)).map((c) => c.key)).filter((r) => r.length > 0);
}
