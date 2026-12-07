// 全程式共用的狀態與操作. 狀態分為數個 store, 使新取樣只觸發讀數與曲線圖的更新.
// 密碼與金鑰密碼不經過本檔案的任何狀態, 見 dialogs/PromptDialog.tsx.
import { useMemo } from "react";
import { backend } from "../api/backend";
import { serviceError } from "../api/errors";
import type {
  Appearance,
  Choices,
  ConnectError,
  CPUCurve,
  Curve,
  ExportImage,
  HiddenDevices,
  HostConn,
  HostKeyPrompt,
  HostStatus,
  KeySetupChoice,
  KeySetupPrompt,
  KeySetupResult,
  Language,
  Live,
  MemoryCurve,
  Process,
  ProcFilter,
  ProcSort,
  Prompt,
  QuitRequest,
  ScaleKind,
  ServiceError,
  SizeUnits,
  SettingsData,
  SystemCurve,
  UploadNotice,
} from "../api/types";
import { setLanguage as applyLanguage } from "../i18n";
import { setAppearance as applyAppearance } from "../theme";
import { Store, useStore } from "./store";

export type Page = "monitor" | "recordings" | "history";

export interface UIState {
  // page 為主區域底層的畫面; 設定頁面開啟時仍保留於底下, 狀態不變.
  page: Page;
  // settingsOpen 為設定頁面是否開啟並覆蓋整個主區域, 只存在於程式執行期間, 不存入設定檔.
  settingsOpen: boolean;
  // selected 為監看畫面顯示中的主機, 亦為側欄標示為選取的主機; 只會是有分頁的主機,
  // 沒有任何分頁時為 null.
  selected: string | null;
}

// MonitorTabsState 為決定監看畫面分頁範圍的額外狀態, 只存在於程式執行期間, 不存入設定檔.
// kept 為保留的分頁: 曾進入連線中而非因使用者按下 "中斷連線" 轉為未連線的主機, 直到使用者
// 關閉分頁或再次連線. leaving 為使用者已按下 "中斷連線" 而後端尚未回報未連線的主機, 其分頁
// 立即移除. opening 為使用者已按下 "連線" 而後端尚未回報正在連線的主機, 其分頁立即出現.
export interface MonitorTabsState {
  kept: ReadonlySet<string>;
  leaving: ReadonlySet<string>;
  opening: ReadonlySet<string>;
}

// OperationError 為操作失敗時顯示於錯誤視窗的一筆內容.
export interface OperationError {
  name: string;
  error: ServiceError;
}

// HistoryState 為歷史畫面開啟中的記錄檔與顯示範圍的位置. path 為開啟中記錄檔的路徑,
// null 表示沒有開啟中的記錄檔. left 為顯示範圍的左緣 (Unix 微秒), null 表示尚未決定,
// 由歷史畫面取捲動範圍的最右端. pinned 為固定時刻 (Unix 微秒), null 表示未固定. maxSel
// 為最大值卡片中選取的一格, null 表示未選取; 選取時 pinned 為其中一處的時刻, 清除或改設
// 固定時刻時一併解除. all 為是否處於顯示全部狀態, 開啟記錄檔時為真; spanMS 為不處於顯示
// 全部狀態時顯示範圍的長度 (毫秒). 顯示範圍的位置與長度, pinned 與 maxSel 皆只存在於開啟
// 中的記錄檔, 不存入設定檔, 也不帶到下一次開啟.
// reload 為遞增的編號, 檔案內容改變 (裁剪後) 或讀取被中斷時加一, 歷史畫面據此整個重新建立.
export interface HistoryState {
  path: string | null;
  reload: number;
  left: number | null;
  all: boolean;
  spanMS: number;
  pinned: number | null;
  maxSel: MaxSelection | null;
}

// DeviceKey 為裝置的識別: 系統為 "sys", 實體 CPU 為 "cpu:<編號>", 記憶體為 "mem", GPU 為
// "gpu:<編號>".
export type DeviceKey = string;

// MaxColumn 為最大值卡片的數值欄位.
export type MaxColumn =
  | "pressure_cpu"
  | "pressure_io"
  | "pressure_memory"
  | "load"
  | "tasks"
  | "util"
  | "sm_util"
  | "sm_occupancy"
  | "tensor_util"
  | "mem"
  | "swap"
  | "temp"
  | "fan"
  | "power"
  | "clock_cpu"
  | "clock_gpu";

// MaxSelection 為最大值卡片中選取的一格: 裝置與欄位, 以及固定時刻所在的出現處 (由 0 起算,
// 依時刻遞增).
export interface MaxSelection {
  device: DeviceKey;
  column: MaxColumn;
  index: number;
}

export const hostsStore = new Store<HostStatus[]>([]);
export const liveStore = new Store<Record<string, Live>>({});
export const settingsStore = new Store<SettingsData | null>(null);
export const choicesStore = new Store<Choices | null>(null);
export const uiStore = new Store<UIState>({ page: "monitor", settingsOpen: false, selected: null });
const closedHistory: HistoryState = { path: null, reload: 0, left: null, all: true, spanMS: 300_000, pinned: null, maxSel: null };
export const historyStore = new Store<HistoryState>(closedHistory);

