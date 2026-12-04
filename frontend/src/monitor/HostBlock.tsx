import { memo, useCallback, useMemo } from "react";
import { backend } from "../api/backend";
import type { CPU, Curve, Device, Field, HostStatus, Live, Process, QueryResult } from "../api/types";
import { CURSOR_SNAP_PX, type ChartSeries } from "../chart/Chart";
import { createHoverStore } from "../chart/hoverStore";
import { fieldsFor, gpuSeries, toChartData } from "../chart/gpuSeries";
import { cpuCard, memSeries, sysSeries } from "../chart/hostSeries";
import { DeviceArea, type DeviceChartProps } from "../devices/DeviceArea";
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
import { cpuReadingAt, historyFields, liveAt, loadAt, memoryAt, systemAt } from "../history/readout";
import { emptyLive, liveStore, setProcessesCollapsed, useHostCurves, type DeviceKey } from "../state/app";
import type { Zoom } from "../state/maximize";
import { useStore } from "../state/store";
import { gridFor, gridRange } from "./liveCurves";
import { ProcessTable } from "./ProcessTable";
import { useCurveFeed } from "./useCurveFeed";
import { useLiveCurves } from "./useLiveCurves";

const noCPUs: CPU[] = [];
const noGPUs: Device[] = [];
const noProcs: Process[] = [];
const noLogical: number[] = [];
// 監看畫面的曲線圖共用的滑鼠狀態.
const hoverStore = createHoverStore();

// queryReadings 查詢主機的讀數序列, 供滑鼠位於曲線圖上時的讀數使用. 讀數序列含全部邏輯 CPU,
// 故不另列邏輯 CPU.
function queryReadings(id: string, from: number, to: number, width: number, fields: Field[], logical: number[]): Promise<QueryResult | null> {
  return backend.query(id, from, to, width, fields, logical, false, true);
}

export interface HostBlockProps {
  host: HostStatus;
  // 曲線圖的顯示範圍為 [to - span, to] (Unix 微秒); to 為 0 表示尚無取樣.
  span: number;
  to: number;
  curves: Curve[];
  procsCollapsed: boolean;
  // compact 為真時裝置區為精簡狀態, 不查詢曲線.
  compact: boolean;
  // onZoom 回報曲線圖上的滾輪與捏合縮放, 見 Chart 的 onZoom.
  onZoom: (factor: number, at: number) => void;
  // zoom 存在時只顯示放大的卡片 (裝置小卡或程序卡片), 該卡片須在畫面上, 由呼叫端確認 (見
  // zoomShown).
  zoom?: Zoom | null;
}

