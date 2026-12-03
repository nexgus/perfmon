// 把曲線查詢的結果換算為實體 CPU, 記憶體與系統小卡的曲線. 監看畫面與歷史畫面共用.
import type { CPU, CPUCurve, MemoryCurve, QueryResult, SeriesData, SystemCurve } from "../api/types";
import { logicalPicks, type LogicalShown } from "../devices/model";
import type { Translator } from "../i18n";
import type { ChartSeries } from "./Chart";
import { hasValue, numText, scaledSeries, unitOnly } from "./scale";

// allSystemCurves, allCPUCurves 與 allMemoryCurves 為各小卡可畫的曲線, 亦為設定頁面清單, 圖例與
// 曲線的繪製順序.
export const allSystemCurves: SystemCurve[] = ["pressure_cpu", "pressure_io", "pressure_memory", "load", "tasks"];
export const allCPUCurves: CPUCurve[] = ["util", "temp", "clock"];
export const allMemoryCurves: MemoryCurve[] = ["ram", "swap"];

// systemCurveColor, cpuCurveColor 與 memoryCurveColor 為各曲線固定的顏色 (CSS 變數名稱).
export const systemCurveColor: Record<SystemCurve, string> = {
  pressure_cpu: "--curve-1",
  pressure_io: "--curve-3",
  pressure_memory: "--curve-2",
  load: "--curve-4",
  tasks: "--curve-5",
};
export const cpuCurveColor: Record<CPUCurve, string> = { util: "--curve-1", temp: "--curve-9", clock: "--curve-8" };
export const memoryCurveColor: Record<MemoryCurve, string> = { ram: "--curve-2", swap: "--curve-7" };

// SystemPeak 與 CPUPeak 為系統與一顆實體 CPU 的換算曲線於整個記錄檔的最大值, 意義同
// HostFileMax; 取不到的項目為 null.
export interface SystemPeak {
  load: number | null;
  tasks: number | null;
}

export interface CPUPeak {
  temp: number | null;
  clock: number | null;
}

// percentSeries 回傳以百分比為值的一條曲線, 縱軸直接對應 0 至 100.
function percentSeries(res: QueryResult, key: string, color: string, label: string, d: SeriesData | null | undefined, t: Translator): ChartSeries {
  const avg = d?.avg ?? res.times.map(() => null);
  return {
    key,
    color,
    label,
    avg,
    min: d?.min,
    max: d?.max,
    widest: t("unit.percent", { value: 100 }),
  };
}

// sysSeries 回傳系統小卡的曲線, 依 allSystemCurves 的順序只含 curves 所列者. 三項壓力為百分比曲線;
// 平均負載與程序與執行緒總數為換算曲線, 數值列於讀數, 圖例只列名稱. peak 為兩項換算
// 曲線的整檔最大值: undefined 表示查詢中, 此時不畫換算曲線; null 表示取不到, 以顯示範圍內的最大值
// 代替.
export function sysSeries(res: QueryResult, curves: SystemCurve[], peak: SystemPeak | null | undefined, t: Translator): ChartSeries[] {
  const s = res.system;
  const out: ChartSeries[] = [];
  for (const c of allSystemCurves) {
    if (!curves.includes(c)) {
      continue;
    }
    const color = systemCurveColor[c];
    switch (c) {
      case "pressure_cpu":
        out.push(percentSeries(res, c, color, t("legend.pressureCpu"), s?.pressure_cpu, t));
        break;
      case "pressure_io":
        out.push(percentSeries(res, c, color, t("legend.pressureIo"), s?.pressure_io, t));
        break;
      case "pressure_memory":
        out.push(percentSeries(res, c, color, t("legend.pressureMemory"), s?.pressure_memory, t));
        break;
      default: {
        if (peak === undefined) {
          break;
        }
        const label = t(c === "load" ? "legend.load" : "legend.tasks");
        const d = c === "load" ? s?.load1 : s?.tasks;
        const x = scaledSeries({ key: c, color, label }, res, d, peak?.[c] ?? null, numText, "");
        if (x) {
          out.push(x);
        }
      }
    }
  }
  return out;
}

