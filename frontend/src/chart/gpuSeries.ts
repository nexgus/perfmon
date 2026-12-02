// 把曲線查詢的結果換算為曲線圖 (chart/Chart.tsx) 的輸入. 監看畫面與歷史畫面共用.
import type { Curve, Device, Field, Gap, QueryResult, SeriesData, SeriesValues } from "../api/types";
import type { Translator } from "../i18n";
import type { ChartData, ChartGap, ChartSeries } from "./Chart";

// allCurves 為曲線選單的順序, 亦為圖例與曲線的繪製順序.
export const allCurves: Curve[] = ["util", "sm_util", "sm_occupancy", "tensor_util", "mem", "temp", "fan", "power", "clock_gpu", "clock_mem"];

// extraCurveColors 為加選曲線 (使用率與記憶體佔比以外的曲線) 可取用的顏色, 依取用的先後.
const extraCurveColors = ["--curve-3", "--curve-4", "--curve-5", "--curve-6", "--curve-7"];

// extraAssigned 為各加選曲線所取用的顏色 (extraCurveColors 的索引), 曲線的選擇為全域設定,
// 故所有主機, 所有 GPU 小卡, 監看畫面與歷史畫面共用, 只存在於程式執行期間. 曲線移除時釋出其
// 顏色, 其餘曲線的顏色不變; 重新啟動程式後依記住的先後重新取用.
const extraAssigned = new Map<Curve, number>();

// assignCurveColors 依曲線的選擇 (依加入的先後) 更新加選曲線的顏色: 已取用者維持不變, 新加入者
// 取目前未被使用的第一種顏色, 已移除者釋出其顏色. 重複呼叫並傳入相同的選擇不會有變化.
export function assignCurveColors(curves: Curve[]): void {
  const extras: Curve[] = curves.filter((c) => c !== "util" && c !== "mem");
  for (const c of [...extraAssigned.keys()]) {
    if (!extras.includes(c)) {
      extraAssigned.delete(c);
    }
  }
  const used = new Set(extraAssigned.values());
  for (const c of extras) {
    if (extraAssigned.has(c)) {
      continue;
    }
    let i = 0;
    while (used.has(i) && i < extraCurveColors.length - 1) {
      i++;
    }
    used.add(i);
    extraAssigned.set(c, i);
  }
}

// curveColor 回傳曲線的顏色 (CSS 變數名稱). 使用率與記憶體佔比的顏色固定; 加選曲線的顏色見
// assignCurveColors, 尚未取得顏色者 (未被選取) 回傳 null.
export function curveColor(c: Curve): string | null {
  if (c === "util") {
    return "--curve-1";
  }
  if (c === "mem") {
    return "--curve-2";
  }
  const i = extraAssigned.get(c);
  return i === undefined ? null : extraCurveColors[i];
}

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
  clock_mem: "clock_mem",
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

function maxOf(...arrays: (SeriesValues | undefined)[]): number | null {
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

function hasValue(d: SeriesData | null | undefined): boolean {
  return !!d && d.avg.some((v) => v !== null && v !== undefined);
}

function scaled(a: SeriesValues | undefined, full: number): SeriesValues | undefined {
  if (!a) {
    return undefined;
  }
  return a.map((v) => (v === null || v === undefined ? null : (v / full) * 100));
}

// FileMaxValues 為單張 GPU 各欄位於整個記錄檔的最大值 (原始取樣值).
export type FileMaxValues = Partial<Record<Field, number>>;

// gpuSeries 回傳一張 GPU 的曲線. 使用率與記憶體佔比以 0 至 100 為縱軸; 加選的曲線依
// 規格 6.2 的滿刻度規則換算 (SM 使用率, SM 佔用率與 tensor 使用率同為百分比, 與使用率
// 相同直接對應 0 至 100, 但顯示範圍內沒有值時不畫): 溫度以 100 度, 風扇轉速以 100%, 功耗與時脈以 devices
// 訊息的上限為滿刻度; 整檔最大值超過上限, 或取不到上限時, 改以整檔最大值為滿刻度,
// 圖例標示該值. 滿刻度因此不隨顯示範圍改變.
//
// fileMax 為該 GPU 的整檔最大值: undefined 表示查詢中, 此時不畫加選的曲線; null 表示查詢
// 失敗, 此時以顯示範圍內的最大值代替整檔最大值; 欄位缺值時亦以顯示範圍內的最大值代替.
// 顯示範圍內的值超過依上述規則所得的滿刻度時 (例如最新的整檔最大值尚未送達), 改以兩者
// 較大者為滿刻度, 使曲線不超出繪圖區. 取不到記憶體總量時不畫記憶體佔比; 加選的曲線於
// 顯示範圍內完全沒有值時不畫.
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
  assignCurveColors(curves);
  const pctWidest = t("unit.percent", { value: 100 });
  for (const c of allCurves) {
    if (!curves.includes(c)) {
      continue;
    }
    const d = g?.fields[curveField[c]] ?? null;
    const avg = d?.avg ?? res.times.map(() => null);
    const base = { key: c, color: curveColor(c) ?? "--text-3", label: t(`legend.${c}`) };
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
    if (fileMax === undefined || !hasValue(d)) {
      continue;
    }
    const unitKey = c === "temp" ? "unit.celsius" : c === "fan" ? "unit.percent" : c === "power" ? "unit.watt" : "unit.mhz";
    const limit =
      c === "temp" || c === "fan"
        ? 100
        : c === "power"
          ? device?.power_max_w
          : c === "clock_gpu"
            ? device?.clock_gpu_max
            : device?.clock_mem_max;
    const inView = maxOf(d?.max, avg) ?? 0;
    const peak = fileMax?.[curveField[c]] ?? inView;
    let fallback = !limit || peak > limit;
    let full = Math.max(1, fallback ? Math.ceil(peak) : (limit as number));
    if (inView > full) {
      fallback = true;
      full = Math.max(1, Math.ceil(Math.max(inView, peak)));
    }
    const fullText = t(unitKey, { value: full });
    out.push({
      ...base,
      scaleLabel: fallback ? t("legend.maxInRecording", { value: fullText }) : fullText,
      avg: scaled(avg, full) as SeriesValues,
      min: scaled(d?.min, full),
      max: scaled(d?.max, full),
      widest: t(unitKey, { value: Math.max(full, c === "temp" || c === "fan" ? 100 : 0) }),
    });
  }
  return out;
}