export const monitorTabsStore = new Store<MonitorTabsState>({ kept: new Set(), leaving: new Set(), opening: new Set() });

// RecordingsListState 為記錄檔畫面離開後仍保留的狀態, 只存在於程式執行期間, 不存入設定檔.
// selected 為各主機選取的檔案路徑. scrollTop 為離開畫面時內容區的捲動位置. sole 為裁剪完成後
// 待套用的選取: 該主機的檔案中只選取 path 那一個, 於記錄檔畫面讀得清單後套用並清除.
export interface RecordingsListState {
  selected: ReadonlySet<string>;
  scrollTop: number;
  sole: { host: string; path: string } | null;
}

export const recordingsListStore = new Store<RecordingsListState>({ selected: new Set(), scrollTop: 0, sole: null });
export const connectErrorsStore = new Store<ConnectError[]>([]);
export const operationErrorsStore = new Store<OperationError[]>([]);
// promptsStore 只存輸入要求的說明 (主機, 種類, 次數), 不含輸入的值.
export const promptsStore = new Store<Prompt[]>([]);
// hostKeysStore 為等待使用者確認的主機金鑰, 依收到的先後排列.
export const hostKeysStore = new Store<HostKeyPrompt[]>([]);
// keySetupsStore 為等待使用者回答的免密碼登入詢問, 依收到的先後排列.
export const keySetupsStore = new Store<KeySetupPrompt[]>([]);
// KeyResultNotice 為待使用者確認的免密碼登入結果. 後端的結果事件沒有識別字串, 由前端
// 於收到時編號, 供佇列區分.
export interface KeyResultNotice extends KeySetupResult {
  id: string;
}
export const keyResultsStore = new Store<KeyResultNotice[]>([]);
let keyResultSeq = 0;
// uploadsStore 為等待使用者確認的上傳通知, 依收到的先後排列.
export const uploadsStore = new Store<UploadNotice[]>([]);
// quitStore 為等待使用者確認的結束要求; 再次要求結束時以新的要求取代.
export const quitStore = new Store<QuitRequest | null>(null);

// 主區域底層的畫面離開歷史畫面即關閉開啟中的記錄檔, 一併清除其顯示位置與固定時刻.
uiStore.subscribe(() => {
  if (uiStore.get().page !== "history" && historyStore.get().path !== null) {
    historyStore.set(closedHistory);
  }
});

// hasTab 回傳主機在監看畫面是否有分頁: 正在連線, 連線中與重新連線中的主機, 以及保留的分頁;
// 使用者按下 "中斷連線" 後立即沒有分頁, 按下 "連線" 後立即有分頁.
export function hasTab(h: HostStatus, tabs: MonitorTabsState): boolean {
  if (tabs.leaving.has(h.id)) {
    return false;
  }
  return h.state !== "disconnected" || tabs.opening.has(h.id) || tabs.kept.has(h.id);
}

// tabHosts 回傳監看畫面有分頁的主機, 依側欄的主機順序.
export function tabHosts(hosts: HostStatus[], tabs: MonitorTabsState): HostStatus[] {
  return hosts.filter((h) => hasTab(h, tabs));
}

// 同時改動主機清單與分頁狀態時, 於全部改動完成後才調整顯示中的主機, 以免依中間狀態誤判分頁已移除.
let holdSync = false;

function atomically(fn: () => void): void {
  holdSync = true;
  try {
    fn();
  } finally {
    holdSync = false;
  }
  syncSelected();
}

// 監看畫面顯示中的主機必須有分頁; 其分頁被移除時改為剩餘分頁中的第一個, 沒有分頁時為 null.
function syncSelected(): void {
  if (holdSync) {
    return;
  }
  const ids = tabHosts(hostsStore.get(), monitorTabsStore.get()).map((h) => h.id);
  const u = uiStore.get();
  if (u.selected !== null && ids.includes(u.selected)) {
    return;
  }
  const next = ids[0] ?? null;
  if (next !== u.selected) {
    uiStore.set({ ...u, selected: next });
  }
}

hostsStore.subscribe(syncSelected);
monitorTabsStore.subscribe(syncSelected);

// updateTabs 以 fn 改動 monitorTabsStore 中 key 那一組主機識別.
function updateTabs(key: keyof MonitorTabsState, fn: (ids: Set<string>) => void): void {
  monitorTabsStore.update((s) => {
    const next = new Set(s[key]);
    fn(next);
    return next.size === s[key].size && [...next].every((id) => s[key].has(id)) ? s : { ...s, [key]: next };
  });
}

// 密碼輸入視窗, 主機金鑰確認視窗, 免密碼登入的詢問與結果視窗, 上傳通知視窗, 連線錯誤
// 視窗, 操作失敗視窗與結束確認視窗同一時間只顯示一個. modalQueueStore 依出現的先後排列
// 這些視窗, 只顯示第一個; 新出現的視窗排在後面, 不遮蔽顯示中的視窗, 顯示中的視窗關閉後
// 才顯示下一個. 鍵依序為 "prompt:<id>", "hostkey:<id>", "keysetup:<id>", "keyresult:<id>",
// "upload:<id>", "connect-errors", "operation-errors" 與 "quit".
export const modalQueueStore = new Store<string[]>([]);

