// 裝置區: 各裝置的小卡排成多列, 右端為裝置清單按鍵與重設排列按鍵. 顯示曲線圖時每個裝置一張
// 裝置小卡, 可移動並調整寬度, 列高與裝置區的高度 (見 devices/layout.ts); 精簡狀態時每個裝置
// 一張只有主要數值的精簡小卡. 監看畫面與歷史畫面共用.
import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { Devices } from "../api/types";
import { Chart, ChartLegend, type ChartData, type ChartEdge, type ChartLegendExtra, type ChartMarks, type ChartSeries } from "../chart/Chart";
import type { SharedHover } from "../chart/hoverStore";
import { EyeIcon, EyeOffIcon, GripIcon, ResetLayoutIcon } from "../components/Icons";
import { useT, type Translator } from "../i18n";
import { setChartsHidden, setHiddenDevices, type DeviceKey } from "../state/app";
import type { Store } from "../state/store";
import {
  COMPACT_CARD_MIN,
  DEV_CARD_MIN,
  DEV_GAP,
  displayRows,
  moveCard,
  resetHostLayout,
  setHostLayout,
  shownOrder,
  snapshot,
  useHostLayout,
  type DisplayRow,
  type DropTarget,
  type HostLayout,
  type LayoutRow,
  type Measured,
} from "./layout";
import {
  deviceLabel,
  deviceList,
  deviceName,
  isHidden,
  toggleLogicalCurve,
  useHidden,
  withHidden,
  type DeviceInfo,
  type LogicalPick,
  type Readings,
} from "./model";
import { Bar, CpuReadouts, GpuReadouts, MemReadouts, ramPercent } from "./Readouts";

// DeviceChartProps 為同一畫面所有曲線圖共用的參數, 意義見 Chart 的同名參數.
export interface DeviceChartProps {
  from: number;
  to: number;
  data: ChartData | null;
  hoverStore: Store<SharedHover>;
  cursorDate?: boolean;
  pinned?: number | null;
  onPin?: (t: number) => void;
  edge?: ChartEdge;
  onZoom?: (factor: number, at: number) => void;
}

// DeviceMarks 為歷史畫面選取最大值時, 該裝置的曲線圖頂端的出現處標記與其圖例項.
export interface DeviceMarks {
  device: DeviceKey;
  marks: ChartMarks;
  legend: ChartLegendExtra;
}

export interface DeviceAreaProps {
  // hostID 為隱藏狀態, 邏輯 CPU 曲線與排列所屬主機的識別字串.
  hostID: string;
  devices: Devices;
  readings: Readings;
  // compact 為真時為精簡狀態. fill 為真 (程序卡片收合) 時裝置區延伸至內容區底部.
  compact: boolean;
  fill: boolean;
  chart: DeviceChartProps;
  // series 為各裝置的曲線, 以裝置的識別為鍵.
  series: Map<DeviceKey, ChartSeries[]>;
  marks: DeviceMarks | null;
  logical: { picks: Map<number, LogicalPick[]>; max: number };
  // onWidth 回傳回報某張小卡曲線圖寬度的函數.
  onWidth: (key: DeviceKey) => (w: number) => void;
}

const noSeries: ChartSeries[] = [];
const noPicks: LogicalPick[] = [];

// PLOT_MIN 為曲線圖繪圖區的最小高度, 與 .chart 的 grid-template-rows 相同. 小卡中只有繪圖區
// 的高度可伸縮, 小卡的最小高度因此為目前高度減去繪圖區多出最小高度的部分.
const PLOT_MIN = 92;
// 按下標題列後移動超過此距離 (像素) 才開始移動小卡, 未超過就放開不改變排列.
const DRAG_THRESHOLD = 4;
// 拖曳中游標位於某列頂端或底端此距離 (像素, 至多為列高的 20%) 之內時, 小卡自成一列.
const NEW_ROW_ZONE = 24;

