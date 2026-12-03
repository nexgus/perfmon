import { memo } from "react";
import type { Field, FieldMax, RecordingMaxima, SizeUnits } from "../api/types";
import { ChevronDown, ChevronRight } from "../components/Icons";
import { MaximizeButton } from "../components/MaximizeButton";
import { deviceLabel, type DeviceInfo } from "../devices/model";
import { memGiga, memGigaKey } from "../format";
import { useT, type MessageKey, type Translator } from "../i18n";
import { useSizeUnits, type DeviceKey, type MaxColumn, type MaxSelection } from "../state/app";
import type { CardZoom } from "../state/maximize";

// maxColumns 為最大值卡片的欄位, 依裝置區的順序合併各種裝置小卡的讀數項目, 另加 CPU 時脈, GPU
// 時脈與記憶體時脈. label 為欄位名稱, legend 為曲線圖例中該項目的名稱.
export const maxColumns: { id: MaxColumn; label: MessageKey; legend: MessageKey }[] = [
  { id: "pressure_cpu", label: "readout.pressureCpu", legend: "legend.pressureCpu" },
  { id: "pressure_io", label: "readout.pressureIo", legend: "legend.pressureIo" },
  { id: "pressure_memory", label: "readout.pressureMemory", legend: "legend.pressureMemory" },
  { id: "load", label: "readout.load", legend: "legend.load" },
  { id: "tasks", label: "readout.tasks", legend: "legend.tasks" },
  { id: "util", label: "readout.util", legend: "legend.util" },
  { id: "sm_util", label: "readout.smUtil", legend: "legend.sm_util" },
  { id: "sm_occupancy", label: "readout.smOcc", legend: "legend.sm_occupancy" },
  { id: "tensor_util", label: "readout.tensor", legend: "legend.tensor_util" },
  { id: "mem", label: "readout.mem", legend: "legend.mem" },
  { id: "swap", label: "readout.swap", legend: "legend.swap" },
  { id: "temp", label: "readout.temp", legend: "legend.temp" },
  { id: "fan", label: "readout.fan", legend: "legend.fan" },
  { id: "power", label: "readout.power", legend: "legend.power" },
  { id: "clock_cpu", label: "readout.clockCpu", legend: "legend.clock_cpu" },
  { id: "clock_gpu", label: "readout.clockGpu", legend: "legend.clock_gpu" },
];

// gpuFields 為 GPU 的各欄位於最大值結果中的名稱.
const gpuFields: Partial<Record<MaxColumn, Field>> = {
  util: "util",
  sm_util: "sm_util",
  sm_occupancy: "sm_occupancy",
  tensor_util: "tensor_util",
  mem: "mem_used",
  temp: "temp",
  fan: "fan",
  power: "power_w",
  clock_gpu: "clock_gpu",
};

// gpmColumns 為只適用於支援 GPM 的 GPU 的欄位.
const gpmColumns: MaxColumn[] = ["sm_util", "sm_occupancy", "tensor_util"];

// systemColumns 為系統的欄位.
const systemColumns = ["pressure_cpu", "pressure_io", "pressure_memory", "load", "tasks"] as const;

// applies 回報欄位是否適用於裝置: 系統有三項壓力, LOAD 與 TASKS; 實體 CPU 有 UTIL, TEMP 與 CPU
// CLOCK, 其中 TEMP 只適用於有溫度來源的實體 CPU; 記憶體有 MEM (即 RAM) 與 SWAP; GPU 有系統, SWAP
// 與 CPU CLOCK 以外的欄位, 其中 GPM 指標只適用於支援 GPM 的 GPU.
function applies(d: DeviceInfo, col: MaxColumn): boolean {
  switch (d.kind) {
    case "sys":
      return systemColumns.some((c) => c === col);
    case "cpu":
      return col === "util" || col === "clock_cpu" || (col === "temp" && !!d.cpu?.temp);
    case "mem":
      return col === "mem" || col === "swap";
  }
  return gpuFields[col] !== undefined && (!gpmColumns.includes(col) || !!d.gpu?.gpm);
}

