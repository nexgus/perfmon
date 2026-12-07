import { memo, useCallback, useEffect, useMemo, useRef } from "react";
import { backend } from "../api/backend";
import type {
  CPU,
  CPUReading,
  Curve,
  Field,
  FieldMax,
  LiveGPU,
  MemoryReading,
  SystemReading,
  Process,
  QueryResult,
  RecordingInfo,
  RecordingMaxima,
} from "../api/types";
import type { ChartEdge, ChartGap, ChartSeries } from "../chart/Chart";
import type { ChartRange } from "../chart/RangeBar";
import { createHoverStore } from "../chart/hoverStore";
import { gpuSeries, toChartData, type FileMaxValues } from "../chart/gpuSeries";
import { cpuCard, memSeries, sysSeries, type CPUPeak, type SystemPeak } from "../chart/hostSeries";
import { DeviceArea, type DeviceChartProps, type DeviceMarks } from "../devices/DeviceArea";
import {
  deviceList,
  isHidden,
  logicalQuery,
  removeLogicalCurve,
  useHidden,
  useLogicalCurves,
  type LogicalShown,
  type Readings,
} from "../devices/model";
import { useChartWidth } from "../devices/useChartWidth";
import { formatClock } from "../format";
import { useT } from "../i18n";
import { ProcessTable } from "../monitor/ProcessTable";
import { useCurveFeed } from "../monitor/useCurveFeed";
import {
  clearHistoryMaxSel,
  setMaximaCollapsed,
  setProcessesCollapsed,
  useHostCurves,
  type DeviceKey,
  type MaxSelection,
} from "../state/app";
import type { Zoom } from "../state/maximize";
import { useStore } from "../state/store";
import { columnLegend, findMax, MaximaCard } from "./MaximaCard";
import { cpuReadingAt, historyFields, liveAt, loadAt, memoryAt, sampleGPU, systemAt } from "./readout";
import { useProcessesAt } from "./useProcessesAt";
import { useSampleAt } from "./useSampleAt";

const noCPUs: CPU[] = [];
const noProcs: Process[] = [];
// MaxQueryWidth 為曲線查詢的像素寬度上限, 不得大於後端的 MaxWidth.
const MaxQueryWidth = 4096;
// 歷史畫面的曲線圖共用的滑鼠狀態.
const hoverStore = createHoverStore();

// fileMaxOf 取出一張 GPU 各欄位的整檔最大值, 供 gpuSeries 決定滿刻度; undefined 與 null
// 沿用 useMaxima 的意義, 分別為查詢中與查詢失敗.
export function fileMaxOf(maxima: RecordingMaxima | null | undefined, gpu: number): FileMaxValues | null | undefined {
  if (!maxima) {
    return maxima;
  }
  const out: FileMaxValues = {};
  const fields = maxima.gpus.find((g) => g.id === gpu)?.fields ?? {};
  for (const [f, m] of Object.entries(fields) as [Field, FieldMax][]) {
    out[f] = m.value;
  }
  return out;
}

// cpuPeakOf 與 sysPeakOf 取出實體 CPU 與系統的換算曲線的整檔最大值, 供 cpuCard 與 sysSeries 決定
// 滿刻度; undefined 與 null 的意義同 fileMaxOf.
export function cpuPeakOf(maxima: RecordingMaxima | null | undefined, cpu: number): CPUPeak | null | undefined {
  if (!maxima) {
    return maxima;
  }
  const c = maxima.cpus.find((x) => x.id === cpu);
  return { temp: c?.temp?.value ?? null };
}

export function sysPeakOf(maxima: RecordingMaxima | null | undefined): SystemPeak | null | undefined {
  if (!maxima) {
    return maxima;
  }
  return { load: maxima.system?.load?.value ?? null, tasks: maxima.system?.tasks?.value ?? null };
}

function queryRecording(path: string, from: number, to: number, width: number, fields: Field[], logical: number[]): Promise<QueryResult | null> {
  return backend.queryRecording(path, from, to, width, fields, logical, true);
}

// Shown 為讀數最近一次所示的內容, 供固定時刻的取樣查得之前維持前一個畫面的讀數.
interface Shown {
  system: SystemReading | undefined;
  gpus: Map<number, LiveGPU | undefined>;
  cpus: Map<number, CPUReading | undefined>;
  memory: MemoryReading | undefined;
  load: (number | null)[] | undefined;
}

