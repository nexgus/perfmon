import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import type { CPU, Device, Process, ProcColumn, ProcFilter, ProcSort } from "../api/types";
import { FloatTip } from "../components/FloatTip";
import { MaximizeButton } from "../components/MaximizeButton";
import { ChevronDown, ChevronRight, CloseIcon, FilterIcon, SortIcon } from "../components/Icons";
import { ProcessFilterDialog } from "../dialogs/ProcessFilterDialog";
import { bytesUnit, memGiga, memGigaKey } from "../format";
import { useT, type MessageKey } from "../i18n";
import {
  defaultProcSort,
  pinsStore,
  procFilterEmpty,
  refreshPinned,
  samePinned,
  setPinned,
  setProcessFilter,
  setProcessSort,
  settingsStore,
  useSizeUnits,
  type PinnedProc,
} from "../state/app";
import type { CardZoom } from "../state/maximize";
import { useStore } from "../state/store";

// Column 為表格中可排序的欄位, 依顯示順序排列. num 為數值欄, 靠右對齊; group 為所屬的組,
// DEVICE 欄不屬於任何組; className 為 grp-start 者為 GPU 組的第一欄, 其左側為兩組之間的分隔線.
interface Column {
  id: ProcColumn;
  label: MessageKey;
  num?: boolean;
  group?: "cpu" | "gpu";
  className?: string;
}

const columns: Column[] = [
  { id: "pid", label: "proc.pid", num: true },
  { id: "user", label: "proc.user" },
  { id: "device", label: "proc.device" },
  { id: "cpu_util", label: "proc.util", num: true, group: "cpu" },
  { id: "cpu_mem", label: "proc.mem", num: true, group: "cpu" },
  { id: "gpu_util", label: "proc.util", num: true, group: "gpu", className: "grp-start" },
  { id: "gpu_mem", label: "proc.mem", num: true, group: "gpu" },
  { id: "command", label: "proc.cmd", className: "col-cmd" },
];

// usageColumns 為置頂而不在所示程序中的列合併為一格的欄位, 即 CPU 組的 UTIL 至 GPU 組的 MEM.
// DEVICE 欄不在其中, 該類列的 DEVICE 欄仍顯示置頂期間記下的裝置.
const usageColumns: ProcColumn[] = ["cpu_util", "cpu_mem", "gpu_util", "gpu_mem"];

// Row 為表格的一列. pinned 為置頂的列; missing 為置頂而不在傳入的程序清單中的列, 其使用者,
// 指令與所使用的 GPU 為置頂期間最後一次取得的內容, 沒有用量, DEVICE 欄以淡色顯示.
interface Row extends Process {
  key: string;
  pinned: boolean;
  missing: boolean;
}

function compareText(a: string, b: string): number {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  return x < y ? -1 : x > y ? 1 : 0;
}

// nullsLast 比較兩個可能沒有數值的值: 沒有數值者不論方向排在最後, 其餘依 dir 的方向.
function nullsLast(x: number | null, y: number | null, dir: number): number {
  if (x === null || y === null) {
    return x === y ? 0 : x === null ? 1 : -1;
  }
  return dir * (x - y);
}

// gpuRank 回傳依 DEVICE 欄或 GPU 組的欄位排序時的分組: 未使用 GPU 的程序不論方向排在最後.
const gpuRank = (p: Process) => (p.gpus.length === 0 ? 1 : 0);

// sortProcs 回傳依 sort 排序後的新陣列. 數值相同時依 PID 遞增, PID 亦相同時依啟動時刻遞增.
// 沒有使用率與記憶體為 N/A 的程序於各自的排序欄位不論方向排在最後; 依 DEVICE 欄或 GPU 組的
// 欄位排序時, 未使用 GPU 的程序不論方向亦排在最後. DEVICE 欄依程序所使用的最小 GPU 編號排序,
// 同一主機各列的 CPU 部分相同, 不參與比較. USER 與 COMMAND 不分大小寫.
function sortProcs<T extends Process>(procs: T[], sort: ProcSort): T[] {
  const dir = sort.order === "desc" ? -1 : 1;
  const primary = (a: Process, b: Process): number => {
    switch (sort.column) {
      case "pid":
        return dir * (a.pid - b.pid);
      case "user":
        return dir * compareText(a.user, b.user);
      case "command":
        return dir * compareText(a.cmd, b.cmd);
      case "cpu_util":
        return nullsLast(a.cpu_util, b.cpu_util, dir);
      case "cpu_mem":
        return nullsLast(a.cpu_mem, b.cpu_mem, dir);
      case "device":
        return gpuRank(a) - gpuRank(b) || dir * ((a.gpus[0]?.gpu ?? 0) - (b.gpus[0]?.gpu ?? 0));
      case "gpu_util":
        return gpuRank(a) - gpuRank(b) || nullsLast(a.gpu_util, b.gpu_util, dir);
      case "gpu_mem":
        return gpuRank(a) - gpuRank(b) || nullsLast(a.gpu_mem, b.gpu_mem, dir);
    }
    return 0;
  };
  const start = (p: Process) => p.start_time ?? Number.MAX_SAFE_INTEGER;
  return [...procs].sort((a, b) => primary(a, b) || a.pid - b.pid || start(a) - start(b));
}

