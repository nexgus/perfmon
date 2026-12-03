// 裝置區的裝置清單, 隱藏狀態與邏輯 CPU 曲線的選擇. 監看畫面與歷史畫面共用.
import { useMemo } from "react";
import type { CPU, CPUReading, Device, Devices, HiddenDevices, LiveGPU, MemoryReading, SystemReading } from "../api/types";
import type { Translator } from "../i18n";
import { setLogicalCPUCurves, settingsStore, type DeviceKey } from "../state/app";
import { useStore } from "../state/store";

export type DeviceKind = "sys" | "cpu" | "mem" | "gpu";

// DeviceInfo 為裝置區的一個裝置. cpu 與 gpu 為該裝置於 devices 訊息中的靜態資訊.
export interface DeviceInfo {
  key: DeviceKey;
  kind: DeviceKind;
  id: number;
  cpu?: CPU;
  gpu?: Device;
}

export const sysKey: DeviceKey = "sys";
export const cpuKey = (id: number): DeviceKey => `cpu:${id}`;
export const memKey: DeviceKey = "mem";
export const gpuKey = (id: number): DeviceKey => `gpu:${id}`;

// hasMemory 回報主機是否有記憶體的資料; 協定版本 1 的主機與舊記錄檔沒有.
export function hasMemory(d: Devices | null | undefined): boolean {
  return (d?.protocol ?? 0) >= 2;
}

// hasSystem 回報主機是否有系統的資料; 與記憶體相同, 協定版本 1 的主機與舊記錄檔沒有.
export function hasSystem(d: Devices | null | undefined): boolean {
  return (d?.protocol ?? 0) >= 2;
}

// deviceList 回傳主機的全部裝置, 依裝置區的順序: 系統, 各實體 CPU, 記憶體, 各 GPU, 實體 CPU 與
// GPU 各依編號遞增.
export function deviceList(d: Devices | null | undefined): DeviceInfo[] {
  if (!d) {
    return [];
  }
  const out: DeviceInfo[] = [];
  if (hasSystem(d)) {
    out.push({ key: sysKey, kind: "sys", id: 0 });
  }
  for (const c of [...(d.cpus ?? [])].sort((a, b) => a.id - b.id)) {
    out.push({ key: cpuKey(c.id), kind: "cpu", id: c.id, cpu: c });
  }
  if (hasMemory(d)) {
    out.push({ key: memKey, kind: "mem", id: 0 });
  }
  for (const g of [...d.gpus].sort((a, b) => a.id - b.id)) {
    out.push({ key: gpuKey(g.id), kind: "gpu", id: g.id, gpu: g });
  }
  return out;
}

// deviceLabel 回傳裝置標籤, 例如 "SYS", "CPU 0", "MEM" 與 "GPU 1".
export function deviceLabel(d: DeviceInfo, t: Translator): string {
  switch (d.kind) {
    case "sys":
      return t("device.sys");
    case "cpu":
      return t("device.cpu", { id: d.id });
    case "mem":
      return t("device.mem");
  }
  return t("monitor.gpu", { id: d.id });
}

// deviceName 回傳裝置的型號名稱; 系統為 "System", 記憶體為 "Memory", 實體 CPU 取不到型號時為
// 空字串.
export function deviceName(d: DeviceInfo, t: Translator): string {
  switch (d.kind) {
    case "sys":
      return t("device.sysName");
    case "cpu":
      return d.cpu?.name ?? "";
    case "mem":
      return t("device.memName");
  }
  return d.gpu?.name ?? "";
}

const noHidden: HiddenDevices = { system: false, cpus: [], memory: false, gpus: [] };

// useHidden 回傳一台主機隱藏的裝置.
export function useHidden(hostID: string): HiddenDevices {
  return useStore(settingsStore, (s) => s?.hidden_devices?.[hostID]) ?? noHidden;
}

export function isHidden(h: HiddenDevices, d: DeviceInfo): boolean {
  switch (d.kind) {
    case "sys":
      return h.system;
    case "cpu":
      return (h.cpus ?? []).includes(d.id);
    case "mem":
      return h.memory;
  }
  return (h.gpus ?? []).includes(d.id);
}

// withHidden 回傳把裝置 d 設為隱藏 (hide 為真) 或顯示後的隱藏狀態.
export function withHidden(h: HiddenDevices, d: DeviceInfo, hide: boolean): HiddenDevices {
  const set = (ids: number[] | null) => {
    const rest = (ids ?? []).filter((x) => x !== d.id);
    return hide ? [...rest, d.id] : rest;
  };
  switch (d.kind) {
    case "sys":
      return { ...h, system: hide };
    case "cpu":
      return { ...h, cpus: set(h.cpus) };
    case "mem":
      return { ...h, memory: hide };
  }
  return { ...h, gpus: set(h.gpus) };
}

// rangeText 把遞增的編號寫成 "a - b" 的連續段, 各段以逗號分隔, 例如 "0 - 31, 64 - 95".
export function rangeText(ids: number[]): string {
  const sorted = [...ids].sort((a, b) => a - b);
  const parts: string[] = [];
  let i = 0;
  while (i < sorted.length) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) {
      j++;
    }
    parts.push(i === j ? String(sorted[i]) : `${sorted[i]} - ${sorted[j]}`);
    i = j + 1;
  }
  return parts.join(", ");
}

// Readings 為裝置區各裝置目前所示的讀數; undefined 表示該裝置沒有讀數, 顯示 N/A.
export interface Readings {
  system: SystemReading | undefined;
  cpu: (id: number) => CPUReading | undefined;
  memory: MemoryReading | undefined;
  load: (number | null)[] | undefined;
  gpu: (id: number) => LiveGPU | undefined;
}