// HistoryDataStatus 為顯示範圍內曲線資料的狀況, 供工具列的裁剪與匯出圖片按鍵決定是否可按. ready
// 為曲線的查詢已有結果 (沒有顯示中的裝置時不查詢, 視為已有); samples 為顯示範圍內的取樣筆數.
export interface HistoryDataStatus {
  ready: boolean;
  samples: number;
}

export interface HistoryBlockProps {
  info: RecordingInfo;
  // onStatus 於曲線資料的狀況改變時回報.
  onStatus?: (s: HistoryDataStatus) => void;
  // maxima 為整個記錄檔的最大值; undefined 為查詢中, null 為查詢失敗.
  maxima: RecordingMaxima | null | undefined;
  // from 與 to 為顯示範圍 (Unix 微秒).
  from: number;
  to: number;
  curves: Curve[];
  procsCollapsed: boolean;
  maximaCollapsed: boolean;
  // compact 為真時裝置區為精簡狀態, 不查詢曲線.
  compact: boolean;
  // pinned 為歷史畫面的固定時刻 (Unix 微秒), null 為未固定. onPin 於點選曲線圖時
  // 回報該處的時刻.
  pinned: number | null;
  onPin: (t: number) => void;
  // maxSel 為最大值卡片的選取; onMaxPick 於點選最大值時回報新的選取與該處的時刻. timeText 回傳時刻的文字, 格式同固定時刻標籤.
  maxSel: MaxSelection | null;
  onMaxPick: (sel: MaxSelection, t: number) => void;
  timeText: (us: number) => string;
  // edge 為曲線圖的橫向捲動介面, range 為曲線圖上方的顯示範圍指示器. onZoom 回報曲線圖上的滾輪
  // 與捏合縮放.
  edge: ChartEdge;
  range: ChartRange;
  onZoom: (factor: number, at: number) => void;
  // cursorDate 為真 (記錄檔的起訖時刻不在同一天) 時, 曲線圖游標下方的時刻標籤含日期.
  cursorDate: boolean;
  // zoom 存在時只顯示放大的卡片, 該卡片須在畫面上, 由呼叫端確認 (見 zoomShown).
  zoom?: Zoom | null;
}