function syncModalQueue(): void {
  const present = [
    ...promptsStore.get().map((p) => `prompt:${p.id}`),
    ...hostKeysStore.get().map((k) => `hostkey:${k.id}`),
    ...keySetupsStore.get().map((k) => `keysetup:${k.id}`),
    ...keyResultsStore.get().map((k) => `keyresult:${k.id}`),
    ...uploadsStore.get().map((u) => `upload:${u.id}`),
    ...(connectErrorsStore.get().length > 0 ? ["connect-errors"] : []),
    ...(operationErrorsStore.get().length > 0 ? ["operation-errors"] : []),
    ...(quitStore.get() ? ["quit"] : []),
  ];
  const old = modalQueueStore.get();
  const next = [...old.filter((k) => present.includes(k)), ...present.filter((k) => !old.includes(k))];
  if (next.length !== old.length || next.some((k, i) => k !== old[i])) {
    modalQueueStore.set(next);
  }
}

promptsStore.subscribe(syncModalQueue);
hostKeysStore.subscribe(syncModalQueue);
keySetupsStore.subscribe(syncModalQueue);
keyResultsStore.subscribe(syncModalQueue);
uploadsStore.subscribe(syncModalQueue);
connectErrorsStore.subscribe(syncModalQueue);
operationErrorsStore.subscribe(syncModalQueue);
quitStore.subscribe(syncModalQueue);

export const defaultCurves: Curve[] = ["util", "tensor_util", "mem"];
export const defaultSystemCurves: SystemCurve[] = ["pressure_cpu", "pressure_io", "pressure_memory"];
export const defaultCPUCurves: CPUCurve[] = ["util"];
export const defaultMemoryCurves: MemoryCurve[] = ["ram"];

function reportOperation(name: string, err: unknown): void {
  const error = serviceError(err);
  operationErrorsStore.update((list) => [...list, { name, error }]);
}

function replaceHost(id: string, next: HostStatus): void {
  hostsStore.update((list) => list.map((h) => (h.id === id ? next : h)));
}

async function refreshHosts(): Promise<void> {
  hostsStore.set(await backend.hosts());
}

async function refreshSettings(): Promise<void> {
  settingsStore.set(await backend.getSettings());
}

function onHostEvent(st: HostStatus): void {
  const list = hostsStore.get();
  const old = list.find((h) => h.id === st.id);
  if (!old) {
    void refreshHosts();
    return;
  }
  if (old.state === "disconnected" && st.state === "connecting") {
    // 後端於開始連線時清除前一次連線的即時資料, 此處同步清除.
    liveStore.update((m) => ({ ...m, [st.id]: { ...emptyLive(st.id), devices: m[st.id]?.devices ?? null } }));
  }
  // 轉為未連線時, 使用者按下 "中斷連線" 所致者移除分頁; 其餘曾進入連線中者 (重試用盡或重新連線
  // 時發生不可重試的錯誤) 保留分頁. 首次連線失敗 (由正在連線轉為未連線) 不保留.
  atomically(() => {
    if (st.state === "disconnected") {
      const byUser = monitorTabsStore.get().leaving.has(st.id);
      updateTabs("leaving", (ids) => ids.delete(st.id));
      updateTabs("opening", (ids) => ids.delete(st.id));
      if (!byUser && (old.state === "connected" || old.state === "reconnecting")) {
        updateTabs("kept", (ids) => ids.add(st.id));
      }
    } else {
      updateTabs("opening", (ids) => ids.delete(st.id));
      updateTabs("kept", (ids) => ids.delete(st.id));
    }
    replaceHost(st.id, st);
  });
}

export function emptyLive(id: string): Live {
  return {
    host: id,
    devices: null,
    conn_start: 0,
    has_sample: false,
    time: 0,
    interval_ms: 0,
    gpus: [],
    cpus: null,
    memory: null,
    load_avg: null,
    system: null,
    processes: null,
  };
}