// GpuCondition 為實際套用的 GPU 條件: gpus 為勾選而屬於目前 GPU 的編號, noGPU 為 "No GPU"
// 是否勾選.
interface GpuCondition {
  gpus: number[];
  noGPU: boolean;
}

// gpuCondition 回傳實際套用的 GPU 條件. 主機沒有 GPU 時不套用; 已儲存的編號中不屬於目前
// GPU 者捨棄, 捨棄後沒有任何勾選的項目時視為沒有 GPU 條件.
function gpuCondition(f: ProcFilter | undefined, gpus: Device[]): GpuCondition | null {
  if (!f || gpus.length === 0) {
    return null;
  }
  const ids = new Set(gpus.map((g) => g.id));
  const kept = [...new Set(f.gpus ?? [])].filter((id) => ids.has(id)).sort((a, b) => a - b);
  if (kept.length === 0 && !f.no_gpu) {
    return null;
  }
  return { gpus: kept, noGPU: f.no_gpu };
}

// filterProcs 回傳符合全部條件的程序. 未設定的條件不參與過濾; 文字條件為部分相符,
// 不分大小寫. 程序使用的 GPU 中任一張被勾選, 或未使用 GPU 而 "No GPU" 被勾選, 即符合
// GPU 條件.
function filterProcs<T extends Process>(procs: T[], f: ProcFilter | undefined, cond: GpuCondition | null): T[] {
  if (procFilterEmpty(f) || !f) {
    return procs;
  }
  const gpus = cond ? new Set(cond.gpus) : null;
  const user = f.user.toLowerCase();
  const command = f.command.toLowerCase();
  return procs.filter(
    (p) =>
      (!cond || (p.gpus.length === 0 ? cond.noGPU : p.gpus.some((g) => gpus?.has(g.gpu)))) &&
      (user === "" || p.user.toLowerCase().includes(user)) &&
      (command === "" || p.cmd.toLowerCase().includes(command)),
  );
}

// FilterChip 為一項過濾條件的標籤; 按下 ✕ 立即清除該條件.
function FilterChip({ name, value, onRemove }: { name: string; value: string; onRemove: () => void }) {
  const t = useT();
  return (
    <span className="filter-chip">
      <span className="filter-chip-name">{name}</span>
      <span className="filter-chip-value mono" title={value}>
        {value}
      </span>
      <button
        type="button"
        className="filter-chip-remove"
        aria-label={t("proc.removeFilter")}
        title={t("proc.removeFilter")}
        onClick={onRemove}
      >
        <CloseIcon />
      </button>
    </span>
  );
}

const noPins: PinnedProc[] = [];

// 方框的切換由所在的列處理 (含鍵盤操作時由方框送出的點擊事件), 方框本身不處理變更.
const noop = () => {};

function rowKey(p: { pid: number; start_time: number | null }): string {
  return `${p.pid}:${p.start_time ?? "-"}`;
}

// buildRows 回傳過濾與排序後的列. 置頂的列在前, 未置頂的列在後, 兩者各自依 sort 排列;
// 依 CPU 組的 UTIL 至 GPU 組的 MEM 四欄排序時, 不在清單中的置頂列不論方向皆排在置頂的列的最後;
// 依 DEVICE 欄排序時, 該類列與其他置頂列一同排序.
function buildRows(procs: Process[], pins: PinnedProc[], filter: ProcFilter | undefined, cond: GpuCondition | null, sort: ProcSort): Row[] {
  const rows: Row[] = procs.map((p) => ({ ...p, key: rowKey(p), pinned: pins.some((x) => samePinned(x, p)), missing: false }));
  for (const x of pins) {
    if (!procs.some((p) => samePinned(x, p))) {
      rows.push({
        pid: x.pid,
        start_time: x.start_time,
        user: x.user,
        cmd: x.cmd,
        cpu_util: null,
        cpu_mem: null,
        gpus: x.gpus.map((gpu) => ({ gpu, util: null, mem: null })),
        gpu_util: null,
        gpu_mem: null,
        key: rowKey(x),
        pinned: true,
        missing: true,
      });
    }
  }
  const shown = filterProcs(rows, filter, cond);
  const pinned = shown.filter((r) => r.pinned);
  const top = usageColumns.includes(sort.column)
    ? [...sortProcs(pinned.filter((r) => !r.missing), sort), ...sortProcs(pinned.filter((r) => r.missing), sort)]
    : sortProcs(pinned, sort);
  return [...top, ...sortProcs(shown.filter((r) => !r.pinned), sort)];
}

// Measured 為一段指令的字元與各字元左緣的位置 (像素); prefix 比 chars 多一項, 末項為全長.
interface Measured {
  chars: string[];
  prefix: number[];
}

// 指令的寬度以 canvas 依指令欄的字型量測, 依字型與指令快取. 字型載入完成後清除快取.
let measureCtx: CanvasRenderingContext2D | null = null;
const measureCache = new Map<string, Map<string, Measured>>();
const measureCacheLimit = 4000;

