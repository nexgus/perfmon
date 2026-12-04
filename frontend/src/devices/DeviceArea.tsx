// 裝置區: 各裝置的小卡依一個順序排成網格. 顯示曲線圖時每個裝置一張裝置小卡, 精簡狀態時每個裝置
// 一張只有主要數值的精簡小卡; 兩者皆可拖曳以改變順序 (見 devices/layout.ts). 所有裝置小卡等高,
// 不隨可用空間拉高, 放大時除外. 監看畫面與歷史畫面共用.
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { Curve, Devices, ScaleKind } from "../api/types";
import { Chart, ChartLegend, type ChartData, type ChartEdge, type ChartLegendExtra, type ChartMarks, type ChartSeries } from "../chart/Chart";
import type { ChartRange } from "../chart/RangeBar";
import type { SharedHover } from "../chart/hoverStore";
import { scaleOwner } from "../chart/scale";
import { EyeIcon, EyeOffIcon, GripIcon } from "../components/Icons";
import { MaximizeButton } from "../components/MaximizeButton";
import { useT, type Translator } from "../i18n";
import { defaultCurves, setHiddenDevices, setScaleCurve, settingsStore, uiStore, useCardsPerRow, useHostCurves, useScaleCurves, type DeviceKey } from "../state/app";
import type { CardZoom } from "../state/maximize";
import { useStore, type Store } from "../state/store";
import {
  COMPACT_CARD_MIN,
  DEV_CARD_MIN,
  DEV_GAP,
  columns,
  fullOrder,
  moveCard,
  placeAt,
  setHostLayout,
  useHostLayout,
  type HostLayout,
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
  type LogicalShown,
  type Readings,
} from "./model";
import { CurvesButton } from "./CurvesMenu";
import { revealCardAfterLayout } from "./reveal";
import { Bar, CpuReadouts, GpuReadouts, MemReadouts, ramPercent, SysReadouts, UptimeReadout } from "./Readouts";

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
  range?: ChartRange;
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
  // compact 為真時為精簡狀態. fill 為真 (程序卡片收合) 時裝置區延伸至上部捲動區底部.
  compact: boolean;
  fill: boolean;
  chart: DeviceChartProps;
  // series 為各裝置的曲線, 以裝置的識別為鍵.
  series: Map<DeviceKey, ChartSeries[]>;
  marks: DeviceMarks | null;
  // logical 為各 CPU 小卡所示的邏輯 CPU 與邏輯 CPU 上限, 以實體 CPU 編號為鍵.
  logical: Map<number, LogicalShown>;
  // onWidth 回傳回報某張小卡曲線圖寬度的函數.
  onWidth: (key: DeviceKey) => (w: number) => void;
  // zoom 存在時裝置區只顯示放大的裝置小卡 key, 標題列另含 zoom 的來源標示與時間控制項. 該裝置
  // 須存在且未被隱藏, 裝置區不為精簡狀態, 由呼叫端確認 (見 zoomShown).
  zoom?: (CardZoom & { key: DeviceKey }) | null;
}

const noSeries: ChartSeries[] = [];
const noLogical: LogicalShown = { picks: [], max: 0 };
const noScale = () => {};

// scaleKinds 為各種裝置小卡記住右側刻度所屬曲線的種類; 記憶體小卡沒有換算曲線.
const scaleKinds: Record<DeviceInfo["kind"], ScaleKind | null> = { sys: "system", cpu: "cpu", mem: null, gpu: "gpu" };

// hasRightAxis 回傳一張小卡的曲線圖是否保留右側刻度欄: 該小卡於設定頁面勾選的曲線中, 至少有一條是
// 該裝置能畫的換算曲線 (CPU 的溫度只在該 CPU 有溫度來源時算入). 判定只依勾選與裝置的靜態屬性,
// 不依顯示範圍內是否有資料, 也不依右側刻度目前屬於哪條曲線, 捲動或切換刻度時寬度因此不跳動.
// 記憶體小卡沒有換算曲線, 不保留.
function hasRightAxis(d: DeviceInfo, host: ReturnType<typeof useHostCurves>, gpu: Curve[]): boolean {
  switch (d.kind) {
    case "sys":
      return host.system.some((c) => c === "load" || c === "tasks");
    case "cpu":
      return host.cpu.some((c) => c === "temp" && !!d.cpu?.temp);
    case "gpu":
      return gpu.some((c) => c === "temp" || c === "fan" || c === "power");
    default:
      return false;
  }
}

// 按下小卡後移動超過此距離 (像素) 才開始移動小卡, 未超過就放開不改變排列.
const DRAG_THRESHOLD = 4;

// 曲線的數值列於讀數時, 讀數兼作圖例: 讀數的標籤前顯示曲線顏色的色塊, 圖例不列該曲線. 讀數無法
// 表達的資訊才列於圖例: 沒有讀數的曲線 (邏輯 CPU) 列出名稱與數值; 數值列於讀數的換算曲線 (CPU 與
// GPU 的溫度, 風扇轉速與功耗, 系統的平均負載與程序與執行緒總數) 列出名稱, 數值不重複.
// 換算曲線另於圖例附刻度圖示.
const inReadouts: Record<DeviceInfo["kind"], ReadonlySet<string>> = {
  sys: new Set(["pressure_cpu", "pressure_io", "pressure_memory"]),
  cpu: new Set(["util"]),
  mem: new Set(["ram", "swap"]),
  gpu: new Set(["util", "sm_util", "sm_occupancy", "tensor_util", "mem"]),
};