// init 讀取設定, 主機清單與即時資料, 並註冊後端事件. 回傳的函數取消註冊.
export async function init(): Promise<() => void> {
  const offs = [
    backend.on("monitor:host", onHostEvent),
    backend.on("monitor:sample", (lv) => liveStore.update((m) => ({ ...m, [lv.host]: lv }))),
    backend.on("monitor:devices", (ev) =>
      liveStore.update((m) => ({ ...m, [ev.host]: { ...(m[ev.host] ?? emptyLive(ev.host)), devices: ev.devices } })),
    ),
    backend.on("monitor:error", (ce) =>
      connectErrorsStore.update((list) => [...list.filter((e) => e.host !== ce.host), ce]),
    ),
    backend.on("monitor:prompt", (p) => promptsStore.update((list) => [...list, p])),
    backend.on("monitor:prompt-closed", (c) => promptsStore.update((list) => list.filter((p) => p.id !== c.id))),
    backend.on("monitor:host-key", (k) => hostKeysStore.update((list) => [...list, k])),
    backend.on("monitor:host-key-closed", (c) => hostKeysStore.update((list) => list.filter((k) => k.id !== c.id))),
    backend.on("monitor:key-setup", (k) => keySetupsStore.update((list) => [...list, k])),
    backend.on("monitor:key-setup-closed", (c) => keySetupsStore.update((list) => list.filter((k) => k.id !== c.id))),
    backend.on("monitor:key-setup-result", (r) =>
      keyResultsStore.update((list) => [...list, { ...r, id: `r${++keyResultSeq}` }]),
    ),
    backend.on("monitor:upload", (n) => uploadsStore.update((list) => [...list, n])),
    backend.on("monitor:upload-closed", (c) => uploadsStore.update((list) => list.filter((n) => n.id !== c.id))),
    backend.on("app:quit-request", (q) => quitStore.set(q)),
    backend.on("app:show-page", () => openSettings()),
  ];
  const [settings, choices, hosts, lives] = await Promise.all([
    backend.getSettings(),
    backend.choices(),
    backend.hosts(),
    backend.liveAll(),
  ]);
  applyAppearance(settings.appearance);
  applyLanguage(settings.language);
  settingsStore.set(settings);
  choicesStore.set(choices);
  // 後端只對重試用盡而轉為未連線的主機保留斷線原因; 讀取主機清單時這些主機的分頁即為保留.
  atomically(() => {
    updateTabs("kept", (ids) => hosts.filter((h) => h.state === "disconnected" && h.reason !== "").forEach((h) => ids.add(h.id)));
    hostsStore.set(hosts);
  });
  const live: Record<string, Live> = {};
  for (const lv of lives) {
    live[lv.host] = lv;
  }
  liveStore.set(live);
  return () => offs.forEach((off) => off());
}

function patchSettings(patch: Partial<SettingsData>): void {
  const s = settingsStore.get();
  if (s) {
    settingsStore.set({ ...s, ...patch });
  }
}

// 以下為設定的變更. 先更新畫面再寫入後端; 寫入失敗時還原並顯示錯誤.

export async function setAppearance(v: Appearance): Promise<void> {
  const old = settingsStore.get()?.appearance;
  patchSettings({ appearance: v });
  applyAppearance(v);
  try {
    await backend.setAppearance(v);
  } catch (err) {
    if (old) {
      patchSettings({ appearance: old });
      applyAppearance(old);
    }
    reportOperation("", err);
  }
}

export async function setLanguage(v: Language): Promise<void> {
  const old = settingsStore.get()?.language;
  patchSettings({ language: v });
  applyLanguage(v);
  try {
    await backend.setLanguage(v);
  } catch (err) {
    if (old) {
      patchSettings({ language: old });
      applyLanguage(old);
    }
    reportOperation("", err);
  }
}

// setSizeUnits 設定容量單位制, 寫入失敗時還原.
export async function setSizeUnits(v: SizeUnits): Promise<void> {
  const old = settingsStore.get()?.size_units;
  patchSettings({ size_units: v });
  try {
    await backend.setSizeUnits(v);
  } catch (err) {
    if (old) {
      patchSettings({ size_units: old });
    }
    reportOperation("", err);
  }
}

// 每列小卡張數的預設值, 亦為上限.
export const defaultCardsPerRow = 6;

// setCardsPerRow 設定裝置區每列的小卡張數 (1 至 6), 寫入失敗時還原.
export async function setCardsPerRow(n: number): Promise<void> {
  const old = settingsStore.get()?.cards_per_row;
  patchSettings({ cards_per_row: n });
  try {
    await backend.setCardsPerRow(n);
  } catch (err) {
    if (old !== undefined) {
      patchSettings({ cards_per_row: old });
    }
    reportOperation("", err);
  }
}

// useCardsPerRow 回傳裝置區每列的小卡張數; 設定尚未載入, 後端未附此成員或為 0 時回傳預設值.
export function useCardsPerRow(): number {
  const n = useStore(settingsStore, (s) => s?.cards_per_row) ?? 0;
  return n >= 1 ? n : defaultCardsPerRow;
}

// useSizeUnits 回傳目前的容量單位制; 設定變更時使用它的元件重新繪製.
export function useSizeUnits(): SizeUnits {
  return useStore(settingsStore, (s) => s?.size_units) ?? "binary";
}

async function saveSetting<K extends keyof SettingsData>(
  key: K,
  v: SettingsData[K],
  save: () => Promise<void>,
): Promise<void> {
  const old = settingsStore.get()?.[key];
  patchSettings({ [key]: v } as Partial<SettingsData>);
  try {
    await save();
  } catch (err) {
    patchSettings({ [key]: old } as Partial<SettingsData>);
    reportOperation("", err);
  }
}

// monitorSpanStore 為監看畫面的顯示範圍長度 (毫秒), 所有主機共用, 只存在於程式執行期間, 不存入設定檔;
// 每次啟動程式為 1 分鐘, 執行期間使用者的縮放保留, 連上新主機或切換分頁不重設.
export const monitorSpanStore = new Store<number>(60_000);

// setMonitorSpan 變更監看畫面的顯示範圍長度 (毫秒), 所有主機共用.
export function setMonitorSpan(ms: number): void {
  monitorSpanStore.set(Math.round(ms));
}

export function setCurves(v: Curve[]): Promise<void> {
  return saveSetting("curves", v, () => backend.setCurves(v));
}

export function setSystemCurves(v: SystemCurve[]): Promise<void> {
  return saveSetting("system_curves", v, () => backend.setSystemCurves(v));
}