function measureText(font: string, text: string): Measured {
  let byFont = measureCache.get(font);
  if (!byFont) {
    byFont = new Map();
    measureCache.set(font, byFont);
  }
  const hit = byFont.get(text);
  if (hit) {
    return hit;
  }
  if (!measureCtx) {
    measureCtx = document.createElement("canvas").getContext("2d");
  }
  const chars = Array.from(text);
  const prefix = [0];
  if (measureCtx) {
    measureCtx.font = font;
    for (const c of chars) {
      prefix.push(prefix[prefix.length - 1] + measureCtx.measureText(c).width);
    }
  }
  if (byFont.size >= measureCacheLimit) {
    byFont.clear();
  }
  const m = { chars, prefix };
  byFont.set(text, m);
  return m;
}

const ellipsis = "...";

// clipCommand 回傳指令於捲動位置 x (像素) 時顯示的文字. 可完整顯示的指令原樣回傳; 否則
// 該列捲動至指令結尾即停止, 被截斷的一端以省略號取代, 只顯示完整落在欄內的字元, 不露出
// 被裁切的殘字. inner 為指令欄可放置文字的寬度, ell 為省略號的寬度.
function clipCommand(m: Measured, inner: number, x: number, ell: number): string {
  const total = m.prefix[m.chars.length];
  if (total <= inner) {
    return m.chars.join("");
  }
  const end = total - inner;
  let ox = Math.min(Math.max(x, 0), end);
  if (ox < 0.5) {
    ox = 0;
  } else if (ox > end - 0.5) {
    ox = end;
  }
  const left = ox > 0;
  const right = ox < end;
  const from = ox + (left ? ell : 0);
  const to = ox + inner - (right ? ell : 0);
  if (to < from) {
    return ell <= inner ? ellipsis : "";
  }
  const eps = 0.01;
  let i = 0;
  while (i < m.chars.length && m.prefix[i] < from - eps) {
    i++;
  }
  let j = i;
  while (j < m.chars.length && m.prefix[j + 1] <= to + eps) {
    j++;
  }
  return (left ? ellipsis : "") + m.chars.slice(i, j).join("") + (right ? ellipsis : "");
}

// Geo 為指令欄的位置與尺寸 (像素): left 為欄左緣相對於表格內容區左緣的距離, width 為欄寬,
// inner 為扣除左右留白並保留 1 像素餘裕後可放置文字的寬度, font 為指令欄的字型.
interface Geo {
  left: number;
  width: number;
  inner: number;
  font: string;
}

function sameGeo(a: Geo | null, b: Geo): boolean {
  return !!a && a.left === b.left && a.width === b.width && a.inner === b.inner && a.font === b.font;
}

const procsTarget = { card: "procs" } as const;

// Grown 為指令欄以外各欄出現過的最大內容寬度 (像素); token 為計算時的主機, 語言, 容量單位與字型,
// 改變時重新計算. 見 ProcessTable 的 grown.
interface Grown {
  token: string;
  w: Partial<Record<ProcColumn, number>>;
}

const noGrown: Grown["w"] = {};

// dragSlop 為按下與放開滑鼠之間的位移上限 (像素), 超過即視為拖曳.
const dragSlop = 4;

// wheelLine 為滾輪以行為單位時每行換算的像素.
const wheelLine = 16;