// 曲線未改變時沿用同一個陣列, 圖例因此不因裝置區重繪而重繪.
const legendCache = new WeakMap<ChartSeries[], ChartSeries[]>();

function legendOf(kind: DeviceInfo["kind"], series: ChartSeries[]): ChartSeries[] {
  let s = legendCache.get(series);
  if (!s) {
    s = series.filter((x) => !inReadouts[kind].has(x.key));
    legendCache.set(series, s);
  }
  return s;
}

// legendValues 回傳一張小卡圖例中須列出數值的各曲線的數值文字, 以曲線的 key 為鍵, 取自該小卡
// 讀數所示的時刻, 讀數與圖例因此永遠是同一時刻的數值. 取不到時為 null.
function legendValues(d: DeviceInfo, r: Readings, t: Translator): Record<string, string | null> {
  if (d.kind !== "cpu") {
    return {};
  }
  const pct = (v: number | null | undefined) => (v === null || v === undefined ? null : t("unit.percent", { value: v }));
  const c = r.cpu(d.id);
  const out: Record<string, string | null> = {};
  d.cpu?.logical_cpus.forEach((id, k) => {
    out[`logical:${id}`] = pct(c?.logical[k]);
  });
  return out;
}

interface DeviceCardProps {
  device: DeviceInfo;
  label: string;
  name: string;
  readouts: ReactNode;
  // headReadout 為標題列的讀數 (系統小卡的開機時間), 一般狀態位於放大按鍵左側, 放大時位於時間
  // 控制項左側; 其他小卡沒有.
  headReadout?: ReactNode;
  values: Record<string, string | null>;
  chart: DeviceChartProps;
  series: ChartSeries[];
  // legend 為列於圖例的曲線, 為 series 的一部分.
  legend: ChartSeries[];
  // scaleKey 為右側刻度所屬曲線的 key, 沒有換算曲線時為 null; onScale 把右側刻度改為指定的曲線.
  scaleKey: string | null;
  onScale: (key: string) => void;
  // rightAxis 為真時曲線圖保留右側刻度欄, 見 Chart 的同名參數.
  rightAxis: boolean;
  marks: DeviceMarks | null;
  // placeholder 為真時此小卡正被拖曳, 其所在的格子即放開後的位置, 只顯示虛線框.
  placeholder: boolean;
  hostID: string;
  // zoom 存在時此小卡為放大的卡片, 見 DeviceAreaProps 的 zoom.
  zoom: CardZoom | null;
  onWidth: (w: number) => void;
  onHide: () => void;
  onGrab: (key: DeviceKey, e: React.PointerEvent<HTMLElement>) => void;
}