export function setCPUCurves(v: CPUCurve[]): Promise<void> {
  return saveSetting("cpu_curves", v, () => backend.setCPUCurves(v));
}

export function setMemoryCurves(v: MemoryCurve[]): Promise<void> {
  return saveSetting("memory_curves", v, () => backend.setMemoryCurves(v));
}

// setScaleCurve 指定一種小卡右側刻度所屬的曲線; 所有主機, 監看畫面與歷史畫面共用.
export function setScaleCurve(kind: ScaleKind, curve: string): Promise<void> {
  const v = { ...(settingsStore.get()?.scale_curves ?? {}), [kind]: curve };
  return saveSetting("scale_curves", v, () => backend.setScaleCurve(kind, curve));
}

const noScale: Partial<Record<ScaleKind, string>> = {};

// useHostCurves 回傳系統, CPU 與記憶體小卡所畫的曲線; 設定尚未載入時為預設值.
export function useHostCurves(): { system: SystemCurve[]; cpu: CPUCurve[]; memory: MemoryCurve[] } {
  const system = useStore(settingsStore, (s) => s?.system_curves) ?? defaultSystemCurves;
  const cpu = useStore(settingsStore, (s) => s?.cpu_curves) ?? defaultCPUCurves;
  const memory = useStore(settingsStore, (s) => s?.memory_curves) ?? defaultMemoryCurves;
  return useMemo(() => ({ system, cpu, memory }), [system, cpu, memory]);
}

// useScaleCurves 回傳各種小卡記住的右側刻度所屬的曲線, 未曾指定的種類沒有該成員.
export function useScaleCurves(): Partial<Record<ScaleKind, string>> {
  return useStore(settingsStore, (s) => s?.scale_curves) ?? noScale;
}

// setChartsHidden 切換裝置區是否為精簡狀態; 所有主機與歷史畫面共用.
export function setChartsHidden(hidden: boolean): Promise<void> {
  return saveSetting("charts_hidden", hidden, () => backend.setChartsHidden(hidden));
}

// setReadoutBars 切換裝置小卡有固定上限的讀數下方是否顯示細長條; 所有主機與歷史畫面共用.
export function setReadoutBars(on: boolean): Promise<void> {
  return saveSetting("readout_bars", on, () => backend.setReadoutBars(on));
}

// useReadoutBars 回傳裝置小卡的讀數是否顯示細長條; 設定尚未載入或後端未附此成員時為 true, 與預設值相同.
export function useReadoutBars(): boolean {
  return useStore(settingsStore, (s) => s?.readout_bars) !== false;
}

// 曲線線寬 (CSS 像素) 的下限, 上限, 間隔與預設值, 與後端的合法值一致.
export const minLineWidth = 1.5;
export const maxLineWidth = 4;
export const lineWidthStep = 0.5;
export const defaultLineWidth = 1.5;

// setLineWidth 設定裝置曲線圖的曲線線寬; 所有主機與歷史畫面共用.
export function setLineWidth(w: number): Promise<void> {
  return saveSetting("line_width", w, () => backend.setLineWidth(w));
}

// useLineWidth 回傳曲線線寬; 設定尚未載入或後端未附此成員時為預設值.
export function useLineWidth(): number {
  return useStore(settingsStore, (s) => s?.line_width) ?? defaultLineWidth;
}

// setSidebarCollapsed 切換側欄是否收合為窄條.
export function setSidebarCollapsed(collapsed: boolean): Promise<void> {
  return saveSetting("sidebar_collapsed", collapsed, () => backend.setSidebarCollapsed(collapsed));
}

const sortIDs = (ids: Iterable<number>) => [...new Set(ids)].sort((a, b) => a - b);

// setHiddenDevices 以 hidden 取代一台主機隱藏的裝置; 監看畫面與歷史畫面共用. 沒有隱藏任何
// 裝置時清除該主機的記錄.
export async function setHiddenDevices(hostID: string, hidden: HiddenDevices): Promise<void> {
  const h: HiddenDevices = { system: hidden.system, cpus: sortIDs(hidden.cpus ?? []), memory: hidden.memory, gpus: sortIDs(hidden.gpus ?? []) };
  const all = { ...(settingsStore.get()?.hidden_devices ?? {}) };
  if (!h.system && (h.cpus?.length ?? 0) === 0 && !h.memory && (h.gpus?.length ?? 0) === 0) {
    delete all[hostID];
  } else {
    all[hostID] = h;
  }
  await saveSetting("hidden_devices", all, () => backend.setHiddenDevices(hostID, h));
}

// setLogicalCPUCurves 以 ids (依加入的先後) 取代一台主機已加入曲線圖的邏輯 CPU; 監看畫面與
// 歷史畫面共用.
export async function setLogicalCPUCurves(hostID: string, ids: number[]): Promise<void> {
  const all = { ...(settingsStore.get()?.logical_cpu_curves ?? {}) };
  if (ids.length === 0) {
    delete all[hostID];
  } else {
    all[hostID] = ids;
  }
  await saveSetting("logical_cpu_curves", all, () => backend.setLogicalCPUCurves(hostID, ids));
}