// ProcessTable 為一台主機的程序卡片. hostID 為排序方式, 過濾條件與置頂所屬主機的識別字串,
// gpus 為該主機的 GPU, 供過濾視窗列出. title 由呼叫端提供, 例如重新連線中時附上最後收到的
// 時刻. emptyText 為沒有程序時的說明, missingText 為置頂的程序不在 procs 中時的說明,
// 兩者省略時皆用監看畫面的說明. 點選標題切換收合, 收合後只留標題列, 標題列的過濾條件標籤
// 與 "Filter" 按鍵照常可用. 表頭分兩層, 上層為 CPU 與 GPU 兩組的組名, 各橫跨該組的 UTIL 與
// MEM 兩欄, Pin to top, PID, USER 與 DEVICE 四欄的上層留空; 兩組之間以直線分隔.
// 按下欄位名稱依該欄排序, 再按一次反轉方向. 點擊列上任何位置 (含第一欄的方框) 切換該列的
// 置頂, 置頂的列排在最前; 置頂的程序不在 procs 中時, 該列仍以記下的內容顯示 DEVICE 欄,
// CPU 組的 UTIL 至 GPU 組的 MEM 四欄合併為一格顯示 missingText. cpus 為該主機的實體 CPU,
// 供 DEVICE 欄的 CPU 部分使用, 同一主機各列相同; 只有一顆時為該顆的標籤, 兩顆以上為
// "N CPUs" 標籤 (無提示框), 沒有實體 CPU 資料時不列 CPU 部分. DEVICE 欄的 GPU 部分, 一張
// 為該張的標籤, 兩張以上為 "N GPUs" 標籤. 使用兩張以上 GPU 的程序, "N GPUs" 標籤與 GPU 組的
// UTIL 與 MEM 兩格皆有虛線底線, 滑鼠停留時以自行繪製的提示框列出各 GPU 的用量. 表格內容區
// 隨卡片伸縮, 最小為 5.5 列高, 列數超出時於卡片內上下捲動; 置頂的列與表頭同在內容區上方的置頂區,
// 不隨清單捲動, 置頂區的高度至多為內容區高度減去 2 列, 超過時置頂區自己捲動, 置頂區最後一列的下緣
// 以強調色細線與清單區隔. 置頂區與清單為兩個表格, 欄寬由 grown 保持相同, 指令欄的水平捲動同時作用於
// 兩者. 點選一列切換置頂時, 清單的捲動位置由程式保持 (見 keepListScroll). 指令超出欄寬時只有指令欄左右捲動,
// 各列共用同一個捲動位置, 捲軸位於指令欄的正下方. 標題列的最右端為放大按鍵. zoom 存在時此卡片
// 為放大的卡片: 一律展開而不改變所記住的收合狀態, 標題沒有收合箭頭, 點選沒有作用; 標題列最左端
// 為來源標示, 放大按鍵改為還原按鍵, 其左側為時間控制項. 監看畫面與歷史畫面共用.
export const ProcessTable = memo(function ProcessTable({
  hostID,
  cpus,
  gpus,
  title,
  procs,
  emptyText,
  missingText,
  collapsed: storedCollapsed,
  onToggle,
  zoom,
}: {
  hostID: string;
  cpus: CPU[];
  gpus: Device[];
  title: string;
  procs: Process[];
  emptyText?: string;
  missingText?: string;
  collapsed: boolean;
  onToggle: (collapsed: boolean) => void;
  zoom?: CardZoom | null;
}) {
  const t = useT();
  const collapsed = storedCollapsed && !zoom;
  const sort = useStore(settingsStore, (s) => s?.proc_sorts?.[hostID]) ?? defaultProcSort;
  const filter = useStore(settingsStore, (s) => s?.proc_filters?.[hostID]);
  const pins = useStore(pinsStore, (s) => s[hostID]) ?? noPins;
  const units = useSizeUnits();
  const [filtering, setFiltering] = useState(false);
  const cond = useMemo(() => gpuCondition(filter, gpus), [filter, gpus]);
  const shown = useMemo(() => buildRows(procs, pins, filter, cond, sort), [procs, pins, filter, cond, sort]);

  useEffect(() => refreshPinned(hostID, procs), [hostID, procs, pins]);

  // 按下滑鼠時的位置; 放開時位移超過 dragSlop 像素視為拖曳反白文字, 不切換置頂.
  const downRef = useRef<{ x: number; y: number } | null>(null);
  // 置頂與取消置頂會使清單增減一列, 置頂區的高度亦隨之改變, 清單的捲動位置由程式明確保持: 點選時記下
  // 清單可視範圍內第一列其他的列 (不含被點選的列) 與其距清單上緣的距離, 重新繪製後以同一列為準把
  // 捲動位置調回, 該列因此留在原處; 不依賴瀏覽器引擎對內容增減的預設處理 (各引擎的結果不同).
  const listRef = useRef<HTMLDivElement>(null);
  const anchorRef = useRef<{ key: string; offset: number; pins: PinnedProc[] } | null>(null);
  const keepListScroll = (clicked: string) => {
    const list = listRef.current;
    anchorRef.current = null;
    if (!list) {
      return;
    }
    const top = list.getBoundingClientRect().top + list.clientTop;
    const bottom = top + list.clientHeight;
    for (const tr of list.querySelectorAll<HTMLElement>("tr.row[data-row]")) {
      const r = tr.getBoundingClientRect();
      if (tr.dataset.row !== clicked && r.bottom > top && r.top < bottom) {
        anchorRef.current = { key: tr.dataset.row as string, offset: r.top - top, pins };
        break;
      }
    }
    // 點選沒有造成置頂改變時 (不會重新繪製), 不留下過時的記錄.
    requestAnimationFrame(() => (anchorRef.current = null));
  };
  const onRowClick = (p: Row, e: MouseEvent<HTMLTableRowElement>) => {
    const down = downRef.current;
    downRef.current = null;
    if (down && e.detail > 0 && Math.hypot(e.clientX - down.x, e.clientY - down.y) > dragSlop) {
      return;
    }
    keepListScroll(p.key);
    setPinned(hostID, { pid: p.pid, start_time: p.start_time, user: p.user, cmd: p.cmd, gpus: p.gpus.map((g) => g.gpu) }, !p.pinned);
  };

  // 使用兩張以上 GPU 的程序, "N GPUs" 標籤與 GPU 組的 UTIL, MEM 兩格的提示框. pointerRef 為
  // 游標於視窗內的位置, 游標不在表格上時為 null; tip 為游標下的標籤或儲存格所屬的列與提示框
  // 的位置. 滑鼠移動, 捲動與每次繪製後皆依游標位置重新判斷其下的標籤或儲存格, 使列因排序
  // 移動或內容隨取樣更新時, 提示框永遠描述游標下的列. 判斷結果與目前的提示框相同時不更新
  // 狀態, 滑鼠移動不使表格重新繪製.
  // tipRef 為最後一次交給 setTip 的值. 判斷結果與它比較, 而不在更新函數內與佇列中的狀態
  // 比較: 佇列中可能留有尚未處理的更新, 更新函數收到的舊狀態因而可能不是畫面上的值, 比較
  // 結果永遠不同, 每次繪製後都產生新的狀態而無限重繪.
  const pointerRef = useRef<{ x: number; y: number } | null>(null);
  const [tip, setTip] = useState<{ key: string; x: number; y: number } | null>(null);
  const tipRef = useRef(tip);
  const hitTest = useCallback(() => {
    const p = pointerRef.current;
    const el = p ? document.elementFromPoint(p.x, p.y) : null;
    const key = el?.closest<HTMLElement>("[data-ngpus]")?.dataset.ngpus ?? null;
    const old = tipRef.current;
    const next = key === null || !p ? null : old && old.key === key && old.x === p.x && old.y === p.y ? old : { key, x: p.x, y: p.y };
    if (next !== old) {
      tipRef.current = next;
      setTip(next);
    }
  }, []);
  useLayoutEffect(hitTest);

  // 置頂改變後的第一次繪製, 依 keepListScroll 的記錄把清單的捲動位置調回.
  useLayoutEffect(() => {
    const a = anchorRef.current;
    const list = listRef.current;
    if (!a || !list || a.pins === pins) {
      return;
    }
    anchorRef.current = null;
    const row = Array.from(list.querySelectorAll<HTMLElement>("tr.row[data-row]")).find((tr) => tr.dataset.row === a.key);
    if (row) {
      const top = list.getBoundingClientRect().top + list.clientTop;
      list.scrollTop += row.getBoundingClientRect().top - top - a.offset;
    }
  });

  const bodyRef = useRef<HTMLDivElement>(null);
  const cmdHeadRef = useRef<HTMLTableCellElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const collapsedRef = useRef(collapsed);
  const [geo, setGeo] = useState<Geo | null>(null);
  const [scrollX, setScrollX] = useState(0);
  const [fontEpoch, setFontEpoch] = useState(0);

  // measure 讀取指令欄的位置, 寬度與字型; 沒有指令欄 (卡片收合) 時不變. 量得的值與 geoRef
  // (最後一次交給 setGeo 的值) 相同時不更新狀態, 理由同 tipRef.
  const geoRef = useRef(geo);
  const measure = useCallback(() => {
    const scroll = bodyRef.current;
    const th = cmdHeadRef.current;
    if (!scroll || !th) {
      return;
    }
    const sr = scroll.getBoundingClientRect();
    const hr = th.getBoundingClientRect();
    const hs = getComputedStyle(th);
    const td = scroll.querySelector("td.cmd");
    const cs = td ? getComputedStyle(td) : null;
    const font = cs ? `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}` : "";
    const old = geoRef.current;
    // 沒有任何列時讀不到指令欄的字型, 沿用先前讀到的字型.
    const next: Geo = {
      left: hr.left - sr.left,
      width: hr.width,
      inner: Math.max(0, Math.floor(hr.width - parseFloat(hs.paddingLeft) - parseFloat(hs.paddingRight)) - 1),
      font: font || (old?.font ?? ""),
    };
    if (!sameGeo(old, next)) {
      geoRef.current = next;
      setGeo(next);
    }
  }, []);

  useLayoutEffect(measure);

  useEffect(() => {
    const scroll = bodyRef.current;
    const th = cmdHeadRef.current;
    if (collapsed || !scroll || !th) {
      return;
    }
    const ro = new ResizeObserver(measure);
    ro.observe(scroll);
    ro.observe(th);
    return () => ro.disconnect();
  }, [collapsed, measure]);

  useEffect(() => {
    const fonts = document.fonts;
    if (!fonts) {
      return;
    }
    const onLoad = () => {
      measureCache.clear();
      setFontEpoch((n) => n + 1);
    };
    fonts.addEventListener("loadingdone", onLoad);
    return () => fonts.removeEventListener("loadingdone", onLoad);
  }, []);

  // 各列指令的量測結果, 以及省略號的寬度與捲動範圍.
  const clip = useMemo(() => {
    if (!geo || geo.font === "") {
      return null;
    }
    const ms = shown.map((r) => measureText(geo.font, r.cmd));
    const ell = measureText(geo.font, ellipsis).prefix[ellipsis.length];
    let range = 0;
    for (const m of ms) {
      range = Math.max(range, m.prefix[m.chars.length] - geo.inner);
    }
    return { ms, ell, range: Math.ceil(range) };
    // fontEpoch 於字型載入完成時改變, 使量測結果重新計算.
  }, [shown, geo, fontEpoch]);
  const range = clip?.range ?? 0;
  const x = Math.min(scrollX, range);

  // 指令欄以外各欄的寬度只增不減: grown 為各欄出現過的最大內容寬度 (像素), 由欄位名稱下方不佔高度
  // 的保留元素 (.col-reserve) 撐住, 數值變化或程序增減時各欄因此不縮窄. 置頂區與清單是兩個表格, 兩者的欄位名稱列 (清單的為隱形複本) 皆
  // 帶保留元素並皆被量測, 任一表格的內容較寬即撐開兩者的同一欄, 欄寬因此對齊. 每次繪製後量測各欄, 較記住
  // 的寬度寬時更新; 量得的值與 grownRef (最後一次交給 setGrown 的值) 比較, 理由同 tipRef. 主機,
  // 語言, 容量單位改變或字型載入完成時重新計算.
  const widthToken = `${hostID}|${t.lang}|${units}|${fontEpoch}`;
  const [grown, setGrown] = useState<Grown>({ token: widthToken, w: {} });
  const grownRef = useRef(grown);
  const grownW = grown.token === widthToken ? grown.w : noGrown;
  useLayoutEffect(() => {
    const scroll = bodyRef.current;
    if (!scroll) {
      return;
    }
    const old = grownRef.current;
    const base = old.token === widthToken ? old.w : noGrown;
    let next: Grown["w"] | null = old.token === widthToken ? null : { ...base };
    for (const th of scroll.querySelectorAll<HTMLTableCellElement>("tr.col-row th[data-col]")) {
      const id = th.dataset.col as ProcColumn;
      const cs = getComputedStyle(th);
      const edge = ["paddingLeft", "paddingRight", "borderLeftWidth", "borderRightWidth"] as const;
      const w = edge.reduce((a, k) => a - parseFloat(cs[k]), th.getBoundingClientRect().width);
      if (w > (base[id] ?? 0) + 0.5) {
        next = { ...(next ?? base), [id]: w };
      }
    }
    if (next) {
      const g = { token: widthToken, w: next };
      grownRef.current = g;
      setGrown(g);
    }
  });

  // 捲軸為水平位置的唯一來源, 畫面只讀取其位置, 不於每次繪製後寫回; 寫回會把過時的
  // 位置蓋過使用者拖曳的結果. 唯一的例外是卡片由收合恢復展開, 捲軸重新建立時, 把
  // 先前的位置設定回捲軸一次. 捲動範圍變小時把記住的位置收回至範圍內; 捲軸本身由
  // 瀏覽器收回.
  useLayoutEffect(() => {
    const wasCollapsed = collapsedRef.current;
    collapsedRef.current = collapsed;
    if (scrollX > range) {
      setScrollX(range);
    }
    const bar = barRef.current;
    if (wasCollapsed && !collapsed && bar) {
      bar.scrollLeft = x;
    }
  });

  // 於表格上以觸控板水平捲動或 Shift 加滾輪時捲動指令欄; 上下方向的滾輪維持原行為.
  useEffect(() => {
    const scroll = bodyRef.current;
    if (collapsed || !scroll) {
      return;
    }
    const onWheel = (e: WheelEvent) => {
      const bar = barRef.current;
      let dx = e.deltaX;
      if (e.shiftKey && dx === 0) {
        dx = e.deltaY;
      } else if (Math.abs(dx) <= Math.abs(e.deltaY)) {
        return;
      }
      if (!bar || dx === 0 || bar.scrollWidth <= bar.clientWidth) {
        return;
      }
      if (e.deltaMode === WheelEvent.DOM_DELTA_LINE) {
        dx *= wheelLine;
      } else if (e.deltaMode === WheelEvent.DOM_DELTA_PAGE) {
        dx *= bar.clientWidth;
      }
      bar.scrollLeft += dx;
      e.preventDefault();
    };
    scroll.addEventListener("wheel", onWheel, { passive: false });
    return () => scroll.removeEventListener("wheel", onWheel);
  }, [collapsed]);

  const active = cond !== null || !!filter?.user || !!filter?.command;
  const chips: { key: string; name: string; value: string; clear: Partial<ProcFilter> }[] = [];
  if (cond) {
    const value = [...cond.gpus.map(String), ...(cond.noGPU ? [t("filter.noGpuItem")] : [])].join(", ");
    chips.push({ key: "gpu", name: t("proc.gpu"), value, clear: { gpus: [], no_gpu: false } });
  }
  if (filter?.user) {
    chips.push({ key: "user", name: t("proc.user"), value: filter.user, clear: { user: "" } });
  }
  if (filter?.command) {
    chips.push({ key: "command", name: t("proc.cmd"), value: filter.command, clear: { command: "" } });
  }

  const head = (
    <div className="procs-head">
      {zoom ? (
        <>
          {zoom.source}
          <span className="card-title">
            <span className="ellipsis">{title}</span>
          </span>
        </>
      ) : (
        <button type="button" className="card-title" aria-expanded={!collapsed} onClick={() => onToggle(!collapsed)}>
          {collapsed ? <ChevronRight /> : <ChevronDown />}
          <span className="ellipsis">{title}</span>
        </button>
      )}
      {chips.length > 0 && (
        <div className="filter-chips">
          {chips.map((c) => (
            <FilterChip
              key={c.key}
              name={c.name}
              value={c.value}
              onRemove={() => filter && void setProcessFilter(hostID, { ...filter, ...c.clear })}
            />
          ))}
        </div>
      )}
      <button
        type="button"
        className={`btn btn-sm procs-filter${active ? " btn-on" : ""}`}
        onClick={() => setFiltering(true)}
      >
        <FilterIcon />
        {t("proc.filter")}
      </button>
      {zoom?.controls && <span className="card-zoom-time">{zoom.controls}</span>}
      <MaximizeButton hostID={hostID} target={procsTarget} on={!!zoom} />
    </div>
  );

  const dialog =
    filtering &&
    createPortal(
      <ProcessFilterDialog
        gpus={gpus}
        filter={filter}
        onApply={(f) => void setProcessFilter(hostID, f)}
        onClose={() => setFiltering(false)}
      />,
      document.body,
    );

  if (collapsed) {
    return (
      <section className="card card-collapsed">
        {head}
        {dialog}
      </section>
    );
  }
  const cols = columns.length + 1;
  // reserve 為有上限的數值欄可能的最長寫法的寬度 (ch, 依表格內容的等寬字型): GPU 組的 UTIL 為
  // "100%"; CPU 組的 UTIL 以一個邏輯 CPU 為 100%, 上限為該主機邏輯 CPU 數乘以 100; 兩組的 MEM 依
  // bytesUnit 的寫法, 數字至多 4 位, 為 "9999 GiB" (十進位為 GB, 未達 1 GiB 時為 MiB 或 MB). 沒有
  // 上限的欄不設下限. 實際寫法較長時由 grown 依出現過的最長寫法撐開.
  const logicalCount = cpus.reduce((n, c) => n + c.logical_cpus.length, 0);
  const memCh = Math.max(t(memGigaKey(units), { value: 9999 }).length, t(bytesUnit(0, units).key, { value: 9999 }).length);
  const reserve: Partial<Record<ProcColumn, number>> = {
    cpu_util: t("unit.percent", { value: Math.max(1, logicalCount) * 100 }).length,
    cpu_mem: memCh,
    gpu_util: t("unit.percent", { value: 100 }).length,
    gpu_mem: memCh,
  };
  const usage = (n: number | null, mem: boolean) => {
    if (n === null) {
      return mem ? t("value.na") : "-";
    }
    if (!mem) {
      return `${n}%`;
    }
    const b = bytesUnit(n, units);
    return t(b.key, { value: b.value });
  };
  // DEVICE 欄的 CPU 部分取自主機的實體 CPU, 同一主機各列相同.
  const cpuPart =
    cpus.length === 1 ? (
      <span className="gpu-badge">{t("device.cpu", { id: cpus[0].id })}</span>
    ) : cpus.length > 1 ? (
      <span className="ncount">{t("proc.nCpus", { count: cpus.length })}</span>
    ) : null;
  const tipRow = tip ? shown.find((r) => r.key === tip.key && r.gpus.length > 1) : undefined;
  const pct = (v: number | null) => (v === null ? "-" : t("unit.percent", { value: v }));
  const gib = (v: number | null) => (v === null ? t("value.na") : t(memGigaKey(units), { value: memGiga(v, units) }));
  // 置頂的列固定於表頭下方 (與表頭同在置頂區), 其餘的列在其下的清單中捲動. 清單的表頭是與置頂區
  // 表頭相同的隱形複本, 高度為 0, 只用來使兩個表格的欄寬相同 (見 grown).
  const pinnedRows = shown.filter((r) => r.pinned);
  const listRows = shown.filter((r) => !r.pinned);
  const colRow = (
    <tr className="col-row">
      <th scope="col" className="col-pin">
        {t("proc.pin")}
      </th>
      {columns.map((c) => {
        const on = sort.column === c.id;
        const cls = [c.num ? "num" : "", c.className ?? ""].filter(Boolean).join(" ");
        return (
          <th
            key={c.id}
            ref={c.id === "command" ? cmdHeadRef : undefined}
            scope="col"
            className={cls || undefined}
            data-col={c.id === "command" ? undefined : c.id}
            aria-sort={on ? (sort.order === "asc" ? "ascending" : "descending") : undefined}
          >
            <button
              type="button"
              className={`sort-btn${on ? " on" : ""}`}
              aria-label={c.group ? `${t(c.group === "cpu" ? "proc.groupCpu" : "proc.groupGpu")} ${t(c.label)}` : undefined}
              onClick={() =>
                void setProcessSort(hostID, {
                  column: c.id,
                  order: on && sort.order === "asc" ? "desc" : "asc",
                })
              }
            >
              {t(c.label)}
              <SortIcon up={on && sort.order === "asc"} />
            </button>
            {c.id !== "command" && (
              <span
                className="col-reserve"
                aria-hidden="true"
                style={{
                  width: reserve[c.id] ? `${reserve[c.id]}ch` : undefined,
                  minWidth: grownW[c.id] ? `${grownW[c.id]}px` : undefined,
                }}
              />
            )}
          </th>
        );
      })}
    </tr>
  );
  // 清單表頭的隱形複本: 欄位名稱與保留元素同置頂區的表頭, 不可操作, 不佔高度.
  const ghostRow = (
    <tr className="col-row">
      <th scope="col" className="col-pin">
        <div className="th-clip">{t("proc.pin")}</div>
      </th>
      {columns.map((c) => {
        const cls = [c.num ? "num" : "", c.className ?? ""].filter(Boolean).join(" ");
        return (
          <th key={c.id} scope="col" className={cls || undefined} data-col={c.id === "command" ? undefined : c.id}>
            <div className="th-clip">
              <span className="sort-btn">
                {t(c.label)}
                <SortIcon up={false} />
              </span>
            </div>
            {c.id !== "command" && (
              <span
                className="col-reserve"
                aria-hidden="true"
                style={{
                  width: reserve[c.id] ? `${reserve[c.id]}ch` : undefined,
                  minWidth: grownW[c.id] ? `${grownW[c.id]}px` : undefined,
                }}
              />
            )}
          </th>
        );
      })}
    </tr>
  );
  // renderRow 回傳 shown 中第 i 列 p 的表格列.
  const renderRow = (p: Row, i: number) => {
    const cls = ["row", p.pinned ? "pinned" : "", p.missing ? "missing" : ""].filter(Boolean).join(" ");
    // 只出現於 GPU 程序列表的程序沒有 CPU 組的資料, 兩欄皆顯示 "-".
    const gpuOnly = p.start_time === null;
    const noGPU = p.gpus.length === 0;
    const multiGPU = p.gpus.length > 1;
    return (
      <tr
        key={p.key}
        className={cls}
        data-row={p.key}
        onMouseDown={(e) => {
          downRef.current = { x: e.clientX, y: e.clientY };
        }}
        onClick={(e) => onRowClick(p, e)}
      >
        <td className="pin">
          <input type="checkbox" className="check" checked={p.pinned} aria-label={t("proc.pin")} onChange={noop} />
        </td>
        <td className="num">{p.pid}</td>
        <td>
          <span className="user" title={p.user}>
            {p.user}
          </span>
        </td>
        <td>
          <span className="dev-cell">
            {cpuPart}
            {p.gpus.length === 1 && <span className="gpu-badge">{t("monitor.gpu", { id: p.gpus[0].gpu })}</span>}
            {p.gpus.length > 1 && (
              <span className={p.missing ? "ncount" : "ncount ngpus"} data-ngpus={p.missing ? undefined : p.key}>
                {t("proc.nGpus", { count: p.gpus.length })}
              </span>
            )}
          </span>
        </td>
        {p.missing ? (
          <td colSpan={usageColumns.length} className="not-running">
            {missingText ?? t("monitor.processExited")}
          </td>
        ) : (
          <>
            <td className={`num${gpuOnly || p.cpu_util === null ? " na" : ""}`}>{gpuOnly ? "-" : usage(p.cpu_util, false)}</td>
            <td className={`num${gpuOnly || p.cpu_mem === null ? " na" : ""}`}>{gpuOnly ? "-" : usage(p.cpu_mem, true)}</td>
            <td
              className={`num grp-start${!noGPU && p.gpu_util === null ? " na" : ""}${multiGPU ? " multi-gpu" : ""}`}
              data-ngpus={multiGPU ? p.key : undefined}
            >
              {noGPU ? "" : usage(p.gpu_util, false)}
            </td>
            <td
              className={`num${!noGPU && p.gpu_mem === null ? " na" : ""}${multiGPU ? " multi-gpu" : ""}`}
              data-ngpus={multiGPU ? p.key : undefined}
            >
              {noGPU ? "" : usage(p.gpu_mem, true)}
            </td>
          </>
        )}
        <td className="cmd" title={p.cmd}>
          {clip && geo ? clipCommand(clip.ms[i], geo.inner, x, clip.ell) : p.cmd}
        </td>
      </tr>
    );
  };
  return (
    <section className={zoom ? "card procs card-zoomed" : "card procs"}>
      {head}
      <div
        className="procs-body"
        ref={bodyRef}
        onMouseMove={(e) => {
          pointerRef.current = { x: e.clientX, y: e.clientY };
          hitTest();
        }}
        onMouseLeave={() => {
          pointerRef.current = null;
          hitTest();
        }}
      >
        <div className={pinnedRows.length > 0 ? "procs-top has-pins" : "procs-top"} onScroll={hitTest}>
          <table className="procs-table">
            <thead>
              <tr className="grp-row">
                <th className="col-pin" aria-hidden="true" />
                <th aria-hidden="true" />
                <th aria-hidden="true" />
                <th aria-hidden="true" />
                <th scope="colgroup" colSpan={2} className="grp-name">
                  {t("proc.groupCpu")}
                </th>
                <th scope="colgroup" colSpan={2} className="grp-name grp-start">
                  {t("proc.groupGpu")}
                </th>
                <th aria-hidden="true" />
              </tr>
              {colRow}
            </thead>
            <tbody>{pinnedRows.map((p, i) => renderRow(p, i))}</tbody>
          </table>
        </div>
        <div className="procs-list" ref={listRef} onScroll={hitTest}>
          <table className="procs-table">
            <thead className="ghost" aria-hidden="true" {...({ inert: "" } as object)}>
              {ghostRow}
            </thead>
            <tbody>
              {shown.length === 0 && (
                <tr>
                  <td colSpan={cols} className="procs-empty">
                    {procs.length === 0 && pins.length === 0 ? (emptyText ?? t("monitor.noProcesses")) : t("proc.noMatch")}
                  </td>
                </tr>
              )}
              {listRows.map((p, i) => renderRow(p, pinnedRows.length + i))}
            </tbody>
          </table>
        </div>
      </div>
      {tipRow && tip && (
        <FloatTip x={tip.x} y={tip.y}>
          <div className="ngpus-tip">
            {tipRow.gpus.map((g) => (
              <span key={g.gpu} className="ngpus-tip-row">
                <span>{t("monitor.gpu", { id: g.gpu })}</span>
                <span className="num">{pct(g.util)}</span>
                <span className="num">{gib(g.mem)}</span>
              </span>
            ))}
          </div>
        </FloatTip>
      )}
      <div
        className="procs-hbar"
        ref={barRef}
        style={{
          marginLeft: geo?.left ?? 0,
          width: geo?.width ?? 0,
          visibility: range > 0 ? "visible" : "hidden",
        }}
        onScroll={(e) => setScrollX(e.currentTarget.scrollLeft)}
      >
        <div className="procs-hbar-fill" style={{ width: (geo?.width ?? 0) + range }} />
      </div>
      {dialog}
    </section>
  );
});
