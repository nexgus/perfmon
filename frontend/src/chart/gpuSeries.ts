// 把曲線查詢的結果換算為曲線圖 (chart/Chart.tsx) 的輸入. 監看畫面與歷史畫面共用.
import type { Curve, Device, Field, Gap, QueryResult, SeriesValues } from "../api/types";
import type { Translator } from "../i18n";
import type { ChartData, ChartGap, ChartSeries } from "./Chart";
import { hasValue, numText, scaled, scaledSeries, unitOnly } from "./scale";

// allCurves 為曲線選單的順序, 亦為圖例與曲線的繪製順序.
export const allCurves: Curve[] = ["util", "sm_util", "sm_occupancy", "tensor_util", "mem", "temp", "fan", "power", "clock_gpu"];

// curveColor 為各曲線固定的顏色 (CSS 變數名稱), 與是否被選取無關.
export const curveColor: Record<Curve, string> = {
  util: "--curve-1",
  sm_util: "--curve-3",
  sm_occupancy: "--curve-6",
  tensor_util: "--curve-4",
  mem: "--curve-2",
  temp: "--curve-9",
  fan: "--curve-5",
  power: "--curve-7",
  clock_gpu: "--curve-8",
};

export const curveField: Record<Curve, Field> = {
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

// fieldsFor 回傳畫出 curves 所需查詢的欄位, 依 allCurves 的順序.
export function fieldsFor(curves: Curve[]): Field[] {
  return allCurves.filter((c) => curves.includes(c)).map((c) => curveField[c]);
}

// gapDetail 回傳無資料時段的原因文字, 規則見規格 6.2 的 "無資料時段".
export function gapDetail(g: Gap, t: Translator): string {
  switch (g.reason) {
    case "error":
    case "disconnect":
      return g.message || t("gap.unknown");
    case "not_connected":
      return t("gap.notConnected");
  }
  return t("gap.unknown");
}

// toChartData 取出查詢結果中與 GPU 無關的部分. extraGaps 為呼叫端另行標示的無資料
// 時段, 例如歷史畫面中記錄範圍以外的時段.
export function toChartData(res: QueryResult, t: Translator, extraGaps: ChartGap[] = []): ChartData {
  return {
    binned: res.binned,
    binSpan: res.binned && res.width > 0 ? (res.to - res.from) / res.width : 0,
    times: res.times ?? [],
    breaks: res.breaks ?? [],
    gaps: [...(res.gaps ?? []).map((g) => ({ start: g.start, end: g.end, detail: gapDetail(g, t) })), ...extraGaps],
  };
}

// FileMaxValues 為單張 GPU 各欄位於整個記錄檔的最大值 (原始取樣值).
export type FileMaxValues = Partial<Record<Field, number>>;

// gpuSeries 回傳一張 GPU 的曲線. 使用率與記憶體佔比以 0 至 100 為縱軸; SM 使用率, SM 佔用率與張量使用率
// 同為百分比, 直接對應 0 至 100, 但顯示範圍內沒有值時不畫. 溫度, 風扇轉速, 功耗與 GPU 時脈為
// 換算曲線, 滿刻度見 chart/scale.ts 的 scaledSeries; 硬體回報的上限不作為滿刻度.
//
// fileMax 為該 GPU 的整檔最大值: undefined 表示查詢中, 此時不畫換算曲線; null 表示查詢失敗, 此時
// 以顯示範圍內的最大值代替整檔最大值; 欄位缺值時亦以顯示範圍內的最大值代替. 取不到記憶體總量時
// 不畫記憶體佔比.
export function gpuSeries(
  res: QueryResult,
  gpuID: number,
  device: Device | undefined,
  curves: Curve[],
  t: Translator,
  fileMax: FileMaxValues | null | undefined,
): ChartSeries[] {
  const g = res.gpus?.find((x) => x.id === gpuID);
  const out: ChartSeries[] = [];
  const pctWidest = t("unit.percent", { value: 100 });
  for (const c of allCurves) {
    if (!curves.includes(c)) {
      continue;
    }
    const d = g?.fields[curveField[c]] ?? null;
    const avg = d?.avg ?? res.times.map(() => null);
    const base = { key: c, color: curveColor[c], label: t(`legend.${c}`) };
    if (c === "util" || c === "sm_util" || c === "sm_occupancy" || c === "tensor_util") {
      if (c !== "util" && !hasValue(d)) {
        continue;
      }
      out.push({ ...base, avg, min: d?.min, max: d?.max, widest: pctWidest });
      continue;
    }
    if (c === "mem") {
      const total = device?.mem_total;
      if (!total) {
        continue;
      }
      const pct = scaled(avg, total) as SeriesValues;
      out.push({
        ...base,
        avg: pct,
        min: scaled(d?.min, total),
        max: scaled(d?.max, total),
        widest: pctWidest,
      });
      continue;
    }
    if (fileMax === undefined) {
      continue;
    }
    const unitKey = c === "temp" ? "unit.celsius" : c === "fan" ? "unit.percent" : c === "power" ? "unit.watt" : "unit.mhz";
    const s = scaledSeries(base, res, d, fileMax?.[curveField[c]] ?? null, (v) => t(unitKey, { value: numText(v) }), unitOnly(t, unitKey));
    if (s) {
      out.push(s);
    }
  }
  return out;
}