// CPUCard 為一張 CPU 小卡的曲線與所示的邏輯 CPU (見 devices/model.ts 的 logicalPicks).
export interface CPUCard {
  series: ChartSeries[];
  logical: LogicalShown;
}

// cpuCard 回傳一張 CPU 小卡的曲線: 依 allCPUCurves 的順序為 curves 所列的使用率, 溫度與時脈, 其後
// 為已加入的邏輯 CPU, 依加入的先後. 使用率為百分比曲線; 溫度與時脈為換算曲線, 沒有溫度來源的實體
// CPU 不畫溫度. 畫出的使用率, 溫度與時脈曲線各佔用一種邏輯 CPU 曲線的顏色, 邏輯 CPU 上限因此逐一減少.
// res 為 null (尚無查詢結果) 時沒有曲線; 此時與 peak 為 undefined (整檔最大值查詢中) 時, 邏輯 CPU
// 依勾選的使用率, 溫度與時脈推定佔用的顏色, 使上限不因查詢先後而來回改變. ids 為該
// 實體 CPU 已加入的邏輯 CPU, 依加入的先後; base 為未扣除佔用顏色的上限 (色表的 9 種顏色). peak 的意義同 sysSeries.
// onRemove 移除一個邏輯 CPU 的曲線.
export function cpuCard(
  res: QueryResult | null,
  hostID: string,
  cpu: CPU,
  curves: CPUCurve[],
  peak: CPUPeak | null | undefined,
  ids: number[],
  base: number,
  t: Translator,
  onRemove: (id: number) => void,
): CPUCard {
  const selected = curves.filter((c) => c !== "temp" || cpu.temp).map((c) => cpuCurveColor[c]);
  if (!res) {
    return { series: [], logical: logicalPicks(hostID, cpu, ids, base, selected) };
  }
  const c = res.cpus?.find((x) => x.id === cpu.id);
  const out: ChartSeries[] = [];
  for (const k of allCPUCurves) {
    if (!curves.includes(k)) {
      continue;
    }
    const color = cpuCurveColor[k];
    if (k === "util") {
      out.push(percentSeries(res, k, color, t("legend.util"), c?.util, t));
      continue;
    }
    if (peak === undefined || (k === "temp" && !cpu.temp)) {
      continue;
    }
    const unitKey = k === "temp" ? "unit.celsius" : "unit.mhz";
    const unit = (v: number) => t(unitKey, { value: numText(v) });
    const label = t(k === "temp" ? "legend.temp" : "legend.clock_cpu");
    const x = scaledSeries({ key: k, color, label }, res, k === "temp" ? c?.temp : c?.clock, peak?.[k] ?? null, unit, unitOnly(t, unitKey));
    if (x) {
      out.push(x);
    }
  }
  const taken = peak === undefined ? selected : out.filter((s) => s.key === "util" || s.key === "temp" || s.key === "clock").map((s) => s.color);
  const logical = logicalPicks(hostID, cpu, ids, base, taken);
  for (const p of logical.picks) {
    const s = percentSeries(res, `logical:${p.id}`, p.color, t("legend.logical", { id: p.id }), res.logical_cpus?.[String(p.id)], t);
    s.onRemove = () => onRemove(p.id);
    s.removeLabel = t("legend.removeLogical", { id: p.id });
    out.push(s);
  }
  return { series: out, logical };
}

// memSeries 回傳記憶體小卡的曲線, 依 allMemoryCurves 的順序只含 curves 所列者; 兩者皆為百分比
// 曲線. 主機沒有 swap 時 swap 佔比全為留空的點, 不畫.
export function memSeries(res: QueryResult, curves: MemoryCurve[], t: Translator): ChartSeries[] {
  const out: ChartSeries[] = [];
  if (curves.includes("ram")) {
    out.push(percentSeries(res, "ram", memoryCurveColor.ram, t("legend.ram"), res.memory?.ram, t));
  }
  if (curves.includes("swap") && hasValue(res.memory?.swap)) {
    out.push(percentSeries(res, "swap", memoryCurveColor.swap, t("legend.swap"), res.memory?.swap, t));
  }
  return out;
}