// HistoryBlock 為歷史畫面中記錄檔的內容: 最大值卡片, 裝置區與程序卡片. 最大值卡片與裝置區位於
// 上部捲動區, 自己上下捲動; 程序卡片固定於內容區底部, 不隨上部捲動 (版面見 .content.split). 讀數與程序卡片顯示
// 滑鼠在曲線圖上所指的時刻; 滑鼠不在曲線圖上時, 有固定時刻則顯示固定時刻, 否則顯示顯示
// 範圍右緣的時刻. 固定時刻的讀數為當筆取樣的實際數值, 不取曲線查詢的平均值. 其餘時刻的
// 所有讀數 (含精簡狀態), 取曲線查詢於所指像素的平均值: 曲線查詢另附讀數用的序列, 涵蓋 GPU 的
// 各項, 各實體 CPU 的 UTIL, 溫度與時脈, 邏輯 CPU 小格, 記憶體, swap, 平均負載與系統小卡的讀數, 使同一張小卡上的數值
// 出自同一個像素.
export const HistoryBlock = memo(function HistoryBlock({
  info,
  onStatus,
  maxima,
  from,
  to,
  curves,
  procsCollapsed,
  maximaCollapsed,
  compact,
  pinned,
  onPin,
  maxSel,
  onMaxPick,
  timeText,
  edge,
  range,
  onZoom,
  cursorDate,
  zoom = null,
}: HistoryBlockProps) {
  const t = useT();
  const devices = info.devices;
  const gpus = devices.gpus;
  const cpus = devices.cpus ?? noCPUs;
  const [chartWidth, widthFor] = useChartWidth();
  const hover = useStore(hoverStore, (h) => h.t);
  const onToggleProcs = useCallback((c: boolean) => void setProcessesCollapsed(info.host, c), [info.host]);
  const onToggleMaxima = useCallback((c: boolean) => void setMaximaCollapsed(info.host, c), [info.host]);

  const hidden = useHidden(info.host);
  const list = useMemo(() => deviceList(devices), [devices]);
  const shown = useMemo(() => list.filter((d) => !isHidden(hidden, d)), [list, hidden]);
  const logical = useLogicalCurves(info.host, cpus);
  const logicalIDs = logicalQuery(
    logical.ids,
    shown.filter((d) => d.kind === "cpu").map((d) => d.id),
  );
  const logicalKey = logicalIDs.join(",");
  const query = useMemo(() => logicalIDs, [logicalKey]);

  // 精簡狀態沒有曲線圖可量測寬度, 查詢沿用最後一次量得的寬度, 從未量得時以視窗寬度為準.
  const lastWidth = useRef(0);
  if (chartWidth > 0) {
    lastWidth.current = chartWidth;
  }
  const queryWidth = compact ? Math.min(MaxQueryWidth, lastWidth.current > 0 ? lastWidth.current : Math.max(1, window.innerWidth)) : chartWidth;
  const result = useCurveFeed(info.path, shown.length > 0, from, to, queryWidth, historyFields, query, queryRecording);
  const curveResult = compact ? null : result;
  const ready = shown.length === 0 || result !== null;
  const sampleCount = shown.length === 0 ? 1 : (result?.samples ?? 0);
  useEffect(() => {
    onStatus?.({ ready, samples: sampleCount });
  }, [ready, sampleCount, onStatus]);

  // 已選取之格所屬的裝置被隱藏時, 選取隨之解除, 固定時刻保留.
  const selHidden = maxSel !== null && !shown.some((d) => d.key === maxSel.device);
  useEffect(() => {
    if (selHidden) {
      clearHistoryMaxSel();
    }
  }, [selHidden]);

  // 記錄檔起訖之外的時段沒有資料, 以無資料時段標示.
  const outside = useMemo((): ChartGap[] => {
    const out: ChartGap[] = [];
    if (info.start > from) {
      out.push({
        start: from,
        end: info.start,
        title: t("gap.before", { time: formatClock(info.start) }),
        detail: t("gap.notConnected"),
      });
    }
    if (info.end < to) {
      out.push({
        start: info.end,
        end: to,
        title: t("gap.after", { time: formatClock(info.end) }),
        detail: t("gap.notConnected"),
      });
    }
    return out;
  }, [info.start, info.end, from, to, t]);

  const hostCurves = useHostCurves();
  const data = useMemo(() => (curveResult ? toChartData(curveResult, t, outside) : null), [curveResult, t, outside]);
  const { series, shownLogical } = useMemo(() => {
    const m = new Map<DeviceKey, ChartSeries[]>();
    const lg = new Map<number, LogicalShown>();
    for (const d of list) {
      if (d.kind === "cpu" && d.cpu) {
        const ids = logical.ids.get(d.id) ?? [];
        const c = cpuCard(curveResult, info.host, d.cpu, hostCurves.cpu, cpuPeakOf(maxima, d.id), ids, logical.base, t, (id) =>
          removeLogicalCurve(info.host, id),
        );
        lg.set(d.id, c.logical);
        if (curveResult) {
          m.set(d.key, c.series);
        }
        continue;
      }
      if (!curveResult) {
        continue;
      }
      if (d.kind === "sys") {
        m.set(d.key, sysSeries(curveResult, hostCurves.system, sysPeakOf(maxima), t));
      } else if (d.kind === "mem") {
        m.set(d.key, memSeries(curveResult, hostCurves.memory, t));
      } else {
        m.set(d.key, gpuSeries(curveResult, d.id, d.gpu, curves, t, fileMaxOf(maxima, d.id)));
      }
    }
    return { series: m, shownLogical: lg };
  }, [curveResult, list, logical.ids, logical.base, hostCurves, curves, t, maxima, info.host]);

  // 選取最大值時, 該裝置的曲線圖頂端標出該欄位的所有出現處, 圖例最後加一項說明.
  const selDevice = maxSel ? shown.find((d) => d.key === maxSel.device) : undefined;
  const selMax = maxSel ? findMax(maxima, maxSel.device, maxSel.column) : undefined;
  const marks = useMemo((): DeviceMarks | null => {
    if (!maxSel || !selMax || !selDevice) {
      return null;
    }
    return {
      device: maxSel.device,
      marks: { runs: selMax.runs, color: "--text" },
      legend: { key: "max-marks", label: t("history.maxMarks", { name: columnLegend(maxSel.column, selDevice, t) }), color: "--text" },
    };
  }, [maxSel, selMax, selDevice, t]);

  // 有固定時刻且滑鼠不在曲線圖上時, 讀數取固定時刻的取樣; 查得之前維持前一個畫面的讀數.
  const readAt = hover ?? pinned ?? to;
  const fromSample = hover === null && pinned !== null;
  const sample = useSampleAt(info.path, pinned);
  const sampleReady = sample !== undefined && sample.path === info.path && sample.t === pinned;
  const last = useRef<Shown>({ system: undefined, gpus: new Map(), cpus: new Map(), memory: undefined, load: undefined });
  const exact = fromSample ? (sampleReady ? (sample?.sample ?? null) : undefined) : null;

  const readings: Readings = {
    system: (() => {
      const v = fromSample ? (exact === undefined ? last.current.system : (exact?.system ?? undefined)) : systemAt(result, readAt);
      last.current.system = v;
      return v;
    })(),
    cpu: (id) => {
      let v: CPUReading | undefined;
      if (fromSample) {
        v = exact === undefined ? last.current.cpus.get(id) : (exact?.cpus.find((c) => c.id === id) ?? undefined);
      } else {
        const cpu = cpus.find((c) => c.id === id);
        v = cpu ? cpuReadingAt(result, cpu, readAt) : undefined;
      }
      last.current.cpus.set(id, v);
      return v;
    },
    memory: (() => {
      const v = fromSample ? (exact === undefined ? last.current.memory : (exact?.memory ?? undefined)) : memoryAt(result, readAt);
      last.current.memory = v;
      return v;
    })(),
    load: (() => {
      const v = fromSample ? (exact === undefined ? last.current.load : (exact?.load_avg ?? undefined)) : loadAt(result, readAt);
      last.current.load = v;
      return v;
    })(),
    gpu: (id) => {
      let v: LiveGPU | undefined;
      if (fromSample) {
        v = exact === undefined ? last.current.gpus.get(id) : sampleGPU(exact, id);
      } else {
        v = liveAt(result, id, readAt);
      }
      last.current.gpus.set(id, v);
      return v;
    },
  };

  const chart = useMemo(
    (): DeviceChartProps => ({ from, to, data, hoverStore, cursorDate, pinned, onPin, edge, range, onZoom }),
    [from, to, data, cursorDate, pinned, onPin, edge, range, onZoom],
  );
  const procs = useProcessesAt(info.path, readAt);

  // 放大時只顯示放大的卡片.
  return (
    <>
      {(!zoom || zoom.card === "device") && (
        <div className={procsCollapsed || zoom ? "upper fill" : "upper"}>
          {!zoom && (
            <MaximaCard
              devices={shown}
              allHidden={list.length > 0 && shown.length === 0}
              maxima={maxima}
              sel={selHidden ? null : maxSel}
              collapsed={maximaCollapsed}
              onToggle={onToggleMaxima}
              onPick={onMaxPick}
              timeText={timeText}
            />
          )}
          <DeviceArea
            hostID={info.host}
            devices={devices}
            readings={readings}
            compact={compact}
            fill={procsCollapsed}
            chart={chart}
            series={series}
            marks={marks}
            logical={shownLogical}
            onWidth={widthFor}
            zoom={zoom?.card === "device" ? zoom : null}
          />
        </div>
      )}
      {(!zoom || zoom.card === "procs") && (
        <ProcessTable
          hostID={info.host}
          cpus={cpus}
          gpus={gpus}
          title={
            procs === undefined
              ? t("monitor.processes")
              : procs === null
                ? t("history.noProcessRecord", { time: formatClock(readAt) })
                : t("history.processesAt", { time: formatClock(procs.time) })
          }
          procs={procs?.processes ?? noProcs}
          emptyText={t("history.noProcesses")}
          missingText={t("history.processAbsent")}
          collapsed={procsCollapsed}
          onToggle={onToggleProcs}
          zoom={zoom?.card === "procs" ? zoom : null}
        />
      )}
    </>
  );
});