// findMax 回傳最大值結果中某個裝置某個欄位的最大值, 沒有時為 undefined.
export function findMax(maxima: RecordingMaxima | null | undefined, device: DeviceKey, col: MaxColumn): FieldMax | undefined {
  if (!maxima) {
    return undefined;
  }
  const [kind, id] = device.split(":");
  if (kind === "sys") {
    const c = systemColumns.find((x) => x === col);
    return c ? (maxima.system?.[c] ?? undefined) : undefined;
  }
  if (kind === "cpu") {
    const c = maxima.cpus.find((x) => x.id === Number(id));
    const m = col === "util" ? c?.util : col === "temp" ? c?.temp : col === "clock_cpu" ? c?.clock : undefined;
    return m ?? undefined;
  }
  if (kind === "mem") {
    return col === "mem" || col === "swap" ? (maxima.memory?.[col] ?? undefined) : undefined;
  }
  const f = gpuFields[col];
  return f ? maxima.gpus.find((g) => g.id === Number(id))?.fields[f] : undefined;
}

// columnName 與 columnLegend 回傳欄位於某個裝置的名稱與圖例名稱; 記憶體的 MEM 即 RAM.
export function columnName(col: MaxColumn, d: DeviceInfo, t: Translator): string {
  if (d.kind === "mem" && col === "mem") {
    return t("readout.ram");
  }
  return t(maxColumns.find((c) => c.id === col)?.label ?? "readout.util");
}

export function columnLegend(col: MaxColumn, d: DeviceInfo, t: Translator): string {
  if (d.kind === "mem" && col === "mem") {
    return t("legend.ram");
  }
  return t(maxColumns.find((c) => c.id === col)?.legend ?? "legend.util");
}

// maxValueText 回傳最大值的文字, 格式與取整同裝置小卡的讀數, 三項時脈同曲線圖圖例的數值. 記憶體與 swap 另回傳佔比,
// 取不到總量時為 null; 平均負載取一位小數; 壓力與程序與執行緒總數取整; 功耗不含上限.
function maxValueText(col: MaxColumn, m: FieldMax, d: DeviceInfo, units: SizeUnits, t: Translator): { text: string; pct: string | null } {
  const n = Math.round(m.value);
  switch (col) {
    case "util":
    case "sm_util":
    case "sm_occupancy":
    case "tensor_util":
    case "fan":
    case "pressure_cpu":
    case "pressure_io":
    case "pressure_memory":
      return { text: t("unit.percent", { value: n }), pct: null };
    case "tasks":
      return { text: String(n), pct: null };
    case "mem":
    case "swap": {
      const total = d.kind === "gpu" ? d.gpu?.mem_total : m.total;
      return {
        text: t(memGigaKey(units), { value: memGiga(n, units) }),
        pct: total ? t("unit.percent", { value: Math.round((n / total) * 100) }) : null,
      };
    }
    case "load":
      return { text: m.value.toFixed(1), pct: null };
    case "temp":
      return { text: t("unit.celsius", { value: n }), pct: null };
    case "power":
      return { text: t("unit.watt", { value: n }), pct: null };
  }
  return { text: t("unit.mhz", { value: n }), pct: null };
}

const maximaTarget = { card: "maxima" } as const;

export interface MaximaCardProps {
  // hostID 為收合狀態與放大狀態所屬主機的識別字串.
  hostID: string;
  // devices 為顯示中的裝置, 依裝置區的順序; allHidden 為主機有裝置而全部被隱藏.
  devices: DeviceInfo[];
  allHidden: boolean;
  // maxima 為整個記錄檔的最大值; undefined 為查詢中, null 為查詢失敗.
  maxima: RecordingMaxima | null | undefined;
  sel: MaxSelection | null;
  collapsed: boolean;
  onToggle: (collapsed: boolean) => void;
  // onPick 於點選數值或切換出現處時回報新的選取與該處的時刻.
  onPick: (sel: MaxSelection, t: number) => void;
  // timeText 回傳時刻的文字, 格式同固定時刻標籤.
  timeText: (us: number) => string;
  // zoom 存在時此卡片為放大的卡片, 意義同程序卡片的 zoom.
  zoom?: CardZoom | null;
}