// legendValues 回傳一張小卡圖例各曲線的數值文字, 以曲線的 key 為鍵, 取自該小卡讀數所示的時刻,
// 讀數與圖例因此永遠是同一時刻的數值. 取不到時為 null.
function legendValues(d: DeviceInfo, r: Readings, t: Translator): Record<string, string | null> {
  const pct = (v: number | null | undefined) => (v === null || v === undefined ? null : t("unit.percent", { value: v }));
  const with_ = (key: "unit.celsius" | "unit.watt" | "unit.mhz", v: number | null | undefined) =>
    v === null || v === undefined ? null : t(key, { value: v });
  if (d.kind === "cpu") {
    const c = r.cpu(d.id);
    const out: Record<string, string | null> = { util: pct(c?.util) };
    d.cpu?.logical_cpus.forEach((id, k) => {
      out[`logical:${id}`] = pct(c?.logical[k]);
    });
    return out;
  }
  if (d.kind === "mem") {
    return { ram: pct(ramPercent(r.memory)) };
  }
  const g = r.gpu(d.id);
  const total = d.gpu?.mem_total;
  const used = g?.mem_used;
  return {
    util: pct(g?.util),
    sm_util: pct(g?.sm_util),
    sm_occupancy: pct(g?.sm_occupancy),
    tensor_util: pct(g?.tensor_util),
    mem: used !== null && used !== undefined && total ? pct(Math.round((used / total) * 100)) : null,
    temp: with_("unit.celsius", g?.temp),
    fan: pct(g?.fan),
    power: with_("unit.watt", g?.power_w),
    clock_gpu: with_("unit.mhz", g?.clock_gpu),
    clock_mem: with_("unit.mhz", g?.clock_mem),
  };
}

interface DeviceCardProps {
  device: DeviceInfo;
  label: string;
  name: string;
  readouts: ReactNode;
  values: Record<string, string | null>;
  chart: DeviceChartProps;
  series: ChartSeries[];
  marks: DeviceMarks | null;
  dragging: boolean;
  onWidth: (w: number) => void;
  onHide: () => void;
  onGrab: (key: DeviceKey, e: React.PointerEvent<HTMLDivElement>) => void;
}

// DeviceCard 為一張裝置小卡, 由上而下為標題列, 讀數與曲線圖. 標題列左側依序為拖曳把手, 裝置
// 標籤與型號名稱, 右端為隱藏鍵; 按住標題列隱藏鍵以外的位置並拖曳即移動小卡. 曲線圖的圖例位於
// 繪圖區上方, 曲線圖填滿小卡的剩餘高度.
const DeviceCard = memo(function DeviceCard(p: DeviceCardProps) {
  const t = useT();
  const c = p.chart;
  const own = p.marks?.device === p.device.key ? p.marks : null;
  const hide = t("device.hide", { label: p.label });
  // 小卡被隱藏或移除時, 其曲線圖不再參與查詢寬度的計算.
  const onWidth = p.onWidth;
  useEffect(() => () => onWidth(0), [onWidth]);
  return (
    <section className={p.dragging ? "card dev-card dragging" : "card dev-card"} data-key={p.device.key}>
      <div className="dev-head" onPointerDown={(e) => p.onGrab(p.device.key, e)}>
        <span className="dev-grip">
          <GripIcon />
        </span>
        <span className="gpu-badge">{p.label}</span>
        <span className="dev-name ellipsis" title={p.name}>
          {p.name}
        </span>
        <button type="button" className="icon-btn dev-hide" title={hide} aria-label={hide} onClick={p.onHide}>
          <EyeOffIcon />
        </button>
      </div>
      <div className="dev-readouts">{p.readouts}</div>
      <div className="dev-chart">
        <ChartLegend series={p.series} values={p.values} naText={t("value.na")} extra={own?.legend} />
        <Chart
          from={c.from}
          to={c.to}
          data={c.data}
          series={p.series}
          ariaLabel={t("device.chart", { label: p.label })}
          gapTitle={(start, end) => t("gap.title", { start, end })}
          onWidth={p.onWidth}
          hoverStore={c.hoverStore}
          cursorDate={c.cursorDate}
          pinned={c.pinned}
          onPin={c.onPin}
          edge={c.edge}
          onZoom={c.onZoom}
          marks={own?.marks}
        />
      </div>
    </section>
  );
});

// CompactCard 為精簡小卡: 裝置標籤與該裝置的主要數值, 每個百分比數值附一條細橫條. 整張
// 小卡為切回顯示曲線圖的按鍵.
function CompactCard({ label, items }: { label: string; items: { label: string; text: string | null; pct?: number | null; color?: string }[] }) {
  const t = useT();
  return (
    <button type="button" className="card dev-compact" title={t("charts.show")} onClick={() => void setChartsHidden(false)}>
      <span className="gpu-badge">{label}</span>
      <span className="compact-values">
        {items.map((it) => (
          <span key={it.label} className="compact-item">
            <span className="compact-line">
              <span className="readout-label">{it.label}</span>
              <span className={`readout-big${it.text === null ? " na" : ""}`}>{it.text ?? t("value.na")}</span>
            </span>
            {it.color && <Bar thin pct={it.pct ?? 0} color={it.color} />}
          </span>
        ))}
      </span>
    </button>
  );
}