// HostBlock 為監看畫面中一台主機的內容: 裝置區與程序卡片. 裝置區位於上部捲動區, 自己上下捲動;
// 程序卡片固定於內容區底部, 不隨上部捲動 (版面見 .content.split). 重新連線中的主機照常顯示斷線前
// 的讀數與曲線. 讀數 (含圖例的數值) 於滑鼠位於任一張曲線圖上時顯示滑鼠所指時刻的數值, 取值
// 方式與歷史畫面相同: 另以與曲線相同的像素範圍查詢讀數序列, 取所指像素的平均值; 查得之前,
// 滑鼠不在曲線圖上, 以及滑鼠指在本次連線第一筆取樣之前的空白處時顯示最新一筆取樣. 程序卡片
// 一律顯示最新一筆.
export const HostBlock = memo(function HostBlock(p: HostBlockProps) {
  const t = useT();
  const { host } = p;
  const live: Live = useStore(liveStore, (m) => m[host.id]) ?? emptyLive(host.id);
  const [chartWidth, widthFor] = useChartWidth();
  const onToggleProcs = useCallback((collapsed: boolean) => void setProcessesCollapsed(host.id, collapsed), [host.id]);

  const devices = live.devices;
  const gpus = devices?.gpus ?? noGPUs;
  const cpus = devices?.cpus ?? noCPUs;
  // 重新連線中的主機保留斷線前的資料; 連線中的主機於收到第一筆取樣後才顯示裝置區.
  const showsData = devices !== null && (host.state === "reconnecting" || (host.state === "connected" && live.has_sample));
  const hidden = useHidden(host.id);
  const list = useMemo(() => deviceList(devices), [devices]);
  const shown = list.filter((d) => !isHidden(hidden, d));
  const logical = useLogicalCurves(host.id, cpus);
  const shownCPUs = shown.filter((d) => d.kind === "cpu").map((d) => d.id);
  const logicalIDs = logicalQuery(logical.ids, shownCPUs);
  const logicalKey = logicalIDs.join(",");
  const query = useMemo(() => logicalIDs, [logicalKey]);
  // 後端以空的欄位清單表示全部欄位; 沒有勾選任何 GPU 曲線時只查使用率, 以取得實體 CPU, 記憶體與系統的曲線.
  const fields = useMemo(() => {
    const f = fieldsFor(p.curves);
    return f.length > 0 ? f : fieldsFor(["util"]);
  }, [p.curves]);
  const enabled = showsData && !p.compact && shown.length > 0 && p.to > 0;
  const result = useLiveCurves(host.id, enabled, live.conn_start, p.to, p.span, chartWidth, fields, query);

  const hostCurves = useHostCurves();
  const data = useMemo(() => (result ? toChartData(result, t) : null), [result, t]);
  // 換算曲線的滿刻度取寫入中記錄檔至目前為止的最大值; 沒有寫入中的記錄檔時以顯示範圍內的最大值代替.
  const { series, shownLogical } = useMemo(() => {
    const m = new Map<DeviceKey, ChartSeries[]>();
    const lg = new Map<number, LogicalShown>();
    const hostMax = result?.file_max_host ?? null;
    for (const d of list) {
      if (d.kind === "cpu" && d.cpu) {
        const cm = hostMax?.cpus?.find((x) => x.id === d.id);
        const peak = cm ? { temp: cm.temp } : null;
        const ids = logical.ids.get(d.id) ?? [];
        const c = cpuCard(result, host.id, d.cpu, hostCurves.cpu, peak, ids, logical.base, t, (id) => removeLogicalCurve(host.id, id));
        lg.set(d.id, c.logical);
        if (result) {
          m.set(d.key, c.series);
        }
        continue;
      }
      if (!result) {
        continue;
      }
      if (d.kind === "sys") {
        m.set(d.key, sysSeries(result, hostCurves.system, hostMax?.system ?? null, t));
      } else if (d.kind === "mem") {
        m.set(d.key, memSeries(result, hostCurves.memory, t));
      } else {
        m.set(d.key, gpuSeries(result, d.id, d.gpu, p.curves, t, result.file_max?.find((x) => x.id === d.id)?.fields ?? {}));
      }
    }
    return { series: m, shownLogical: lg };
  }, [result, list, logical.ids, logical.base, p.curves, hostCurves, t, host.id]);

  // 滑鼠所指時刻的讀數序列, 像素範圍與曲線查詢相同, 使讀數與曲線出自同一個像素.
  const hover = useStore(hoverStore, (h) => h.t);
  const grid = enabled && chartWidth > 0 ? gridRange(gridFor(p.to, p.span, chartWidth)) : null;
  const atHover = useCurveFeed(
    host.id,
    hover !== null && grid !== null,
    grid?.from ?? 0,
    grid?.to ?? 0,
    grid?.width ?? 0,
    historyFields,
    noLogical,
    queryReadings,
  );
  // 滑鼠所指時刻早於本次連線的第一筆取樣且超出游標吸附的距離時, 該處尚無曲線, 曲線圖不畫
  // 游標, 讀數改顯示最新一筆取樣.
  const snap = grid ? ((grid.to - grid.from) / Math.max(1, grid.width)) * CURSOR_SNAP_PX : 0;
  const readAt = hover !== null && atHover !== null && hover >= live.conn_start - snap ? hover : null;

  const readings = useMemo((): Readings => {
    if (readAt !== null) {
      return {
        system: systemAt(atHover, readAt),
        cpu: (id) => {
          const cpu = cpus.find((c) => c.id === id);
          return cpu ? cpuReadingAt(atHover, cpu, readAt) : undefined;
        },
        memory: memoryAt(atHover, readAt),
        load: loadAt(atHover, readAt),
        gpu: (id) => liveAt(atHover, id, readAt),
      };
    }
    return {
      system: live.system ?? undefined,
      cpu: (id) => live.cpus?.find((c) => c.id === id),
      memory: live.memory ?? undefined,
      load: live.load_avg ?? undefined,
      gpu: (id) => (live.has_sample ? (live.gpus?.find((g) => g.id === id) ?? undefined) : undefined),
    };
  }, [live, readAt, atHover, cpus]);
  const chart = useMemo(
    (): DeviceChartProps => ({ from: p.to - p.span, to: p.to, data, hoverStore, onZoom: p.onZoom }),
    [p.to, p.span, data, p.onZoom],
  );

  if (!devices || !showsData) {
    let note: string;
    if (host.state === "disconnected") {
      // 重試用盡而保留的分頁顯示斷線原因.
      note = host.reason
        ? t("monitor.disconnectedRetries", { max: host.max_retries, reason: host.reason })
        : t("monitor.notConnected");
    } else if (host.state === "connecting") {
      note = t("monitor.connecting");
    } else {
      note = t("monitor.waiting");
    }
    return <div className="empty-note">{note}</div>;
  }

  // 放大時只顯示放大的卡片.
  const zoom = p.zoom ?? null;
  return (
    <>
      {(!zoom || zoom.card === "device") && (
        <div className={p.procsCollapsed || zoom ? "upper fill" : "upper"}>
          <DeviceArea
            hostID={host.id}
            devices={devices}
            readings={readings}
            compact={p.compact}
            fill={p.procsCollapsed}
            chart={chart}
            series={series}
            marks={null}
            logical={shownLogical}
            onWidth={widthFor}
            zoom={zoom?.card === "device" ? zoom : null}
          />
        </div>
      )}
      {(!zoom || zoom.card === "procs") && (
        <ProcessTable
          hostID={host.id}
          cpus={cpus}
          gpus={gpus}
          title={
            host.state === "reconnecting" && live.has_sample
              ? t("monitor.processesLast", { time: formatClock(live.time) })
              : t("monitor.processes")
          }
          procs={live.processes ?? noProcs}
          collapsed={p.procsCollapsed}
          onToggle={onToggleProcs}
          zoom={zoom?.card === "procs" ? zoom : null}
        />
      )}
    </>
  );
});