// DeviceCard 為一張裝置小卡, 由上而下為上段 (標題列, 讀數與圖例) 與曲線圖, 兩段沿用所在列的
// 兩段 (見 .dev-row). 標題列左側依序為拖曳把手, 裝置標籤與型號名稱, 右端依序為標題列的讀數 (只有
// 系統小卡有, 為開機時間), 放大按鍵與隱藏鍵; 空間不足時截斷型號名稱, 標題列的讀數不截斷;
// 按住標題列放大按鍵與隱藏鍵以外的位置並拖曳即移動小卡. 圖例位於上段的底端, 沒有須列於圖例的
// 項目時不顯示. 拖曳中被拖曳的小卡仍位於放開後的格子, 只以虛線框取代其外觀. 放大時標題列沒有
// 拖曳把手, 不可拖曳, 也沒有隱藏鍵; 最左端為來源標示, 最右端為還原按鍵, 其左側為曲線按鍵, 再左為時間控制項
// (監看畫面的縮放控制項或歷史畫面的固定時刻標籤, 可能沒有), 標題列的讀數位於時間控制項的左側.
// 上述右側各項置於一個填滿型號名稱右側空白的容器內, 還原按鍵因此一律位於最右端.
// 滑鼠移到上段中以 data-curve 標示的圖例項或讀數名稱時, 本小卡的曲線圖凸顯該曲線 (由名稱找曲線).
const DeviceCard = memo(function DeviceCard(p: DeviceCardProps) {
  const t = useT();
  const [named, setNamed] = useState<string | null>(null);
  const onNameOver = (e: React.MouseEvent<HTMLElement>) => {
    const key = (e.target as HTMLElement).closest<HTMLElement>("[data-curve]")?.dataset.curve ?? null;
    setNamed(key);
  };
  const c = p.chart;
  const own = p.marks?.device === p.device.key ? p.marks : null;
  const hide = t("device.hide", { label: p.label });
  const zoom = p.zoom;
  // 小卡被隱藏或移除時, 其曲線圖不再參與查詢寬度的計算.
  const onWidth = p.onWidth;
  useEffect(() => () => onWidth(0), [onWidth]);
  // 放大時讀數與圖例依小卡的大小等比例放大, 見 fitReadouts. 放大時與圖例的項目改變時立即計算;
  // 小卡的大小改變時於下一個畫格重新計算, 因為在 ResizeObserver 的回呼中改變讀數的大小會連帶改變
  // 小卡的高度 (見 syncCardSize), 使瀏覽器回報 ResizeObserver loop 錯誤.
  const cardRef = useRef<HTMLElement>(null);
  const topRef = useRef<HTMLDivElement>(null);
  const zoomed = zoom !== null;
  const legendKey = `${p.legend.map((s) => s.key).join(",")}|${own?.legend ? own.legend.key : ""}`;
  useLayoutEffect(() => {
    const card = cardRef.current;
    const top = topRef.current;
    if (!zoomed || !card || !top) {
      return;
    }
    fitReadouts(card, top);
    let frame = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => fitReadouts(card, top));
    });
    ro.observe(card);
    return () => {
      ro.disconnect();
      cancelAnimationFrame(frame);
      card.style.removeProperty("--readout-scale");
    };
  }, [zoomed, legendKey]);
  return (
    <section
      ref={cardRef}
      className={`card dev-card${c.range ? " ranged" : ""}${p.placeholder ? " dev-placeholder" : ""}`}
      data-key={p.device.key}
    >
      <div ref={topRef} className="dev-top" onMouseOver={onNameOver} onMouseLeave={() => setNamed(null)}>
        <div className={zoom ? "dev-head zoomed" : "dev-head"} onPointerDown={zoom ? undefined : (e) => p.onGrab(p.device.key, e)}>
          {zoom ? (
            zoom.source
          ) : (
            <span className="dev-grip">
              <GripIcon />
            </span>
          )}
          <span className="gpu-badge">{p.label}</span>
          <span className="dev-name ellipsis" title={p.name}>
            {p.name}
          </span>
          {zoom ? (
            <span className="card-zoom-time">
              {p.headReadout}
              {zoom.controls}
              <CurvesButton variant="card" kind={p.device.kind} />
            </span>
          ) : (
            p.headReadout
          )}
          <MaximizeButton hostID={p.hostID} target={{ card: "device", key: p.device.key }} on={zoom !== null} label={p.label} />
          {!zoom && (
            <button type="button" className="icon-btn dev-hide" title={hide} aria-label={hide} onClick={p.onHide}>
              <EyeOffIcon />
            </button>
          )}
        </div>
        <div className="dev-readouts">{p.readouts}</div>
        {(p.legend.length > 0 || own?.legend) && (
          <ChartLegend
            series={p.legend}
            values={p.values}
            naText={t("value.na")}
            extra={own?.legend}
            scaleKey={p.scaleKey}
            scaleTip={t("legend.scaleTip")}
            onScale={p.onScale}
          />
        )}
      </div>
      <div className="dev-chart">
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
          range={c.range}
          onZoom={c.onZoom}
          marks={own?.marks}
          rightAxis={p.rightAxis}
          scaleKey={p.scaleKey}
          highlight={named}
        />
      </div>
    </section>
  );
});

interface CompactCardProps {
  deviceKey: DeviceKey;
  label: string;
  items: { label: string; text: string | null; pct?: number | null; color?: string }[];
  placeholder: boolean;
  onGrab: (key: DeviceKey, e: React.PointerEvent<HTMLElement>) => void;
}

// CompactCard 為精簡小卡: 左端為拖曳把手, 其後為裝置標籤與該裝置的主要數值, 每個百分比數值附
// 一條細橫條. 按住整張小卡並拖曳即移動小卡, 點選沒有作用. placeholder 的意義同裝置小卡.
function CompactCard({ deviceKey, label, items, placeholder, onGrab }: CompactCardProps) {
  const t = useT();
  return (
    <div className={placeholder ? "card dev-compact dev-placeholder" : "card dev-compact"} data-key={deviceKey} onPointerDown={(e) => onGrab(deviceKey, e)}>
      <span className="dev-grip">
        <GripIcon />
      </span>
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
    </div>
  );
}

// DeviceList 為裝置清單: 依 SYSTEM, CPU, MEMORY, GPU 四組列出主機的全部裝置, 勾選代表顯示, 勾選
// 或取消勾選立即生效. 勾選一個被隱藏的裝置後, 上部捲動區捲動至該裝置的小卡完整可見; 按 "Show All
// Devices" 後捲動至依排列順序第一張新出現的小卡 (見 revealCard); 取消勾選時不捲動, 清單維持開啟.
// 最大高度為按鍵下方至視窗底端並保留間距, 超出時只有中間的裝置列捲動.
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
      if (e.key === "Escape" && !uiStore.get().settingsOpen) {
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
    { name: t("devices.groupSystem"), items: list.filter((d) => d.kind === "sys") },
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
          onClick={() => {
            const shown = list.filter((d) => isHidden(hidden, d)).map((d) => d.key);
            void setHiddenDevices(hostID, { system: false, cpus: [], memory: false, gpus: [] });
            revealCardAfterLayout(shown);
          }}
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
                    onChange={(e) => {
                      void setHiddenDevices(hostID, withHidden(hidden, d, !e.target.checked));
                      if (e.target.checked) {
                        revealCardAfterLayout([d.key]);
                      }
                    }}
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

// DeviceListButton 為工具列的裝置清單按鍵; 有裝置被隱藏時於圖示右側顯示被隱藏的數量. disabled
// 為真 (尚無裝置資料) 時按鍵呈停用外觀, 裝置清單不開啟. 停用以 aria-disabled 表示而不用 disabled
// 屬性, 使滑鼠停留時仍顯示提示文字.
export function DeviceListButton({ hostID, list, disabled }: { hostID: string; list: DeviceInfo[]; disabled: boolean }) {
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
        className="zoom-btn"
        title={tip}
        aria-label={tip}
        aria-expanded={open && !disabled}
        aria-disabled={disabled || undefined}
        onClick={() => !disabled && setOpen((o) => !o)}
      >
        <EyeIcon />
        {count > 0 && <span className="devlist-count">{count}</span>}
      </button>
      {open && !disabled && <DeviceList hostID={hostID} list={list} anchor={btnRef.current} onClose={() => setOpen(false)} />}
    </div>
  );
}