// DeviceList 為裝置清單: 依 CPU, MEMORY, GPU 三組列出主機的全部裝置, 勾選代表顯示, 勾選
// 或取消勾選立即生效. 最大高度為按鍵下方至視窗底端並保留間距, 超出時只有中間的裝置列捲動.
function DeviceList({ hostID, list, onClose, anchor }: { hostID: string; list: DeviceInfo[]; onClose: () => void; anchor: HTMLElement | null }) {
  const t = useT();
  const hidden = useHidden(hostID);
  const ref = useRef<HTMLDivElement>(null);
  const [maxHeight, setMaxHeight] = useState<number | undefined>(undefined);

  useLayoutEffect(() => {
    const fit = () => {
      const r = anchor?.getBoundingClientRect();
      if (r) {
        setMaxHeight(Math.max(120, window.innerHeight - r.bottom - 4 - 12));
      }
    };
    fit();
    window.addEventListener("resize", fit);
    window.addEventListener("scroll", fit, true);
    return () => {
      window.removeEventListener("resize", fit);
      window.removeEventListener("scroll", fit, true);
    };
  }, [anchor]);

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!ref.current?.contains(target) && !anchor?.contains(target)) {
        onClose();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    document.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [anchor, onClose]);

  const anyHidden = list.some((d) => isHidden(hidden, d));
  const groups: { name: string; items: DeviceInfo[] }[] = [
    { name: t("devices.groupCpu"), items: list.filter((d) => d.kind === "cpu") },
    { name: t("devices.groupMemory"), items: list.filter((d) => d.kind === "mem") },
    { name: t("devices.groupGpu"), items: list.filter((d) => d.kind === "gpu") },
  ].filter((g) => g.items.length > 0);

  return (
    <div ref={ref} className="devlist" role="dialog" aria-label={t("devices.title")} style={{ maxHeight }}>
      <div className="devlist-head">
        <span className="devlist-title">{t("devices.title")}</span>
        <button
          type="button"
          className="btn btn-sm"
          disabled={!anyHidden}
          onClick={() => void setHiddenDevices(hostID, { cpus: [], memory: false, gpus: [] })}
        >
          {t("devices.showAll")}
        </button>
      </div>
      <div className="devlist-body">
        {groups.map((g) => (
          <div key={g.name} className="devlist-group">
            <div className="devlist-group-name">{g.name}</div>
            {g.items.map((d) => {
              const id = `devlist-${d.key}`;
              const shown = !isHidden(hidden, d);
              const name = deviceName(d, t);
              return (
                <label key={d.key} htmlFor={id} className="devlist-row">
                  <input
                    id={id}
                    type="checkbox"
                    className="check"
                    checked={shown}
                    onChange={(e) => void setHiddenDevices(hostID, withHidden(hidden, d, !e.target.checked))}
                  />
                  <span className="gpu-badge">{deviceLabel(d, t)}</span>
                  <span className="devlist-name ellipsis" title={name}>
                    {name}
                  </span>
                </label>
              );
            })}
          </div>
        ))}
      </div>
      <div className="devlist-foot">{t("devices.hint")}</div>
    </div>
  );
}

// DeviceListButton 為裝置區右端的裝置清單按鍵; 有裝置被隱藏時於圖示右側顯示被隱藏的數量.
function DeviceListButton({ hostID, list }: { hostID: string; list: DeviceInfo[] }) {
  const t = useT();
  const hidden = useHidden(hostID);
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);
  const count = list.filter((d) => isHidden(hidden, d)).length;
  const tip = count > 0 ? t("devices.tipHidden", { count }) : t("devices.title");
  return (
    <div className="devlist-anchor">
      <button
        ref={btnRef}
        type="button"
        className="icon-btn devlist-btn"
        title={tip}
        aria-label={tip}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <EyeIcon />
        {count > 0 && <span className="devlist-count">{count}</span>}
      </button>
      {open && <DeviceList hostID={hostID} list={list} anchor={btnRef.current} onClose={() => setOpen(false)} />}
    </div>
  );
}

