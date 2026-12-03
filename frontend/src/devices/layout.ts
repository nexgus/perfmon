// 裝置小卡的排列. 顯示中的小卡依一個順序排成網格, 小卡皆等寬, 由左而右, 由上而下排列; 每列
// 的張數依設定頁面的每列張數與裝置區的寬度決定 (見 columns). 使用者只能改變順序, 順序依主機
// 保留於記憶體, 監看畫面與歷史畫面共用, 程式結束時捨棄, 不寫入設定檔.
import type { DeviceKey } from "../state/app";
import { Store, useStore } from "../state/store";
import { memKey, sysKey } from "./model";

// DEV_CARD_MIN 與 COMPACT_CARD_MIN 為裝置小卡與精簡小卡的最小寬度. 裝置小卡以各小卡的讀數於
// 英文與繁體中文介面皆不超出, 也不換行為準, 數值取各項最長者: 百分比與風扇 "100%", 溫度 "100°C",
// 時脈 "5000 MHz", 功耗 "1000/1000 W", GPU 記憶體 "192/192 GiB 100%", 平均負載
// "128.0/128.0/128.0", 程序與執行緒 "99999", RAM "1024/2048 GiB 100%", 開機時間 "999d 23:59".
// 最寬的是繁體中文的系統小卡: 三欄網格的各欄依序由第一列的 "CPU 壓力 100%", "I/O 壓力 100%" 與
// 第二列的 "程序與執行緒 99999" 撐開, 加上欄距共約 339, 再加上左右內距與外框共約 369, 取 370;
// 其次為繁體中文支援 GPM 的 GPU 小卡, 約 366.
// 此寬度使視窗寬 1440, 側欄展開時每列放得下三張. 精簡小卡以 GPU 的兩項主要數值可完整顯示為準.
// DEV_GAP 為小卡之間與列之間的間隙. 三者皆為 CSS 像素, 由程式設定於裝置區, CSS 不另行定義.
export const DEV_CARD_MIN = 370;
export const COMPACT_CARD_MIN = 220;
export const DEV_GAP = 10;

// HostLayout 為一台主機的排列. order 為小卡的順序, 含被隱藏與目前不存在的裝置, null 表示預設
// 順序.
export interface HostLayout {
  order: DeviceKey[] | null;
}

const defaultLayout: HostLayout = { order: null };

const layoutStore = new Store<Record<string, HostLayout>>({});

// useHostLayout 回傳一台主機的排列.
export function useHostLayout(hostID: string): HostLayout {
  return useStore(layoutStore, (m) => m[hostID]) ?? defaultLayout;
}

export function setHostLayout(hostID: string, layout: HostLayout): void {
  layoutStore.update((m) => ({ ...m, [hostID]: layout }));
}

// resetHostLayout 恢復預設順序.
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

// perRow 回傳裝置區寬度放得下的張數, 至少為 1. 寬度未知 (0) 時不限制.
export function perRow(width: number, min: number): number {
  if (width <= 0) {
    return Number.MAX_SAFE_INTEGER;
  }
  return Math.max(1, Math.floor((width + DEV_GAP) / (min + DEV_GAP)));
}

// columns 回傳網格每列的張數. setting 為設定頁面的每列張數, 0 為自動; min 為小卡的最小寬度,
// shown 為顯示中小卡的張數. 自動時取放得下的張數與顯示中張數的較小者, 只有一列時小卡因此撐滿
// 該列. 設定為 N 張時取 N 與放得下的張數的較小者, 小卡寬度一律為一列的該數分之一, 顯示中的小卡
// 較少時右側留下空位.
export function columns(setting: number, width: number, min: number, shown: number): number {
  const fit = perRow(width, min);
  return Math.max(1, Math.min(setting > 0 ? setting : shown, fit));
}

// rank 回傳裝置於預設順序中的排序依據: 系統, 各實體 CPU, 記憶體, 各 GPU, 實體 CPU 與 GPU 各依
// 編號遞增.
function rank(key: DeviceKey): [number, number] {
  if (key === sysKey) {
    return [0, 0];
  }
  if (key === memKey) {
    return [2, 0];
  }
  const [kind, id] = key.split(":");
  return [kind === "cpu" ? 1 : 3, Number(id)];
}

function isDefaultOrder(order: DeviceKey[]): boolean {
  for (let i = 1; i < order.length; i++) {
    const [a0, a1] = rank(order[i - 1]);
    const [b0, b1] = rank(order[i]);
    if (a0 > b0 || (a0 === b0 && a1 > b1)) {
      return false;
    }
  }
  return true;
}

// fullOrder 回傳完整的順序: 所記住的順序, 其後依預設順序附加其中沒有的目前存在的裝置. present
// 為目前存在的裝置, 依預設順序. 結果含目前不存在的裝置, 由呼叫端略過.
export function fullOrder(layout: HostLayout, present: DeviceKey[]): DeviceKey[] {
  if (!layout.order) {
    return present;
  }
  const placed = new Set(layout.order);
  return [...layout.order, ...present.filter((k) => !placed.has(k))];
}

// placeAt 回傳顯示中的小卡 keys 把 key 移至第 to 格後的序列, 其他小卡依原順序排入其餘的格子.
// to 超出範圍時取最後一格; key 不在 keys 之中時不改變.
export function placeAt(keys: DeviceKey[], key: DeviceKey, to: number): DeviceKey[] {
  if (!keys.includes(key)) {
    return keys;
  }
  const rest = keys.filter((k) => k !== key);
  rest.splice(Math.max(0, Math.min(to, rest.length)), 0, key);
  return rest;
}

// moveCard 回傳把顯示中的小卡 key 移至顯示中第 to 格後的順序, 與預設順序相同時為 null. order 為
// 完整的順序 (見 fullOrder), shown 回報裝置是否顯示中. key 連同緊接其後連續的不顯示裝置一併
// 移動, 被隱藏或目前不存在的裝置因此一直緊跟在其前一張顯示中的小卡之後, 前面沒有顯示中的小卡時
// 留在最前面. 移動的區塊插入於放開後位於 key 之後的那張顯示中小卡之前, 沒有時附加於最後.
export function moveCard(order: DeviceKey[], shown: (k: DeviceKey) => boolean, key: DeviceKey, to: number): DeviceKey[] | null {
  const after = placeAt(order.filter(shown), key, to);
  const next = after[after.indexOf(key) + 1];
  const i = order.indexOf(key);
  if (i < 0) {
    return isDefaultOrder(order) ? null : order;
  }
  let j = i + 1;
  while (j < order.length && !shown(order[j])) {
    j++;
  }
  const block = order.slice(i, j);
  const rest = [...order.slice(0, i), ...order.slice(j)];
  rest.splice(next === undefined ? rest.length : rest.indexOf(next), 0, ...block);
  return isDefaultOrder(rest) ? null : rest;
}