// setProcessesCollapsed 記住一台主機的程序卡片是否收合; 監看畫面與歷史畫面共用.
export async function setProcessesCollapsed(hostID: string, collapsed: boolean): Promise<void> {
  const ids = new Set(settingsStore.get()?.collapsed_procs ?? []);
  if (collapsed) {
    ids.add(hostID);
  } else {
    ids.delete(hostID);
  }
  await saveSetting("collapsed_procs", [...ids].sort(), () => backend.setProcessesCollapsed(hostID, collapsed));
}

// setMaximaCollapsed 記住一台主機在歷史畫面的最大值卡片是否收合.
export async function setMaximaCollapsed(hostID: string, collapsed: boolean): Promise<void> {
  const ids = new Set(settingsStore.get()?.collapsed_maxima ?? []);
  if (collapsed) {
    ids.add(hostID);
  } else {
    ids.delete(hostID);
  }
  await saveSetting("collapsed_maxima", [...ids].sort(), () => backend.setMaximaCollapsed(hostID, collapsed));
}

// defaultProcSort 為程序卡片的預設排序方式, 依 PID 遞增.
export const defaultProcSort: ProcSort = { column: "pid", order: "asc" };

// normalizeProcFilter 去除文字條件的前後空白, GPU 編號去除重複並由小到大排列.
export function normalizeProcFilter(f: ProcFilter): ProcFilter {
  return {
    gpus: sortIDs(f.gpus ?? []),
    no_gpu: f.no_gpu,
    user: f.user.trim(),
    command: f.command.trim(),
  };
}

// procFilterEmpty 回傳過濾條件是否沒有任何條件.
export function procFilterEmpty(f: ProcFilter | undefined): boolean {
  return !f || ((f.gpus?.length ?? 0) === 0 && !f.no_gpu && f.user === "" && f.command === "");
}

// setProcessSort 記住一台主機的程序卡片排序方式; 監看畫面與歷史畫面共用.
export async function setProcessSort(hostID: string, sort: ProcSort): Promise<void> {
  const all = { ...(settingsStore.get()?.proc_sorts ?? {}) };
  if (sort.column === defaultProcSort.column && sort.order === defaultProcSort.order) {
    delete all[hostID];
  } else {
    all[hostID] = sort;
  }
  await saveSetting("proc_sorts", all, () => backend.setProcessSort(hostID, sort));
}

// setProcessFilter 記住一台主機的程序卡片過濾條件; 監看畫面與歷史畫面共用. 沒有任何
// 條件時清除該主機的記錄.
export async function setProcessFilter(hostID: string, filter: ProcFilter): Promise<void> {
  const f = normalizeProcFilter(filter);
  const all = { ...(settingsStore.get()?.proc_filters ?? {}) };
  if (procFilterEmpty(f)) {
    delete all[hostID];
  } else {
    all[hostID] = f;
  }
  await saveSetting("proc_filters", all, () => backend.setProcessFilter(hostID, f));
}

// PinnedProc 為程序卡片中一列置頂的程序, 以 PID 與啟動時刻識別; 只出現於 GPU 程序列表的
// 程序沒有啟動時刻 (null), 以 PID 識別. user, cmd 與 gpus 為置頂期間最後一次取得的使用者,
// 指令與所使用的 GPU, 供程序不在所示的列表中時顯示與過濾.
export interface PinnedProc {
  pid: number;
  start_time: number | null;
  user: string;
  cmd: string;
  gpus: number[];
}

// pinsStore 為各主機置頂的程序, 鍵為主機識別字串, 依置頂的先後排列. 只存在於程式執行
// 期間, 不存入設定檔; 監看畫面與歷史畫面共用.
export const pinsStore = new Store<Record<string, PinnedProc[]>>({});

// samePinned 回傳 a 與 b 是否為同一列: PID 與啟動時刻皆相同.
export function samePinned(a: { pid: number; start_time: number | null }, b: { pid: number; start_time: number | null }): boolean {
  return a.pid === b.pid && a.start_time === b.start_time;
}

function pinOf(p: PinnedProc): PinnedProc {
  return { pid: p.pid, start_time: p.start_time, user: p.user, cmd: p.cmd, gpus: p.gpus };
}

// setPinned 把一台主機的一列程序置頂或解除置頂.
export function setPinned(hostID: string, p: PinnedProc, pinned: boolean): void {
  pinsStore.update((all) => {
    const list = all[hostID] ?? [];
    const rest = list.filter((x) => !samePinned(x, p));
    const next = pinned ? [...rest, pinOf(p)] : rest;
    if (next.length === list.length && !pinned) {
      return all;
    }
    const out = { ...all };
    if (next.length > 0) {
      out[hostID] = next;
    } else {
      delete out[hostID];
    }
    return out;
  });
}

const sameIDs = (a: number[], b: number[]) => a.length === b.length && a.every((v, i) => v === b[i]);

// refreshPinned 以 procs 中取得的使用者, 指令與所使用的 GPU 更新該主機置頂的列; 沒有改變時
// 不更新.
export function refreshPinned(hostID: string, procs: Process[]): void {
  const list = pinsStore.get()[hostID];
  if (!list) {
    return;
  }
  let changed = false;
  const next = list.map((x) => {
    const p = procs.find((q) => samePinned(q, x));
    if (!p) {
      return x;
    }
    const gpus = p.gpus.map((g) => g.gpu);
    if (p.user !== x.user || p.cmd !== x.cmd || !sameIDs(gpus, x.gpus)) {
      changed = true;
      return { ...x, user: p.user, cmd: p.cmd, gpus };
    }
    return x;
  });
  if (changed) {
    pinsStore.update((all) => ({ ...all, [hostID]: next }));
  }
}