// logicalColors 為邏輯 CPU 曲線可取用的顏色, 即曲線色表的全部 9 種, 依取用的先後.
export const logicalColors = Array.from({ length: 9 }, (_, i) => `--curve-${i + 1}`);

// LogicalPick 為一張 CPU 小卡已加入曲線圖的一個邏輯 CPU 與其曲線的顏色.
export interface LogicalPick {
  id: number;
  color: string;
}

// LogicalShown 為一張 CPU 小卡所示的邏輯 CPU: picks 為畫出者與其曲線的顏色, 依加入的先後; max 為
// 邏輯 CPU 上限, 即 9 減去畫出的使用率, 溫度與時脈曲線數.
export interface LogicalShown {
  picks: LogicalPick[];
  max: number;
}

// assigned 為各主機已加入的邏輯 CPU 所取用的顏色 (logicalColors 的索引), 只存在於程式執行
// 期間. 曲線移除時釋出其顏色, 其餘曲線的顏色不變; 重新啟動程式後依記住的先後重新取用.
const assigned = new Map<string, Map<number, number>>();

// logicalPicks 回傳一張 CPU 小卡所示的邏輯 CPU. ids 為該實體 CPU 已加入的邏輯 CPU, 依加入的先後;
// taken 為同一張圖的使用率, 溫度與時脈曲線所佔用的顏色 (CSS 變數名稱), 每佔用一種, 上限減一
// (上限最多為 base). 只畫最先加入的上限個; 新加入者取用目前未被使用的第一種顏色. 原本使用被佔用顏色的邏輯 CPU 改取目前
// 未被使用的第一種, 其餘維持原本的顏色.
export function logicalPicks(hostID: string, cpu: CPU, ids: number[], base: number, taken: string[]): LogicalShown {
  const reserved = new Set(taken.map((c) => logicalColors.indexOf(c)).filter((i) => i >= 0));
  const max = Math.max(0, base - reserved.size);
  const own = new Set(cpu.logical_cpus);
  const shown = ids.filter((id, i) => own.has(id) && ids.indexOf(id) === i).slice(0, max);
  let colors = assigned.get(hostID);
  if (!colors) {
    colors = new Map();
    assigned.set(hostID, colors);
  }
  for (const id of cpu.logical_cpus) {
    const c = colors.get(id);
    if (!shown.includes(id) || (c !== undefined && reserved.has(c))) {
      colors.delete(id);
    }
  }
  const used = new Set<number>(reserved);
  for (const id of shown) {
    const c = colors.get(id);
    if (c !== undefined) {
      used.add(c);
    }
  }
  const picks = shown.map((id) => {
    let c = colors.get(id);
    if (c === undefined) {
      c = 0;
      while (used.has(c) && c < logicalColors.length - 1) {
        c++;
      }
      used.add(c);
      colors.set(id, c);
    }
    return { id, color: logicalColors[c] };
  });
  return { picks, max };
}

const noIDs: number[] = [];

// useLogicalCurves 回傳一台主機各實體 CPU 已加入的邏輯 CPU (以實體 CPU 編號為鍵, 依加入的先後, 只取
// 前 base 個), 以及未扣除使用率, 溫度與時脈曲線所佔用顏色的上限 base (即色表的 9 種顏色). 實際
// 畫出者與邏輯 CPU 上限依曲線圖所畫的曲線而定, 見 logicalPicks; 查詢一律列出前 base 個, 使上限
// 改變時不必重新查詢.
export function useLogicalCurves(hostID: string, cpus: CPU[]): { ids: Map<number, number[]>; base: number } {
  const list = useStore(settingsStore, (s) => s?.logical_cpu_curves?.[hostID]) ?? noIDs;
  const base = logicalColors.length;
  const ids = useMemo(() => {
    const m = new Map<number, number[]>();
    for (const c of cpus) {
      const own = new Set(c.logical_cpus);
      m.set(
        c.id,
        list.filter((id, i) => own.has(id) && list.indexOf(id) === i).slice(0, base),
      );
    }
    return m;
  }, [cpus, list, base]);
  return { ids, base };
}

// toggleLogicalCurve 把邏輯 CPU id 加入或移出所屬 CPU 小卡的曲線圖. 已達上限時加入不改變
// 任何內容. 記住的編號中不屬於目前主機者保留不動.
export function toggleLogicalCurve(hostID: string, cpu: CPU, id: number, max: number): void {
  const list = settingsStore.get()?.logical_cpu_curves?.[hostID] ?? [];
  const own = new Set(cpu.logical_cpus);
  const shown = list.filter((x) => own.has(x)).slice(0, max);
  if (shown.includes(id)) {
    void setLogicalCPUCurves(hostID, list.filter((x) => x !== id));
  } else if (shown.length < max) {
    void setLogicalCPUCurves(hostID, [...list.filter((x) => x !== id), id]);
  }
}

// removeLogicalCurve 把邏輯 CPU id 移出曲線圖, 用於圖例的 ✕ 按鍵.
export function removeLogicalCurve(hostID: string, id: number): void {
  const list = settingsStore.get()?.logical_cpu_curves?.[hostID] ?? [];
  if (list.includes(id)) {
    void setLogicalCPUCurves(hostID, list.filter((x) => x !== id));
  }
}

// logicalQuery 回傳查詢曲線時須列出的邏輯 CPU: 各顯示中的 CPU 小卡已加入者 (見 useLogicalCurves),
// 依編號遞增.
export function logicalQuery(ids: Map<number, number[]>, shownCPUs: number[]): number[] {
  const out: number[] = [];
  for (const c of shownCPUs) {
    out.push(...(ids.get(c) ?? []));
  }
  return out.sort((a, b) => a - b);
}