// compactCard 回傳一個裝置的精簡小卡. placeholder 與 onGrab 的意義見 CompactCard.
function compactCard(
  d: DeviceInfo,
  r: Readings,
  t: Translator,
  placeholder: boolean,
  onGrab: (key: DeviceKey, e: React.PointerEvent<HTMLElement>) => void,
): ReactNode {
  let items: CompactCardProps["items"];
  if (d.kind === "sys") {
    const p = r.system?.pressure_cpu ?? null;
    const l1 = r.load?.[0] ?? null;
    items = [
      { label: t("readout.pressureCpu"), text: p === null ? null : t("unit.percent", { value: p }), pct: p, color: "--curve-1" },
      { label: t("readout.load"), text: l1 === null ? null : l1.toFixed(1) },
    ];
  } else if (d.kind === "cpu") {
    const u = r.cpu(d.id)?.util ?? null;
    items = [{ label: t("readout.util"), text: u === null ? null : t("unit.percent", { value: u }), pct: u, color: "--curve-1" }];
  } else if (d.kind === "mem") {
    const ram = ramPercent(r.memory);
    items = [
      { label: t("readout.ram"), text: ram === null ? null : t("unit.percent", { value: ram }), pct: ram, color: "--curve-2" },
    ];
  } else {
    const g = r.gpu(d.id);
    const u = g?.util ?? null;
    const total = d.gpu?.mem_total;
    const mem = g && g.mem_used !== null && total ? Math.round((g.mem_used / total) * 100) : null;
    items = [
      { label: t("readout.util"), text: u === null ? null : t("unit.percent", { value: u }), pct: u, color: "--curve-1" },
      { label: t("readout.mem"), text: mem === null ? null : t("unit.percent", { value: mem }), pct: mem, color: "--curve-2" },
    ];
  }
  return <CompactCard key={d.key} deviceKey={d.key} label={deviceLabel(d, t)} items={items} placeholder={placeholder} onGrab={onGrab} />;
}

// Grid 為開始拖曳時量取的格子, 拖曳期間不變. k 為每列的張數, cell 為小卡的寬度; bottoms 為各列
// 底端相對於各列容器頂端的位置. 單位皆為 CSS 像素. 所有裝置小卡等高, 高度不隨排列改變, 重排
// 小卡因此不改變列高, 格子與畫面一致.
interface Grid {
  k: number;
  cell: number;
  bottoms: number[];
}

// Drag 為移動中的小卡. started 為真時已超過門檻而開始拖曳, grid 於此時量取. to 為放開後的位置,
// 即顯示中小卡的序號; 游標位於裝置區之外時為 null, 畫面為拖曳前的排列.
interface Drag {
  key: DeviceKey;
  pointerId: number;
  x0: number;
  y0: number;
  started: boolean;
  grid: Grid | null;
  to: number | null;
}

// Ghost 為跟隨游標的小卡複本; dx 與 dy 為按下處相對於小卡左上角的位移, 複本因此維持被按住的
// 位置位於游標之下.
interface Ghost {
  el: HTMLElement;
  dx: number;
  dy: number;
}

// measureGrid 量取各列容器 container 中的格子. cells 為顯示中的小卡, 依畫面上的順序, 每 k 張
// 一列.
function measureGrid(container: HTMLElement, cells: HTMLElement[], k: number): Grid {
  const box = container.getBoundingClientRect();
  const bottoms: number[] = [];
  cells.forEach((c, i) => {
    const row = Math.floor(i / k);
    bottoms[row] = Math.max(bottoms[row] ?? -Infinity, c.getBoundingClientRect().bottom - box.top);
  });
  return { k, cell: (box.width - (k - 1) * DEV_GAP) / k, bottoms };
}

// cellAt 回傳游標 (x, y) 所在的格子, 以顯示中小卡的序號表示; box 為各列容器目前的外框, shown
// 為顯示中小卡的張數. 列與列之間的間隙以中線分屬上下兩列, 欄與欄之間的間隙屬於左側的欄. 游標
// 位於最後一列的空位或最後一列之下時為最後一格.
function cellAt(g: Grid, box: DOMRect, x: number, y: number, shown: number): number {
  const col = Math.min(g.k - 1, Math.max(0, Math.floor((x - box.left) / (g.cell + DEV_GAP))));
  const row = g.bottoms.findIndex((b) => y - box.top < b + DEV_GAP / 2);
  if (row < 0) {
    return shown - 1;
  }
  return Math.min(row * g.k + col, shown - 1);
}

