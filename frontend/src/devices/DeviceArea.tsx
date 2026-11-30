// 裝置區: 各裝置的小卡排成網格, 右端為裝置清單按鍵. 顯示曲線圖時每個裝置一張裝置小卡,
// 精簡狀態時每個裝置一張只有主要數值的精簡小卡. 監看畫面與歷史畫面共用.
import { memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { Devices } from "../api/types";
import { Chart, ChartLegend, type ChartData, type ChartEdge, type ChartLegendExtra, type ChartMarks, type ChartSeries } from "../chart/Chart";
import type { SharedHover } from "../chart/hoverStore";
import { EyeIcon, EyeOffIcon } from "../components/Icons";
import { useT } from "../i18n";
import { setChartsHidden, setHiddenDevices, type DeviceKey } from "../state/app";
import type { Store } from "../state/store";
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
  pinned?: number | null;
  onPin?: (t: number) => void;
  pinHint?: string;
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
  // hostID 為隱藏狀態與邏輯 CPU 曲線所屬主機的識別字串.
  hostID: string;
  devices: Devices;
  readings: Readings;
  // compact 為真時為精簡狀態.
  compact: boolean;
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

interface DeviceCardProps {
  hostID: string;
  device: DeviceInfo;
  label: string;
  name: string;
  readouts: ReactNode;
  chart: DeviceChartProps;
  series: ChartSeries[];
  marks: DeviceMarks | null;
  onWidth: (w: number) => void;
  onHide: () => void;
}

// DeviceCard 為一張裝置小卡, 由上而下為標題列, 讀數與曲線圖. 標題列左側為裝置標籤與型號
// 名稱, 右端為隱藏鍵; 曲線圖的圖例位於繪圖區上方, 曲線圖填滿小卡的剩餘高度.
const DeviceCard = memo(function DeviceCard(p: DeviceCardProps) {
  const t = useT();
  const c = p.chart;
  const own = p.marks?.device === p.device.key ? p.marks : null;
  const hide = t("device.hide", { label: p.label });
  // 小卡被隱藏或移除時, 其曲線圖不再參與查詢寬度的計算.
  const onWidth = p.onWidth;
  useEffect(() => () => onWidth(0), [onWidth]);
  return (
    <section className="card dev-card">
      <div className="dev-head">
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
        <ChartLegend series={p.series} extra={own?.legend} />
        <Chart
          from={c.from}
          to={c.to}
          data={c.data}
          series={p.series}
          ariaLabel={t("device.chart", { label: p.label })}
          gapTitle={(start, end) => t("gap.title", { start, end })}
          onWidth={p.onWidth}
          hoverStore={c.hoverStore}
          pinned={c.pinned}
          onPin={c.onPin}
          pinHint={c.pinHint}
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

// DeviceArea 為一台主機的裝置區. 隱藏的裝置不顯示, 所有裝置皆被隱藏時只剩裝置清單按鍵.
export function DeviceArea(p: DeviceAreaProps) {
  const t = useT();
  const hidden = useHidden(p.hostID);
  const list = deviceList(p.devices);
  const shown = list.filter((d) => !isHidden(hidden, d));
  const r = p.readings;

  const cards = shown.map((d) => {
    const label = deviceLabel(d, t);
    if (p.compact) {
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
        hostID={p.hostID}
        device={d}
        label={label}
        name={deviceName(d, t)}
        readouts={readouts}
        chart={p.chart}
        series={p.series.get(d.key) ?? noSeries}
        marks={p.marks}
        onWidth={p.onWidth(d.key)}
        onHide={() => void setHiddenDevices(p.hostID, withHidden(hidden, d, true))}
      />
    );
  });

  return (
    <div className={p.compact ? "device-area compact" : "device-area"}>
      <div className="device-grid">{cards}</div>
      <DeviceListButton hostID={p.hostID} list={list} />
    </div>
  );
}