// movePins 把置頂由主機識別 from 轉移至 to; to 為 null 時清除.
function movePins(from: string, to: string | null): void {
  const all = pinsStore.get();
  if (!(from in all)) {
    return;
  }
  const out = { ...all };
  if (to !== null) {
    out[to] = all[from];
  }
  delete out[from];
  pinsStore.set(out);
}

// 以下為主機的操作.

export async function addHost(conn: HostConn): Promise<HostStatus> {
  const st = await backend.addHost(conn);
  hostsStore.update((list) => [...list, st]);
  return st;
}

export async function updateHost(id: string, conn: HostConn): Promise<HostStatus> {
  const st = await backend.updateHost(id, conn);
  atomically(() => {
    if (st.id !== id && monitorTabsStore.get().kept.has(id)) {
      updateTabs("kept", (ids) => {
        ids.delete(id);
        ids.add(st.id);
      });
    }
    replaceHost(id, st);
    uiStore.update((u) => ({ ...u, selected: u.selected === id ? st.id : u.selected }));
  });
  if (st.id !== id) {
    liveStore.update((m) => {
      const next = { ...m };
      delete next[id];
      return next;
    });
    // 收合狀態, 隱藏的裝置, 已加入曲線圖的邏輯 CPU 與程序卡片的排序方式及過濾條件由後端
    // 隨主機的識別轉移, 重新讀取設定以取得新的鍵. 置頂不存入設定檔, 於此轉移.
    movePins(id, st.id);
    void refreshSettings();
  }
  return st;
}

export async function removeHost(id: string): Promise<void> {
  try {
    await backend.removeHost(id);
  } catch (err) {
    reportOperation(hostsStore.get().find((h) => h.id === id)?.name ?? id, err);
    return;
  }
  atomically(() => {
    hostsStore.update((list) => list.filter((h) => h.id !== id));
    updateTabs("kept", (ids) => ids.delete(id));
  });
  liveStore.update((m) => {
    const next = { ...m };
    delete next[id];
    return next;
  });
  movePins(id, null);
  void refreshSettings();
}

// connect 為側欄 "連線" 的行為: 立即為該主機建立分頁 (保留的分頁轉為一般分頁), 並於主區域
// 顯示監看畫面與該分頁, 再要求後端連線. 要求失敗時移除該分頁.
export async function connect(id: string): Promise<void> {
  atomically(() => {
    updateTabs("leaving", (ids) => ids.delete(id));
    updateTabs("kept", (ids) => ids.delete(id));
    updateTabs("opening", (ids) => ids.add(id));
  });
  uiStore.update((u) => ({ ...u, page: "monitor", settingsOpen: false, selected: id }));
  try {
    await backend.connect(id);
  } catch (err) {
    updateTabs("opening", (ids) => ids.delete(id));
    reportOperation(hostsStore.get().find((h) => h.id === id)?.name ?? id, err);
  }
}

// disconnect 為側欄 "中斷連線" 的行為: 立即移除該主機的分頁, 再要求後端中斷連線. 要求失敗時
// 恢復該分頁.
export async function disconnect(id: string): Promise<void> {
  updateTabs("kept", (ids) => ids.delete(id));
  updateTabs("leaving", (ids) => ids.add(id));
  try {
    await backend.disconnect(id);
  } catch (err) {
    updateTabs("leaving", (ids) => ids.delete(id));
    reportOperation(hostsStore.get().find((h) => h.id === id)?.name ?? id, err);
    return;
  }
  // 後端已回報未連線時 leaving 已清除; 主機原本即未連線而不會再有回報時於此清除.
  if (hostsStore.get().find((h) => h.id === id)?.state === "disconnected") {
    updateTabs("leaving", (ids) => ids.delete(id));
  }
}

// closeTab 關閉保留的分頁.
export function closeTab(id: string): void {
  updateTabs("kept", (ids) => ids.delete(id));
}

// 以下為畫面的切換.

// showPage 於主區域顯示 page 並關閉設定頁面.
export function showPage(page: Page): void {
  uiStore.update((u) => ({ ...u, page, settingsOpen: false }));
}

// openSettings 開啟設定頁面, 覆蓋於主區域底層的畫面之上; 已開啟時不做任何改變.
export function openSettings(): void {
  uiStore.update((u) => (u.settingsOpen ? u : { ...u, settingsOpen: true }));
}

// closeSettings 關閉設定頁面, 底層的畫面以原狀態重新顯示.
export function closeSettings(): void {
  uiStore.update((u) => (u.settingsOpen ? { ...u, settingsOpen: false } : u));
}

// selectHost 於主區域顯示監看畫面 (同時關閉設定頁面) 並切換至該主機的分頁; 該主機沒有分頁時不做任何改變.
export function selectHost(id: string): void {
  const h = hostsStore.get().find((x) => x.id === id);
  if (!h || !hasTab(h, monitorTabsStore.get())) {
    return;
  }
  uiStore.update((u) => ({ ...u, page: "monitor", settingsOpen: false, selected: id }));
}