// makeGhost 建立小卡 src 的複本並加入文件, 寬度為 width, 高度與 src 相同. 曲線圖以 canvas 繪製,
// 複製元素不含其畫面, 因此另行複製每個 canvas 的畫面.
function makeGhost(src: HTMLElement, width: number): HTMLElement {
  const el = src.cloneNode(true) as HTMLElement;
  el.classList.remove("dev-placeholder");
  el.classList.add("dev-ghost");
  el.removeAttribute("data-key");
  el.setAttribute("aria-hidden", "true");
  el.style.width = `${width}px`;
  el.style.height = `${src.getBoundingClientRect().height}px`;
  const from = src.querySelectorAll("canvas");
  el.querySelectorAll("canvas").forEach((c, i) => {
    const o = from[i];
    if (o && o.width > 0 && o.height > 0) {
      c.getContext("2d")?.drawImage(o, 0, 0);
    }
  });
  document.body.appendChild(el);
  return el;
}

// naturalTop 回傳一張小卡上段 (標題列, 讀數與圖例) 內容所需的高度, 即各項的高度與其間距的總和.
// 上段因 --top-h 而可能高於其內容, 因此不以上段本身的高度計算.
function naturalTop(top: HTMLElement): number {
  const items = [...top.children] as HTMLElement[];
  const gap = parseFloat(getComputedStyle(top).rowGap) || 0;
  return items.reduce((h, el) => h + el.getBoundingClientRect().height, 0) + gap * Math.max(0, items.length - 1);
}

// CHART_SHARE 為曲線圖佔小卡總高度的比例.
const CHART_SHARE = 3 / 5;

// READOUT_REF_HEIGHT 與 READOUT_SCALE_MAX 決定放大的裝置小卡的讀數放大倍率. 倍率為小卡高度除以
// READOUT_REF_HEIGHT, 讀數因此約佔小卡高度的固定比例, 至多為 READOUT_SCALE_MAX, 使很大的螢幕 (例如
// 電視牆) 上的文字不致大到不合理. READOUT_REF_HEIGHT 使視窗 1000x740 (側欄收合) 時倍率約為 1.25.
// 倍率不依寬度計算, 因為依寬度填滿時一般視窗的文字已過大; 讀數由讀數網格的各欄平分寬度而填滿.
const READOUT_REF_HEIGHT = 575;
const READOUT_SCALE_MAX = 2.5;