// compactCard 回傳一個裝置的精簡小卡.
function compactCard(d: DeviceInfo, r: Readings, t: Translator): ReactNode {
  const label = deviceLabel(d, t);
  if (d.kind === "cpu") {
    const u = r.cpu(d.id)?.util ?? null;
    return <CompactCard key={d.key} label={label} items={[{ label: t("readout.util"), text: u === null ? null : t("unit.percent", { value: u }), pct: u, color: "--curve-util" }]} />;
  }
  if (d.kind === "mem") {
    const l1 = r.load?.[0] ?? null;
    const ram = ramPercent(r.memory);
    return (
      <CompactCard
        key={d.key}
        label={label}
        items={[
          { label: t("readout.load"), text: l1 === null ? null : l1.toFixed(1) },
          { label: t("readout.ram"), text: ram === null ? null : t("unit.percent", { value: ram }), pct: ram, color: "--curve-mem" },
        ]}
      />
    );
  }
  const g = r.gpu(d.id);
  const u = g?.util ?? null;
  const total = d.gpu?.mem_total;
  const mem = g && g.mem_used !== null && total ? Math.round((g.mem_used / total) * 100) : null;
  return (
    <CompactCard
      key={d.key}
      label={label}
      items={[
        { label: t("readout.util"), text: u === null ? null : t("unit.percent", { value: u }), pct: u, color: "--curve-util" },
        { label: t("readout.mem"), text: mem === null ? null : t("unit.percent", { value: mem }), pct: mem, color: "--curve-mem" },
      ]}
    />
  );
}

// Indicator 為移動小卡時的插入線, 位置相對於各列的容器. vertical 為真時為直線 (插入某列),
// 否則為橫線 (自成一列).
interface Indicator {
  vertical: boolean;
  x: number;
  y: number;
  len: number;
}

// Drag 為移動中的小卡. base 為按下時以畫面上的排列為起點的自訂排列, next 為放開後的排列,
// 放開於目前位置不改變排列時為 null.
interface Drag {
  key: DeviceKey;
  pointerId: number;
  x0: number;
  y0: number;
  started: boolean;
  disp: DisplayRow[];
  base: LayoutRow[];
  next: LayoutRow[] | null;
  indicator: Indicator | null;
}

// Resize 為拖曳中的間隙: "col" 為同一列相鄰兩張小卡之間, "row" 為相鄰兩列之間, "bottom" 為
// 最下一列與程序卡片之間.
interface Resize {
  kind: "col" | "row" | "bottom";
  id: string;
}

// measure 讀取畫面上各列與顯示中小卡的尺寸.
function measure(container: HTMLElement): Measured {
  const widths = new Map<DeviceKey, number>();
  const heights = new Map<number, number>();
  for (const row of container.querySelectorAll<HTMLElement>(":scope > .dev-row")) {
    heights.set(Number(row.dataset.row), row.getBoundingClientRect().height);
    for (const card of row.querySelectorAll<HTMLElement>(":scope > .dev-card")) {
      widths.set(card.dataset.key as DeviceKey, card.getBoundingClientRect().width);
    }
  }
  return { widths, heights };
}

// rowMin 回傳一列的最小高度: 各小卡的最小高度 (目前高度減去繪圖區多出最小高度的部分) 的最大者.
function rowMin(row: HTMLElement): number {
  let m = 0;
  for (const card of row.querySelectorAll<HTMLElement>(":scope > .dev-card")) {
    const plot = card.querySelector<HTMLElement>(".chart-plot");
    const extra = plot ? Math.max(0, plot.getBoundingClientRect().height - PLOT_MIN) : 0;
    m = Math.max(m, card.getBoundingClientRect().height - extra);
  }
  return m;
}

// capture 以 pointer capture 把之後的滑鼠事件鎖定於 el; 該 pointer 已不存在時 (例如按下後
// 立即放開) 不鎖定, 拖曳照常以 el 上的事件進行.
function capture(el: HTMLElement, id: number): void {
  try {
    el.setPointerCapture(id);
  } catch {
    // 沒有可鎖定的 pointer.
  }
}

// pointerDrag 於按下之後追蹤滑鼠, 每次移動以相對於按下處的位移呼叫 onMove, 放開或失去焦點時
// 呼叫 onEnd. 拖曳期間以 pointer capture 鎖定於按下的元素, 曲線圖因此不受影響.
function pointerDrag(e: React.PointerEvent<HTMLElement>, onMove: (dx: number, dy: number) => void, onEnd: () => void): void {
  const el = e.currentTarget;
  const id = e.pointerId;
  const x0 = e.clientX;
  const y0 = e.clientY;
  capture(el, id);
  const move = (ev: PointerEvent) => {
    if (ev.pointerId === id) {
      onMove(ev.clientX - x0, ev.clientY - y0);
    }
  };
  const end = () => {
    el.removeEventListener("pointermove", move);
    el.removeEventListener("pointerup", end);
    el.removeEventListener("lostpointercapture", end);
    window.removeEventListener("blur", end);
    if (el.hasPointerCapture(id)) {
      el.releasePointerCapture(id);
    }
    onEnd();
  };
  el.addEventListener("pointermove", move);
  el.addEventListener("pointerup", end);
  el.addEventListener("lostpointercapture", end);
  window.addEventListener("blur", end);
}