// showRecordings 為側欄 "記錄檔" 的行為: 顯示記錄檔畫面並關閉設定頁面.
export function showRecordings(): void {
  showPage("recordings");
}

// openRecording 開啟 path 的記錄檔並顯示歷史畫面.
export function openRecording(path: string): void {
  historyStore.set({ ...closedHistory, path });
  showPage("history");
}

// reopenTrimmed 於裁剪完成後讓歷史畫面改為顯示 path (host 主機的檔案): 顯示範圍為整個檔案, 固定時刻
// 與最大值的選取清除, 歷史畫面整個重新建立; 由歷史畫面返回時, 該檔案為其主機卡片中唯一選取的列.
export function reopenTrimmed(host: string, path: string): void {
  recordingsListStore.update((r) => ({ ...r, sole: { host, path } }));
  historyStore.update((h) => ({ ...closedHistory, path, reload: h.reload + 1 }));
}

// reloadHistory 使歷史畫面整個重新建立, 其餘狀態不變; 用於進行中的讀取已被中斷時.
export function reloadHistory(): void {
  historyStore.update((h) => ({ ...h, reload: h.reload + 1 }));
}

// setRecordingsHost 記住記錄檔畫面展開的主機卡片, 見 SettingsData.recordings_host.
export function setRecordingsHost(host: string): Promise<void> {
  return saveSetting("recordings_host", host, () => backend.setRecordingsHost(host));
}

// setExportImage 設定匯出的圖片包含的內容.
export function setExportImage(v: ExportImage): Promise<void> {
  return saveSetting("export_image", v, () => backend.setExportImage(v));
}

const allExport: ExportImage = { host: true, address: true, time_range: true, description: true, readouts: true };

// useExportImage 回傳匯出的圖片包含的內容; 設定尚未載入時為全部勾選, 與預設值相同.
export function useExportImage(): ExportImage {
  return useStore(settingsStore, (s) => s?.export_image) ?? allExport;
}

export function setHistoryLeft(left: number): void {
  historyStore.update((h) => ({ ...h, left }));
}

// setHistorySpan 變更歷史畫面的顯示範圍長度 (毫秒) 與是否處於顯示全部狀態.
export function setHistorySpan(ms: number, all: boolean): void {
  const v = Math.round(ms);
  historyStore.update((h) => (h.spanMS === v && h.all === all ? h : { ...h, spanMS: v, all }));
}

// setHistoryPinned 設定歷史畫面的固定時刻, null 為清除. 最大值卡片的選取隨之解除.
export function setHistoryPinned(pinned: number | null): void {
  historyStore.update((h) => (h.pinned === pinned && h.maxSel === null ? h : { ...h, pinned, maxSel: null }));
}

// selectHistoryMax 選取最大值卡片的一格, 並把固定時刻設為所選出現處的時刻 t.
export function selectHistoryMax(sel: MaxSelection, t: number): void {
  historyStore.update((h) => ({ ...h, pinned: t, maxSel: sel }));
}

// clearHistoryMaxSel 解除最大值卡片的選取, 固定時刻保留; 用於所選的裝置被隱藏時.
export function clearHistoryMaxSel(): void {
  historyStore.update((h) => (h.maxSel === null ? h : { ...h, maxSel: null }));
}

// reportOperationFailure 把某項操作失敗的原因顯示於錯誤視窗.
export function reportOperationFailure(name: string, error: ServiceError): void {
  operationErrorsStore.update((list) => [...list, { name, error }]);
}

// answerHostKey 送出主機金鑰的回覆 (accept 為真即同意繼續連線) 並關閉該視窗. 詢問已失效時
// 後端回傳錯誤, 視窗已關閉, 忽略.
export function answerHostKey(id: string, accept: boolean): void {
  hostKeysStore.update((list) => list.filter((k) => k.id !== id));
  void backend.answerHostKey(id, accept).catch(() => undefined);
}

// answerKeySetup 送出免密碼登入詢問的回覆並關閉該視窗.
export function answerKeySetup(id: string, choice: KeySetupChoice): void {
  keySetupsStore.update((list) => list.filter((k) => k.id !== id));
  void backend.answerKeySetup(id, choice).catch(() => undefined);
}

// dismissKeyResult 關閉免密碼登入的結果視窗.
export function dismissKeyResult(id: string): void {
  keyResultsStore.update((list) => list.filter((k) => k.id !== id));
}

// confirmUpload 送出上傳通知的確認並關閉該通知視窗.
export function confirmUpload(id: string): void {
  uploadsStore.update((list) => list.filter((n) => n.id !== id));
  void backend.confirmUpload(id).catch(() => undefined);
}

export function dismissConnectErrors(): void {
  connectErrorsStore.set([]);
}

export function dismissOperationErrors(): void {
  operationErrorsStore.set([]);
}

// confirmQuit 為結束確認視窗的 "結束": 關閉視窗並結束程式, 所有連線隨之中斷.
export function confirmQuit(): void {
  quitStore.set(null);
  void backend.confirmQuit().catch(() => undefined);
}

export function cancelQuit(): void {
  quitStore.set(null);
}
