// 把曲線查詢的結果換算為實體 CPU, 記憶體與系統小卡的曲線. 監看畫面與歷史畫面共用.
import type { QueryResult, SeriesData } from "../api/types";
import type { LogicalPick } from "../devices/model";
import type { Translator } from "../i18n";
import type { ChartSeries } from "./Chart";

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

// sysSeries 回傳系統小卡的曲線, 依序為 CPU, I/O 與記憶體的壓力. 三條曲線的名稱已列於讀數, 不另設
// 圖例.
export function sysSeries(res: QueryResult, t: Translator): ChartSeries[] {
  const s = res.system;
  return [
    percentSeries(res, "pressure_cpu", "--curve-util", t("legend.pressureCpu"), s?.pressure_cpu, t),
    percentSeries(res, "pressure_io", "--curve-clk-mem", t("legend.pressureIo"), s?.pressure_io, t),
    percentSeries(res, "pressure_memory", "--curve-mem", t("legend.pressureMemory"), s?.pressure_memory, t),
  ];
}

// cpuSeries 回傳一張 CPU 小卡的曲線: Util 一律畫出, 其後為已加入的邏輯 CPU, 依加入的先後.
// onRemove 移除一個邏輯 CPU 的曲線.
export function cpuSeries(res: QueryResult, cpuID: number, picks: LogicalPick[], t: Translator, onRemove: (id: number) => void): ChartSeries[] {
  const util = res.cpus?.find((c) => c.id === cpuID)?.util;
  const out = [percentSeries(res, "util", "--curve-util", t("legend.util"), util, t)];
  for (const p of picks) {
    const s = percentSeries(res, `logical:${p.id}`, p.color, t("legend.logical", { id: p.id }), res.logical_cpus?.[String(p.id)], t);
    s.onRemove = () => onRemove(p.id);
    s.removeLabel = t("legend.removeLogical", { id: p.id });
    out.push(s);
  }
  return out;
}

// memSeries 回傳記憶體小卡的曲線, 即 RAM 的佔比.
export function memSeries(res: QueryResult, t: Translator): ChartSeries[] {
  return [percentSeries(res, "ram", "--curve-mem", t("legend.ram"), res.memory?.ram, t)];
}