const sameOrder = (a: string[][], b: string[][]) => JSON.stringify(a) === JSON.stringify(b);

// DeviceArea 為一台主機的裝置區. 隱藏的裝置不顯示, 所有裝置皆被隱藏時只剩右端的按鍵.
export function DeviceArea(p: DeviceAreaProps) {
  const t = useT();
  const hidden = useHidden(p.hostID);
  const layout = useHostLayout(p.hostID);
  const list = deviceList(p.devices);
  const byKey = new Map(list.map((d) => [d.key, d]));
  const hiddenKeys = new Set(list.filter((d) => isHidden(hidden, d)).map((d) => d.key));
  const shownKey = (k: DeviceKey) => byKey.has(k) && !hiddenKeys.has(k);
  const r = p.readings;
  const areaRef = useRef<HTMLDivElement>(null);
  const rowsRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [resize, setResize] = useState<Resize | null>(null);
  const custom = layout.rows !== null;

  // 各列的容器寬度決定預設排列每列的張數與自訂排列是否須換列.
  useLayoutEffect(() => {
    const el = rowsRef.current;
    if (!el) {
      return;
    }
    const fit = () => setWidth(Math.floor(el.clientWidth));
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    fit();
    return () => ro.disconnect();
  }, [p.compact]);

  const disp = displayRows(layout, list.map((d) => d.key), hiddenKeys, width, DEV_CARD_MIN);
  const dispRef = useRef(disp);
  dispRef.current = disp;
  const layoutRef = useRef<HostLayout>(layout);
  layoutRef.current = layout;

  // base 回傳以畫面上的排列為起點的自訂排列.
  const base = useCallback((): LayoutRow[] | null => {
    const el = rowsRef.current;
    return el ? snapshot(dispRef.current, measure(el)) : null;
  }, []);

  // 移動小卡: 拖曳中的位置換算為放開後的位置與插入線.
  const dropAt = useCallback((d: Drag, x: number, y: number): Drag => {
    const el = rowsRef.current;
    if (!el) {
      return d;
    }
    const box = el.getBoundingClientRect();
    const rows = [...el.querySelectorAll<HTMLElement>(":scope > .dev-row")].map((row) => ({
      index: Number(row.dataset.row),
      rect: row.getBoundingClientRect(),
      cards: [...row.querySelectorAll<HTMLElement>(":scope > .dev-card")]
        .filter((c) => c.dataset.key !== d.key)
        .map((c) => c.getBoundingClientRect()),
    }));
    if (rows.length === 0) {
      return { ...d, next: null, indicator: null };
    }
    let target: DropTarget | null = null;
    let indicator: Indicator | null = null;
    const line = (yy: number): Indicator => ({ vertical: false, x: 0, y: yy - box.top, len: box.width });
    for (let i = 0; i < rows.length && !target; i++) {
      const row = rows[i];
      const zone = Math.min(NEW_ROW_ZONE, row.rect.height * 0.2);
      const prevBottom = i > 0 ? rows[i - 1].rect.bottom : -Infinity;
      if (y < row.rect.top + zone && y >= prevBottom) {
        target = { kind: "newRow", row: row.index, index: 0 };
        indicator = line(i > 0 ? (prevBottom + row.rect.top) / 2 : row.rect.top - DEV_GAP / 2);
      } else if (y <= row.rect.bottom - zone && y >= row.rect.top + zone) {
        const index = row.cards.filter((c) => c.left + c.width / 2 < x).length;
        let xx: number;
        if (row.cards.length === 0) {
          xx = row.rect.left;
        } else if (index === 0) {
          xx = row.cards[0].left - DEV_GAP / 2;
        } else if (index === row.cards.length) {
          xx = row.cards[index - 1].right + DEV_GAP / 2;
        } else {
          xx = (row.cards[index - 1].right + row.cards[index].left) / 2;
        }
        target = { kind: "into", row: row.index, index };
        indicator = { vertical: true, x: Math.min(Math.max(xx, box.left + 1), box.right - 1) - box.left, y: row.rect.top - box.top, len: row.rect.height };
      } else if (y <= row.rect.bottom) {
        const nextRow = rows[i + 1];
        target = { kind: "newRow", row: nextRow ? nextRow.index : dispRef.current.length, index: 0 };
        indicator = line(nextRow ? (row.rect.bottom + nextRow.rect.top) / 2 : row.rect.bottom + DEV_GAP / 2);
      }
    }
    if (!target) {
      const last = rows[rows.length - 1];
      target = { kind: "newRow", row: dispRef.current.length, index: 0 };
      indicator = line(last.rect.bottom + DEV_GAP / 2);
    }
    const next = moveCard(d.base, d.disp, d.key, target);
    if (sameOrder(shownOrder(next, shownKey), shownOrder(d.disp.map((row) => ({ cards: row.all })), shownKey))) {
      return { ...d, next: null, indicator: null };
    }
    return { ...d, next, indicator };
    // shownKey 只依 byKey 與 hiddenKeys, 拖曳期間不變; 取消移動 (Esc 或失去焦點) 時 endDrag
    // 清空 dragRef, 其後放開滑鼠因此不套用.
  }, [byKey, hiddenKeys]);

  const inArea = useCallback((x: number, y: number) => {
    const a = areaRef.current?.getBoundingClientRect();
    return !!a && x >= a.left && x <= a.right && y >= a.top && y <= a.bottom;
  }, []);

  const dragRef = useRef<Drag | null>(null);
  const endDrag = useCallback(() => {
    dragRef.current = null;
    setDrag(null);
    document.documentElement.classList.remove("moving-card");
  }, []);

  // 拖曳中按 Esc 或視窗失去焦點時取消移動. Esc 以擷取階段監聽並 preventDefault, 歷史畫面據此
  // 不清除固定時刻.
  useEffect(() => {
    if (!drag?.started) {
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        endDrag();
      }
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", endDrag);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", endDrag);
    };
  }, [drag?.started, endDrag]);

  const onGrab = useCallback(
    (key: DeviceKey, e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 || (e.target as HTMLElement).closest(".dev-hide")) {
        return;
      }
      const rows = base();
      if (!rows) {
        return;
      }
      e.preventDefault();
      const el = e.currentTarget;
      capture(el, e.pointerId);
      const start: Drag = {
        key,
        pointerId: e.pointerId,
        x0: e.clientX,
        y0: e.clientY,
        started: false,
        disp: dispRef.current,
        base: rows,
        next: null,
        indicator: null,
      };
      dragRef.current = start;
      setDrag(start);
      const move = (ev: PointerEvent) => {
        const d = dragRef.current;
        if (!d || ev.pointerId !== d.pointerId) {
          return;
        }
        if (!d.started && Math.hypot(ev.clientX - d.x0, ev.clientY - d.y0) <= DRAG_THRESHOLD) {
          return;
        }
        if (!d.started) {
          document.documentElement.classList.add("moving-card");
        }
        // 游標位於裝置區之外時放開即取消, 不顯示插入線.
        const next = inArea(ev.clientX, ev.clientY)
          ? dropAt({ ...d, started: true }, ev.clientX, ev.clientY)
          : { ...d, started: true, next: null, indicator: null };
        dragRef.current = next;
        setDrag(next);
      };
      const up = (ev: PointerEvent) => {
        const d = dragRef.current;
        cleanup();
        if (!d || !d.started) {
          endDrag();
          return;
        }
        if (inArea(ev.clientX, ev.clientY) && d.next) {
          setHostLayout(p.hostID, { rows: d.next, height: layoutRef.current.height });
        }
        endDrag();
      };
      const cancel = () => {
        cleanup();
        endDrag();
      };
      const cleanup = () => {
        el.removeEventListener("pointermove", move);
        el.removeEventListener("pointerup", up);
        el.removeEventListener("lostpointercapture", cancel);
        if (el.hasPointerCapture(start.pointerId)) {
          el.releasePointerCapture(start.pointerId);
        }
      };
      el.addEventListener("pointermove", move);
      el.addEventListener("pointerup", up);
      el.addEventListener("lostpointercapture", cancel);
    },
    [base, dropAt, endDrag, inArea, p.hostID],
  );

  // 調整寬度: 只改變間隙兩側的兩張小卡, 兩者皆不小於最小寬度.
  const onColGutter = (row: number, a: DeviceKey, b: DeviceKey) => (e: React.PointerEvent<HTMLDivElement>) => {
    const el = rowsRef.current;
    if (e.button !== 0 || !el) {
      return;
    }
    e.preventDefault();
    const m = measure(el);
    const rows = snapshot(dispRef.current, m);
    const wa = m.widths.get(a) ?? 0;
    const wb = m.widths.get(b) ?? 0;
    const height = layoutRef.current.height;
    setResize({ kind: "col", id: `${a}|${b}` });
    pointerDrag(
      e,
      (dx) => {
        const sum = wa + wb;
        const na = sum < 2 * DEV_CARD_MIN ? wa : Math.min(Math.max(wa + dx, DEV_CARD_MIN), sum - DEV_CARD_MIN);
        const next = rows.map((rr, i) =>
          i !== row ? rr : { h: rr.h, cards: rr.cards.map((c) => (c.key === a ? { key: a, w: na } : c.key === b ? { key: b, w: sum - na } : c)) },
        );
        setHostLayout(p.hostID, { rows: next, height });
      },
      () => setResize(null),
    );
  };

  // 調整列高: 只改變間隙上下的兩列, 兩者皆不低於該列的最小高度.
  const onRowGutter = (a: number, b: number) => (e: React.PointerEvent<HTMLDivElement>) => {
    const el = rowsRef.current;
    if (e.button !== 0 || !el) {
      return;
    }
    e.preventDefault();
    const m = measure(el);
    const rows = snapshot(dispRef.current, m);
    const rowEl = (i: number) => el.querySelector<HTMLElement>(`:scope > .dev-row[data-row="${i}"]`);
    const ra = rowEl(a);
    const rb = rowEl(b);
    if (!ra || !rb) {
      return;
    }
    const ha = m.heights.get(a) ?? 0;
    const hb = m.heights.get(b) ?? 0;
    const minA = rowMin(ra);
    const minB = rowMin(rb);
    const height = layoutRef.current.height;
    setResize({ kind: "row", id: `${a}|${b}` });
    pointerDrag(
      e,
      (_, dy) => {
        const sum = ha + hb;
        const na = sum < minA + minB ? ha : Math.min(Math.max(ha + dy, minA), sum - minB);
        const next = rows.map((rr, i) => (i === a ? { ...rr, h: na } : i === b ? { ...rr, h: sum - na } : rr));
        setHostLayout(p.hostID, { rows: next, height });
      },
      () => setResize(null),
    );
  };

  // 調整裝置區的高度: 拖曳最下一列與程序卡片之間的間隙. 高度不低於各列最小高度的總和, 也不使
  // 程序卡片低於其最小高度, 兩者皆由版面限制; 放開時記住實際的高度.
  const onBottomGutter = (e: React.PointerEvent<HTMLDivElement>) => {
    const area = areaRef.current;
    if (e.button !== 0 || !area) {
      return;
    }
    e.preventDefault();
    const rows = base();
    if (!rows) {
      return;
    }
    const h0 = area.getBoundingClientRect().height;
    let moved = false;
    setResize({ kind: "bottom", id: "bottom" });
    pointerDrag(
      e,
      (_, dy) => {
        moved = true;
        setHostLayout(p.hostID, { rows, height: Math.max(0, h0 + dy) });
      },
      () => {
        setResize(null);
        if (!moved) {
          return;
        }
        // 於最後一次移動的高度繪製之後量取實際的高度.
        requestAnimationFrame(() => {
          const h = areaRef.current?.getBoundingClientRect().height;
          if (h !== undefined) {
            setHostLayout(p.hostID, { rows, height: h });
          }
        });
      },
    );
  };

  const tools = (
    <div className="devarea-tools">
      <DeviceListButton hostID={p.hostID} list={list} />
      {custom && (
        <button
          type="button"
          className="icon-btn devlist-btn"
          title={t("devices.resetLayout")}
          aria-label={t("devices.resetLayout")}
          onClick={() => resetHostLayout(p.hostID)}
        >
          <ResetLayoutIcon />
        </button>
      )}
    </div>
  );

  if (p.compact) {
    // 精簡小卡依裝置小卡的順序 (由上而下, 由左而右) 排成網格, 不套用自訂的寬度與列高.
    const order = disp.flatMap((row) => row.shown.map((c) => byKey.get(c.key) as DeviceInfo));
    return (
      <div className="device-area compact" ref={areaRef} style={{ "--dev-card-min": `${COMPACT_CARD_MIN}px` } as CSSProperties}>
        <div className="device-grid" ref={rowsRef}>
          {order.map((d) => compactCard(d, r, t))}
        </div>
        {tools}
      </div>
    );
  }

  const card = (d: DeviceInfo) => {
    let readouts: ReactNode;
    if (d.kind === "cpu" && d.cpu) {
      const cpu = d.cpu;
      readouts = (
        <CpuReadouts
          cpu={cpu}
          reading={r.cpu(d.id)}
          picks={p.logical.picks.get(d.id) ?? noPicks}
          max={p.logical.max}
          onToggle={(id) => toggleLogicalCurve(p.hostID, cpu, id, p.logical.max)}
        />
      );
    } else if (d.kind === "mem") {
      readouts = <MemReadouts memory={r.memory} load={r.load} />;
    } else if (d.gpu) {
      readouts = <GpuReadouts device={d.gpu} gpu={r.gpu(d.id)} />;
    }
    return (
      <DeviceCard
        key={d.key}
        device={d}
        label={deviceLabel(d, t)}
        name={deviceName(d, t)}
        readouts={readouts}
        values={legendValues(d, r, t)}
        chart={p.chart}
        series={p.series.get(d.key) ?? noSeries}
        marks={p.marks}
        dragging={drag?.started === true && drag.key === d.key}
        onWidth={p.onWidth(d.key)}
        onHide={() => void setHiddenDevices(p.hostID, withHidden(hidden, d, true))}
        onGrab={onGrab}
      />
    );
  };

  // 裝置區的高度: 程序卡片收合時延伸至內容區底部; 展開時預設為各列最小高度的總和, 使用者調整
  // 後為所記住的高度. 兩者皆可收縮至各列最小高度的總和, 程序卡片因此不低於其最小高度.
  const areaStyle: CSSProperties = p.fill
    ? { flex: "1 0 auto" }
    : { flex: `0 1 ${layout.height !== null ? `${layout.height}px` : "auto"}` };
  const visible = disp.map((row, i) => ({ row, i })).filter(({ row }) => row.shown.length > 0);
  // 多出的高度於預設排列由各列平分, 於自訂排列依各列的比例分配. 各列以 grid 的欄依比例分配小卡
  // 的寬度, 小卡之間為間隙的欄. 不用 flex 分配寬度, 因為 flex 不把小卡的內距計入比例, 實際寬度
  // 因而與比例不符; minmax(0, fr) 依比例分配整張小卡的寬度.
  const rowStyle = (row: DisplayRow): CSSProperties => ({
    flex: custom ? `${row.h} 1 0px` : "1 1 auto",
    gridTemplateColumns: row.shown.map((c) => `minmax(0, ${c.w}fr)`).join(` ${DEV_GAP}px `),
  });
  const gutterClass = (kind: Resize["kind"], id: string) =>
    `dev-gutter dev-gutter-${kind}${resize?.kind === kind && resize.id === id ? " active" : ""}`;

  return (
    <div className="device-area" ref={areaRef} style={areaStyle}>
      <div className="device-rows" ref={rowsRef}>
        {visible.map(({ row, i }, n) => (
          <Fragment key={i}>
            {n > 0 && <div className={gutterClass("row", `${visible[n - 1].i}|${i}`)} onPointerDown={onRowGutter(visible[n - 1].i, i)} />}
            <div className="dev-row" data-row={i} style={rowStyle(row)}>
              {row.shown.map((c, j) => (
                <Fragment key={c.key}>
                  {j > 0 && (
                    <div
                      className={gutterClass("col", `${row.shown[j - 1].key}|${c.key}`)}
                      onPointerDown={onColGutter(i, row.shown[j - 1].key, c.key)}
                    />
                  )}
                  {card(byKey.get(c.key) as DeviceInfo)}
                </Fragment>
              ))}
            </div>
          </Fragment>
        ))}
        {drag?.started && drag.indicator && (
          <div
            className={drag.indicator.vertical ? "dev-drop dev-drop-v" : "dev-drop dev-drop-h"}
            style={
              drag.indicator.vertical
                ? { left: drag.indicator.x, top: drag.indicator.y, height: drag.indicator.len }
                : { left: drag.indicator.x, top: drag.indicator.y, width: drag.indicator.len }
            }
          />
        )}
        {!p.fill && visible.length > 0 && <div className={gutterClass("bottom", "bottom")} onPointerDown={onBottomGutter} />}
      </div>
      {tools}
    </div>
  );
}

