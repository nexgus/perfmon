// 換算曲線的滿刻度與右側刻度. 換算曲線以 0 對應縱軸底端, 以滿刻度對應頂端, 換算為 0 至 100 後
// 畫於曲線圖; 滿刻度依該項數值於整個記錄檔的最大值往上取整齊的數值 (規格 6.2 的 "曲線圖").
// GPU, 實體 CPU 與系統的換算曲線共用本檔案的規則.
import type { QueryResult, SeriesData, SeriesValues } from "../api/types";
import type { MessageKey, Translator } from "../i18n";
import type { ChartSeries } from "./Chart";

// niceMantissas 為滿刻度的有效數字乘以 10 後的整數, 依序為 1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8;
// 以整數比較, 避免小數相乘的誤差使最大值剛好等於候選值時取到下一級.
const niceMantissas = [10, 12, 15, 20, 25, 30, 40, 50, 60, 80];

// niceFull 回傳最大值 max 的滿刻度: 10 的整數次方乘以 niceMantissas 之一 (除以 10), 取其中不小於
// max 的最小者, 例如 4609 取 5000, 105 取 120; max 不大於 0 時為 1.
export function niceFull(max: number): number {
  if (!(max > 0) || !Number.isFinite(max)) {
    return 1;
  }
  let exp = Math.floor(Math.log10(max)) - 1;
  for (let round = 0; round < 3; round++, exp++) {
    for (const m of niceMantissas) {
      const v = exp >= 0 ? m * 10 ** exp : m / 10 ** -exp;
      if (v >= max) {
        return v;
      }
    }
  }
  return 10 ** (exp + 1);
}

// numText 回傳刻度數值的文字, 不帶浮點誤差, 例如 0.75 與 2500.
export function numText(v: number): string {
  return String(Number(v.toPrecision(6)));
}

// unitOnly 回傳單位字串 key 去掉數值後的單位文字, 例如 "unit.mhz" 為 "MHz", 用於右側刻度下方的單位.
export function unitOnly(t: Translator, key: MessageKey): string {
  return t(key, { value: "" }).trim();
}

export function maxOf(...arrays: (SeriesValues | undefined)[]): number | null {
  let m: number | null = null;
  for (const a of arrays) {
    if (!a) {
      continue;
    }
    for (const v of a) {
      if (v !== null && v !== undefined && (m === null || v > m)) {
        m = v;
      }
    }
  }
  return m;
}

export function hasValue(d: SeriesData | null | undefined): boolean {
  return !!d && d.avg.some((v) => v !== null && v !== undefined);
}

export function scaled(a: SeriesValues | undefined, full: number): SeriesValues | undefined {
  if (!a) {
    return undefined;
  }
  return a.map((v) => (v === null || v === undefined ? null : (v / full) * 100));
}

// scaledSeries 回傳一條換算曲線; 顯示範圍內沒有任何數值時回傳 null, 不畫. peak 為該項數值於整個
// 記錄檔的最大值, null 表示取不到 (歷史畫面的計算失敗, 或監看畫面沒有寫入中的記錄檔), 此時以
// 顯示範圍內的最大值代替; 顯示範圍內的數值大於 peak 時 (監看畫面最新的最大值尚未送達) 以前者
// 為準, 使曲線不超出繪圖區. unit 回傳數值附單位的文字, 寫法與圖例數值相同, 用於圖例數值的寬度;
// unitLabel 為單位本身的文字, 例如 "MHz", 沒有單位時為空字串. 右側刻度只寫數字, 單位另列於
// 刻度欄的下方. base 為曲線的識別, 顏色與名稱.
export function scaledSeries(
  base: { key: string; color: string; label: string },
  res: QueryResult,
  d: SeriesData | null | undefined,
  peak: number | null,
  unit: (v: number) => string,
  unitLabel: string,
): ChartSeries | null {
  if (!d || !hasValue(d)) {
    return null;
  }
  const avg = d.avg ?? res.times.map(() => null);
  const inView = maxOf(d.max, avg) ?? 0;
  const full = niceFull(Math.max(peak ?? inView, inView));
  return {
    ...base,
    scale: [numText(0), numText(full / 2), numText(full)],
    scaleUnit: unitLabel,
    avg: scaled(avg, full) as SeriesValues,
    min: scaled(d.min, full),
    max: scaled(d.max, full),
    widest: unit(Math.round(full)),
  };
}

// scaleOwner 回傳右側刻度所屬曲線的 key: 記住的曲線 stored 畫於此圖時為該曲線, 否則為依所畫曲線的
// 順序排在最前的換算曲線; 沒有換算曲線時為 null. 預設的歸屬不寫回設定.
export function scaleOwner(series: ChartSeries[], stored: string | undefined): string | null {
  if (stored !== undefined && series.some((s) => s.key === stored && s.scale)) {
    return stored;
  }
  return series.find((s) => s.scale)?.key ?? null;
}
