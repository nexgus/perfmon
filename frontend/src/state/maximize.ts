// 卡片的放大狀態. 每台主機至多一張放大的卡片, 依主機保留於記憶體, 監看畫面與歷史畫面共用,
// 程式結束時捨棄, 不寫入設定檔; 保留方式與小卡的順序相同 (見 devices/layout.ts). 重設排列不影響
// 放大狀態, 因此與小卡的排列分開存放.
import type { ReactNode } from "react";
import type { Devices, HiddenDevices } from "../api/types";
import { deviceList, isHidden, memKey, sysKey } from "../devices/model";
import { settingsStore, type DeviceKey } from "./app";
import { Store, useStore } from "./store";

// Maximized 為放大的卡片: 一張裝置小卡, 程序卡片或最大值卡片.
export type Maximized = { card: "device"; key: DeviceKey } | { card: "procs" } | { card: "maxima" };

// CardZoom 為放大的卡片於標題列額外顯示的內容: source 為標題列最左端的來源標示, controls 為
// 位於放大按鍵左側的時間控制項.
export interface CardZoom {
  source: ReactNode;
  controls: ReactNode;
}

// Zoom 為畫面上放大中的卡片與其標題列的額外內容; 交給主機的內容, 由其只顯示該卡片.
export type Zoom = Maximized & CardZoom;

const maximizedStore = new Store<Record<string, Maximized>>({});

// useMaximized 回傳一台主機放大的卡片, 沒有時為 null.
export function useMaximized(hostID: string): Maximized | null {
  return useStore(maximizedStore, (m) => m[hostID]) ?? null;
}

// setMaximized 把一台主機放大的卡片設為 target, null 為還原.
export function setMaximized(hostID: string, target: Maximized | null): void {
  maximizedStore.update((m) => {
    if (target === null) {
      if (!(hostID in m)) {
        return m;
      }
      const next = { ...m };
      delete next[hostID];
      return next;
    }
    return { ...m, [hostID]: target };
  });
}

// zoomShown 回報放大的卡片 target 是否在畫面上, 監看畫面與歷史畫面據此決定是否覆蓋工具列, 並
// 由主機的內容只顯示該卡片. devices 為顯示中主機或記錄檔的裝置, hidden 為該主機隱藏的裝置,
// compact 為裝置區是否為精簡狀態, maxima 為畫面是否有最大值卡片 (只有歷史畫面). 裝置小卡須
// 存在, 未被隱藏且不在精簡狀態; 不在畫面上時畫面以一般排列顯示, 放大狀態保留.
export function zoomShown(target: Maximized, devices: Devices, hidden: HiddenDevices, compact: boolean, maxima: boolean): boolean {
  switch (target.card) {
    case "procs":
      return true;
    case "maxima":
      return maxima;
  }
  return !compact && deviceList(devices).some((d) => d.key === target.key && !isHidden(hidden, d));
}

// keyHidden 回報裝置 key 是否列於隱藏狀態 h 之中.
function keyHidden(h: HiddenDevices | undefined, key: DeviceKey): boolean {
  if (!h) {
    return false;
  }
  if (key === sysKey) {
    return h.system;
  }
  if (key === memKey) {
    return h.memory;
  }
  const [kind, id] = key.split(":");
  return ((kind === "cpu" ? h.cpus : h.gpus) ?? []).includes(Number(id));
}

// 放大的裝置被隱藏 (不論經由何種途徑), 或裝置區切換為精簡狀態時, 該裝置小卡的放大即結束.
// 精簡狀態為全域設定, 由任何主機切換皆結束所有主機的裝置小卡放大. 裝置只是目前不存在 (例如
// 記錄檔不含該裝置) 時放大狀態保留.
settingsStore.subscribe(() => {
  const s = settingsStore.get();
  const m = maximizedStore.get();
  let next: Record<string, Maximized> | null = null;
  for (const [host, target] of Object.entries(m)) {
    if (target.card === "device" && (s?.charts_hidden || keyHidden(s?.hidden_devices?.[host], target.key))) {
      if (!next) {
        next = { ...m };
      }
      delete next[host];
    }
  }
  if (next) {
    maximizedStore.set(next);
  }
});