// MaximaCard 為歷史畫面最上方的最大值卡片, 每個顯示中的裝置一列, 列出各欄位於整個記錄檔的
// 最大值; 欄位不適用於該裝置的格留白. 數值為按鍵, 點選即把固定時刻設為該數值第一處出現的時刻. 標題列右側於未選取時
// 為操作說明, 選取時為選取的項目, 出現處的序號與切換出現處的按鍵; 卡片收合時照常顯示. 標題列的
// 最右端為放大按鍵. 放大時一律展開而不改變所記住的收合狀態, 標題沒有收合箭頭, 點選沒有作用;
// 標題列最左端為來源標示, 放大按鍵改為還原按鍵, 其左側為時間控制項, 表格取得標題列以外的全部
// 高度.
export const MaximaCard = memo(function MaximaCard({
  hostID,
  devices,
  allHidden,
  maxima,
  sel,
  collapsed: storedCollapsed,
  onToggle,
  onPick,
  timeText,
  zoom,
}: MaximaCardProps) {
  const t = useT();
  const collapsed = storedCollapsed && !zoom;
  const units = useSizeUnits();

  const selMax = sel ? findMax(maxima, sel.device, sel.column) : undefined;
  const selDevice = sel ? devices.find((d) => d.key === sel.device) : undefined;
  let status;
  if (sel && selMax && selDevice) {
    const v = maxValueText(sel.column, selMax, selDevice, units, t);
    const n = selMax.runs.length;
    const params = {
      gpu: deviceLabel(selDevice, t),
      name: columnName(sel.column, selDevice, t),
      value: v.pct === null ? v.text : `${v.text} ${v.pct}`,
      index: sel.index + 1,
      count: n,
    };
    const go = (k: number) => onPick({ ...sel, index: k }, selMax.runs[k][0]);
    status = (
      <span className="max-status on">
        <span className="ellipsis">{t(n === 1 ? "history.maxSelOnce" : "history.maxSelAt", params)}</span>
        {n > 1 && (
          <>
            <button
              type="button"
              className="max-nav"
              title={t("history.maxPrev")}
              aria-label={t("history.maxPrev")}
              disabled={sel.index <= 0}
              onClick={() => go(sel.index - 1)}
            >
              ‹
            </button>
            <button
              type="button"
              className="max-nav"
              title={t("history.maxNext")}
              aria-label={t("history.maxNext")}
              disabled={sel.index >= n - 1}
              onClick={() => go(sel.index + 1)}
            >
              ›
            </button>
          </>
        )}
      </span>
    );
  } else {
    status = (
      <span className="max-status">
        <span className="ellipsis">{t("history.maxHint")}</span>
      </span>
    );
  }

  const head = (
    <div className="procs-head">
      {zoom ? (
        <>
          {zoom.source}
          <span className="card-title">
            <span className="ellipsis">{t("history.maxTitle")}</span>
          </span>
        </>
      ) : (
        <button type="button" className="card-title" aria-expanded={!collapsed} onClick={() => onToggle(!collapsed)}>
          {collapsed ? <ChevronRight /> : <ChevronDown />}
          <span className="ellipsis">{t("history.maxTitle")}</span>
        </button>
      )}
      {status}
      {zoom?.controls && <span className="card-zoom-time">{zoom.controls}</span>}
      <MaximizeButton hostID={hostID} target={maximaTarget} on={!!zoom} />
    </div>
  );

  if (collapsed) {
    return <section className="card card-collapsed max-card">{head}</section>;
  }

  const cell = (d: DeviceInfo, field: MaxColumn) => {
    if (!applies(d, field) || maxima === undefined) {
      return <td key={field} className="num" />;
    }
    const m = findMax(maxima, d.key, field);
    if (!m || m.runs.length === 0) {
      return (
        <td key={field} className="num na">
          {t("value.na")}
        </td>
      );
    }
    const v = maxValueText(field, m, d, units, t);
    const on = sel !== null && sel.device === d.key && sel.column === field;
    const first = timeText(m.runs[0][0]);
    const title =
      m.runs.length === 1 ? t("history.maxAt", { time: first }) : t("history.maxFirstAt", { time: first, count: m.runs.length });
    return (
      <td key={field} className="num max-td">
        <button
          type="button"
          className={on ? "max-cell sel" : "max-cell"}
          title={title}
          aria-pressed={on}
          onClick={() => onPick({ device: d.key, column: field, index: 0 }, m.runs[0][0])}
        >
          {v.text}
          {v.pct !== null && (
            <>
              {" "}
              <span className="max-pct">{v.pct}</span>
            </>
          )}
        </button>
      </td>
    );
  };

  return (
    <section className={zoom ? "card procs max-card card-zoomed" : "card procs max-card"}>
      {head}
      <div className="max-scroll">
        <table className="procs-table max-table">
          <thead>
            <tr>
              <th scope="col">{t("readout.device")}</th>
              {maxColumns.map((c) => (
                <th key={c.id} scope="col" className="num">
                  {t(c.label)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {allHidden && (
              <tr>
                <td colSpan={maxColumns.length + 1} className="procs-empty">
                  {t("history.maxAllHidden")}
                </td>
              </tr>
            )}
            {devices.map((d) => (
              <tr key={d.key}>
                <td>
                  <span className="gpu-badge">{deviceLabel(d, t)}</span>
                </td>
                {maxColumns.map((c) => cell(d, c.id))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
});