// fitReadouts 設定放大的裝置小卡的讀數放大倍率 (小卡的 --readout-scale, 見 .dev-top). 倍率依小卡
// 的高度而定 (見 READOUT_REF_HEIGHT). 讀數放大後須放得下小卡的寬度, 倍率因此不大於小卡內容寬度與
// 最小寬度 (DEV_CARD_MIN) 的小卡內容寬度之比 (記憶體小卡另以 RAM 分項排成一行所需的寬度為下限,
// 見下述). 讀數與圖例的高度隨倍率等比例增加, 倍率因此另以曲線圖不小於小卡總高度的 CHART_SHARE
// 為限. 讀數未填滿的寬度由讀數網格的各欄平分. 倍率不小於 1. 讀數與圖例的高度大致與倍率成正比,
// 但倍率較小時可用的寬度相對較寬, 邏輯 CPU 小格與 RAM 分項的換行可能減少, 因此先以正比換算出
// 受限時的倍率, 再實際設定倍率量測上段的高度, 以二分法找出符合限制的最大倍率.
// 小卡的可用高度於倍率為 1, 且上段高度與曲線圖列軌道的最小值 (--top-h, --chart-track) 暫時歸零時
// 量得, 此時小卡的高度即裝置區分得的高度, 不受先前的倍率撐高.
function fitReadouts(card: HTMLElement, top: HTMLElement): void {
  const rows = card.closest<HTMLElement>(".device-rows");
  const px = (x: string) => parseFloat(x) || 0;
  const cs = getComputedStyle(card);
  const sides = px(cs.paddingLeft) + px(cs.paddingRight) + px(cs.borderLeftWidth) + px(cs.borderRightWidth);
  const ends = px(cs.paddingTop) + px(cs.paddingBottom) + px(cs.borderTopWidth) + px(cs.borderBottomWidth);
  const inner = card.getBoundingClientRect().width - sides;

  const saved = rows ? [rows.style.getPropertyValue("--top-h"), rows.style.getPropertyValue("--chart-track")] : null;
  rows?.style.setProperty("--top-h", "0px");
  rows?.style.setProperty("--chart-track", "0px");
  card.style.setProperty("--readout-scale", "1");
  const height = card.getBoundingClientRect().height;
  if (rows && saved) {
    rows.style.setProperty("--top-h", saved[0]);
    rows.style.setProperty("--chart-track", saved[1]);
  }
  // RAM 分項於最小寬度的小卡可能恰好放不下一行而換行; 以其排成一行所需的寬度為下限, 使倍率受
  // 寬度限制時, 放大的讀數不因些微的差距而留下單獨換行的一項.
  let base = DEV_CARD_MIN - sides;
  for (const parts of top.querySelectorAll<HTMLElement>(".ram-parts")) {
    const kids = [...parts.children] as HTMLElement[];
    const gaps = px(getComputedStyle(parts).columnGap) * Math.max(0, kids.length - 1);
    base = Math.max(base, kids.reduce((w, el) => w + el.getBoundingClientRect().width, 0) + gaps);
  }
  const byWidth = inner / base;

  const head = top.querySelector<HTMLElement>(":scope > .dev-head");
  const items = [...top.children] as HTMLElement[];
  const gap = px(getComputedStyle(top).rowGap) * Math.max(0, items.length - 1);
  const rowGap = rows ? px(getComputedStyle(card.parentElement ?? card).rowGap) : 0;
  const room = height * (1 - CHART_SHARE) - ends - rowGap - (head?.getBoundingClientRect().height ?? 0) - gap;
  // scaledAt 設定倍率並回傳讀數與圖例 (上段中標題列以外的各項) 的高度總和.
  const scaledAt = (s: number) => {
    card.style.setProperty("--readout-scale", String(s));
    return items.filter((el) => el !== head).reduce((h, el) => h + el.getBoundingClientRect().height, 0);
  };
  const max = Math.max(1, Math.min(READOUT_SCALE_MAX, byWidth, height / READOUT_REF_HEIGHT));
  const atMax = scaledAt(max);
  if (atMax <= room) {
    return;
  }
  let lo = 1;
  let hi = max;
  const guess = Math.max(1, Math.min(max, (room / atMax) * max));
  if (scaledAt(guess) <= room) {
    lo = guess;
  } else {
    hi = guess;
  }
  for (let i = 0; i < 6 && hi - lo > 0.01; i++) {
    const mid = (lo + hi) / 2;
    if (scaledAt(mid) <= room) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  card.style.setProperty("--readout-scale", String(lo));
}

// syncCardSize 設定裝置區中所有裝置小卡共用的上段高度 (--top-h) 與曲線圖所在列軌道的高度
// (--chart-track), 兩者交給各列容器, 所有小卡因此等高. 上段高度取所有顯示中小卡上段內容所需
// 高度的最大者, 不是每列各自取. 小卡總高度為上下外框, 上下內距, 上段, 上段與曲線圖之間的列距與
// 曲線圖的總和, 除曲線圖以外的部分下稱其餘高度; 曲線圖為其餘高度的 CHART_SHARE / (1 -
// CHART_SHARE) 倍 (3/5 時為 1.5 倍), 恰好佔小卡總高度的 CHART_SHARE. 各值取自實際的樣式. 曲線圖
// 所在的列軌道另含小卡的下內距與下外框, 設定值因此加上兩者. 上段的內容隨讀數換行或圖例換行改變,
// 由呼叫端於其尺寸改變時重新設定.
function syncCardSize(container: HTMLElement): void {
  const tops = container.querySelectorAll<HTMLElement>(":scope > .dev-row > .dev-card > .dev-top");
  const row = container.querySelector<HTMLElement>(":scope > .dev-row");
  const card = row?.querySelector<HTMLElement>(":scope > .dev-card");
  if (!row || !card) {
    return;
  }
  let top = 0;
  tops.forEach((el) => {
    top = Math.max(top, naturalTop(el));
  });
  top = Math.ceil(top);
  const px = (x: string) => parseFloat(x) || 0;
  const cs = getComputedStyle(card);
  const below = px(cs.paddingBottom) + px(cs.borderBottomWidth);
  const rest = top + below + px(cs.paddingTop) + px(cs.borderTopWidth) + px(getComputedStyle(row).rowGap);
  const chart = (rest * CHART_SHARE) / (1 - CHART_SHARE);
  const set = (name: string, v: string) => {
    if (container.style.getPropertyValue(name) !== v) {
      container.style.setProperty(name, v);
    }
  };
  set("--top-h", `${top}px`);
  set("--chart-track", `${Math.ceil(chart + below)}px`);
}

// capture 以 pointer capture 把之後的滑鼠事件鎖定於 el; 該 pointer 已不存在時 (例如按下後
// 立即放開) 不鎖定, 拖曳照常以收到的事件進行.
function capture(el: HTMLElement, id: number): void {
  try {
    el.setPointerCapture(id);
  } catch {
    // 沒有可鎖定的 pointer.
  }
}

// DeviceArea 為一台主機的裝置區. 顯示中的小卡依排列的順序每 k 張一列 (k 見 columns), 隱藏的裝置
// 不顯示, 所有裝置皆被隱藏時顯示一行說明.
export function DeviceArea(p: DeviceAreaProps) {
  const t = useT();
  const hidden = useHidden(p.hostID);
  const scaleCurves = useScaleCurves();
  const hostCurves = useHostCurves();
  const gpuCurves = useStore(settingsStore, (s) => s?.curves) ?? defaultCurves;
  const layout = useHostLayout(p.hostID);
  const setting = useCardsPerRow();
  const list = deviceList(p.devices);
  const byKey = new Map(list.map((d) => [d.key, d]));
  const hiddenKeys = new Set(list.filter((d) => isHidden(hidden, d)).map((d) => d.key));
  const r = p.readings;
  const areaRef = useRef<HTMLDivElement>(null);
  const rowsRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [drag, setDrag] = useState<Drag | null>(null);
  const presentKeys = list.map((d) => d.key);
  // shownKeys 為顯示中的小卡, 依排列的順序; 被隱藏與目前不存在的裝置不佔格子. 放大時只顯示
  // 放大的小卡, 佔滿一列.
  const zoom = !p.compact && p.zoom && byKey.has(p.zoom.key) ? p.zoom : null;
  const shownKeys = zoom ? [zoom.key] : fullOrder(layout, presentKeys).filter((k) => byKey.has(k) && !hiddenKeys.has(k));

  // 各列的容器寬度決定每列的張數.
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

  // 拖曳期間沿用開始時的格子. 游標位於裝置區之內時, 畫面為被拖曳的小卡放在放開後位置的排列,
  // 該小卡為虛線框的空格; 否則為拖曳前的排列.
  const grid = drag?.started ? drag.grid : null;
  const k = grid ? grid.k : zoom ? 1 : columns(setting, width, p.compact ? COMPACT_CARD_MIN : DEV_CARD_MIN);
  const to = drag?.started ? drag.to : null;
  const moving = drag && to !== null ? drag.key : null;
  const placed = drag && to !== null ? placeAt(shownKeys, drag.key, to) : shownKeys;
  const rows: DeviceKey[][] = [];
  for (let i = 0; i < placed.length; i += k) {
    rows.push(placed.slice(i, i + k));
  }

  // 小卡的上段與曲線圖的高度隨上段內容的高度更新: 觀察各上段內的每一項, 內容因寬度改變而換行時
  // 重新設定. 各列的組成改變時 (小卡的增減, 移動與隱藏) 重新觀察. 圖例等項目的出現與消失不改變
  // 各列的組成, 因此每次繪製後亦重新設定 (只在數值改變時寫入).
  const structure = rows.map((row) => row.join(",")).join("|");
  useLayoutEffect(() => {
    const el = rowsRef.current;
    if (!el || p.compact) {
      return;
    }
    const ro = new ResizeObserver(() => syncCardSize(el));
    for (const item of el.querySelectorAll<HTMLElement>(":scope > .dev-row > .dev-card > .dev-top > *")) {
      ro.observe(item);
    }
    return () => ro.disconnect();
  }, [structure, p.compact]);
  useLayoutEffect(() => {
    if (rowsRef.current && !p.compact) {
      syncCardSize(rowsRef.current);
    }
  });
  const layoutRef = useRef<HostLayout>(layout);
  layoutRef.current = layout;
  const presentRef = useRef(presentKeys);
  presentRef.current = presentKeys;
  const shownRef = useRef(shownKeys);
  shownRef.current = shownKeys;
  const kRef = useRef(k);
  kRef.current = k;

  const inArea = useCallback((x: number, y: number) => {
    const a = areaRef.current?.getBoundingClientRect();
    return !!a && x >= a.left && x <= a.right && y >= a.top && y <= a.bottom;
  }, []);

  const dragRef = useRef<Drag | null>(null);
  const ghostRef = useRef<Ghost | null>(null);
  // stopRef 移除按下小卡時加入的滑鼠事件監聽並解除 pointer capture.
  const stopRef = useRef<(() => void) | null>(null);
  const endDrag = useCallback(() => {
    stopRef.current?.();
    stopRef.current = null;
    dragRef.current = null;
    setDrag(null);
    ghostRef.current?.el.remove();
    ghostRef.current = null;
    document.documentElement.classList.remove("moving-card");
  }, []);
  useEffect(() => endDrag, [endDrag]);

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

  // commit 把顯示中的小卡 key 移至第 to 格, 寫入移動後的順序; 位置不變時不寫入.
  const commit = useCallback(
    (key: DeviceKey, to: number) => {
      const shown = shownRef.current;
      if (shown.indexOf(key) === to) {
        return;
      }
      const set = new Set(shown);
      const order = moveCard(fullOrder(layoutRef.current, presentRef.current), (x) => set.has(x), key, to);
      setHostLayout(p.hostID, { order });
    },
    [p.hostID],
  );

  // 移動小卡: 按下後移動超過門檻即開始拖曳, 量取格子並建立跟隨游標的複本. 滑鼠事件以 pointer
  // capture 鎖定於裝置區, 被拖曳的小卡於重排時移至其他列而重新建立也不中斷拖曳.
  const onGrab = useCallback(
    (key: DeviceKey, e: React.PointerEvent<HTMLElement>) => {
      const area = areaRef.current;
      if (e.button !== 0 || dragRef.current || !area || (e.target as HTMLElement).closest(".dev-hide, .card-max")) {
        return;
      }
      e.preventDefault();
      const id = e.pointerId;
      capture(area, id);
      dragRef.current = { key, pointerId: id, x0: e.clientX, y0: e.clientY, started: false, grid: null, to: null };
      const begin = (d: Drag): Drag | null => {
        const el = rowsRef.current;
        if (!el) {
          return null;
        }
        const cells = [...el.querySelectorAll<HTMLElement>(":scope > .dev-row > .dev-card, :scope > .dev-compact")];
        const src = cells.find((c) => c.dataset.key === d.key);
        if (!src) {
          return null;
        }
        const g = measureGrid(el, cells, kRef.current);
        const rect = src.getBoundingClientRect();
        ghostRef.current = { el: makeGhost(src, g.cell), dx: d.x0 - rect.left, dy: d.y0 - rect.top };
        document.documentElement.classList.add("moving-card");
        return { ...d, started: true, grid: g };
      };
      const move = (ev: PointerEvent) => {
        const d = dragRef.current;
        if (!d || ev.pointerId !== id) {
          return;
        }
        if (!d.started && Math.hypot(ev.clientX - d.x0, ev.clientY - d.y0) <= DRAG_THRESHOLD) {
          return;
        }
        const cur = d.started ? d : begin(d);
        if (!cur || !cur.grid) {
          cancel();
          return;
        }
        const ghost = ghostRef.current;
        if (ghost) {
          ghost.el.style.left = `${ev.clientX - ghost.dx}px`;
          ghost.el.style.top = `${ev.clientY - ghost.dy}px`;
        }
        const box = rowsRef.current?.getBoundingClientRect();
        const shown = shownRef.current.length;
        const at = box && shown > 0 && inArea(ev.clientX, ev.clientY) ? cellAt(cur.grid, box, ev.clientX, ev.clientY, shown) : null;
        if (cur !== d || at !== d.to) {
          const next = { ...cur, to: at };
          dragRef.current = next;
          setDrag(next);
        }
      };
      const up = (ev: PointerEvent) => {
        if (ev.pointerId !== id) {
          return;
        }
        const d = dragRef.current;
        if (d?.started && d.to !== null && inArea(ev.clientX, ev.clientY)) {
          commit(d.key, d.to);
        }
        endDrag();
      };
      const cancel = endDrag;
      stopRef.current = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", cancel);
        area.removeEventListener("lostpointercapture", cancel);
        if (area.hasPointerCapture(id)) {
          area.releasePointerCapture(id);
        }
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", cancel);
      area.addEventListener("lostpointercapture", cancel);
    },
    [commit, endDrag, inArea],
  );

  // 所有裝置皆被隱藏時不顯示小卡, 改顯示說明.
  const allHidden = list.length > 0 && hiddenKeys.size === list.length;
  const allHiddenNote = <div className="empty-note">{t("devices.allHidden")}</div>;
  const columnsTemplate = `repeat(${k}, minmax(0, 1fr))`;

  if (p.compact) {
    // 精簡小卡依同一個順序排成網格, 列高為其內容的高度.
    return (
      <div className="device-area compact" ref={areaRef}>
        <div className="device-grid" ref={rowsRef} style={{ gap: DEV_GAP, gridTemplateColumns: allHidden ? undefined : columnsTemplate }}>
          {allHidden ? allHiddenNote : placed.map((key) => compactCard(byKey.get(key) as DeviceInfo, r, t, key === moving, onGrab))}
        </div>
      </div>
    );
  }

  const card = (d: DeviceInfo) => {
    const series = p.series.get(d.key) ?? noSeries;
    const kind = scaleKinds[d.kind];
    let readouts: ReactNode;
    let headReadout: ReactNode = null;
    if (d.kind === "sys") {
      readouts = <SysReadouts system={r.system} load={r.load} />;
      headReadout = <UptimeReadout sec={r.system?.uptime} />;
    } else if (d.kind === "cpu" && d.cpu) {
      const cpu = d.cpu;
      const logical = p.logical.get(d.id) ?? noLogical;
      readouts = (
        <CpuReadouts
          cpu={cpu}
          reading={r.cpu(d.id)}
          picks={logical.picks}
          max={logical.max}
          onToggle={(id) => toggleLogicalCurve(p.hostID, cpu, id, logical.max)}
        />
      );
    } else if (d.kind === "mem") {
      readouts = <MemReadouts memory={r.memory} />;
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
        headReadout={headReadout}
        values={legendValues(d, r, t)}
        chart={p.chart}
        series={series}
        legend={legendOf(d.kind, series)}
        scaleKey={kind ? scaleOwner(series, scaleCurves[kind]) : null}
        onScale={kind ? (key: string) => void setScaleCurve(kind, key) : noScale}
        rightAxis={hasRightAxis(d, hostCurves, gpuCurves)}
        marks={p.marks}
        placeholder={d.key === moving}
        hostID={p.hostID}
        zoom={zoom?.key === d.key ? zoom : null}
        onWidth={p.onWidth(d.key)}
        onHide={() => void setHiddenDevices(p.hostID, withHidden(hidden, d, true))}
        onGrab={onGrab}
      />
    );
  };

  // 裝置區的高度: 一般為各列的總高度, 程序卡片取得其下其餘的高度. 程序卡片收合時裝置區延伸至
  // 上部捲動區底部, 收合的程序卡片因此位於內容區底部; 小卡不隨之拉高, 多出的高度留在最後一列下方.
  // 放大時裝置區取得上部捲動區的全部高度, 放大的小卡的曲線圖取得其餘的高度 (見 .device-rows.zoomed).
  const areaStyle: CSSProperties = { flex: p.fill || zoom !== null ? "1 0 auto" : "none" };
  const rowStyle: CSSProperties = { gridTemplateColumns: columnsTemplate, columnGap: DEV_GAP };

  return (
    <div className="device-area" ref={areaRef} style={areaStyle}>
      <div className={zoom ? "device-rows zoomed" : "device-rows"} ref={rowsRef} style={{ rowGap: DEV_GAP }}>
        {allHidden && allHiddenNote}
        {rows.map((row, i) => (
          <div key={i} className="dev-row" style={rowStyle}>
            {row.map((key) => card(byKey.get(key) as DeviceInfo))}
          </div>
        ))}
      </div>
    </div>
  );
}
