import { memo, useCallback, useMemo } from "react";
import type { CPU, Curve, Device, HostStatus, Live, Process } from "../api/types";
import type { ChartSeries } from "../chart/Chart";
import { createHoverStore } from "../chart/hoverStore";
import { fieldsFor, gpuSeries, toChartData } from "../chart/gpuSeries";
import { cpuSeries, memSeries } from "../chart/hostSeries";
import { DeviceArea, type DeviceChartProps } from "../devices/DeviceArea";
import {
  deviceList,
  isHidden,
  logicalQuery,
  removeLogicalCurve,
  useHidden,
  useLogicalCurves,
  type Readings,
} from "../devices/model";
import { useChartWidth } from "../devices/useChartWidth";
import { formatClock } from "../format";
import { useT } from "../i18n";
import { emptyLive, liveStore, setProcessesCollapsed, useSizeUnits, type DeviceKey } from "../state/app";
import { useStore } from "../state/store";
import { ProcessTable } from "./ProcessTable";
import { useLiveCurves } from "./useLiveCurves";

const noCPUs: CPU[] = [];
const noGPUs: Device[] = [];
const noProcs: Process[] = [];
// 監看畫面的曲線圖共用的滑鼠狀態.
const hoverStore = createHoverStore();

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
}

// HostBlock 為監看畫面中一台主機的內容: 裝置區與程序卡片. 重新連線中的主機照常顯示斷線前
// 的讀數與曲線.
export const HostBlock = memo(function HostBlock(p: HostBlockProps) {
  const t = useT();
  const units = useSizeUnits();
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
  const logicalIDs = logicalQuery(logical.picks, shownCPUs);
  const logicalKey = logicalIDs.join(",");
  const query = useMemo(() => logicalIDs, [logicalKey]);
  // 後端以空的欄位清單表示全部欄位; 沒有勾選任何 GPU 曲線時只查使用率, 以取得實體 CPU 與記憶體的曲線.
  const fields = useMemo(() => {
    const f = fieldsFor(p.curves);
    return f.length > 0 ? f : fieldsFor(["util"]);
  }, [p.curves]);
  const enabled = showsData && !p.compact && shown.length > 0 && p.to > 0;
  const result = useLiveCurves(host.id, enabled, live.conn_start, p.to, p.span, chartWidth, fields, query);

  const data = useMemo(() => (result ? toChartData(result, t) : null), [result, t]);
  const series = useMemo(() => {
    const m = new Map<DeviceKey, ChartSeries[]>();
    if (result) {
      for (const d of list) {
        if (d.kind === "cpu") {
          m.set(d.key, cpuSeries(result, d.id, logical.picks.get(d.id) ?? [], t, (id) => removeLogicalCurve(host.id, id)));
        } else if (d.kind === "mem") {
          m.set(d.key, memSeries(result, t));
        } else {
          m.set(d.key, gpuSeries(result, d.id, d.gpu, p.curves, units, t, result.file_max?.find((x) => x.id === d.id)?.fields ?? {}));
        }
      }
    }
    return m;
  }, [result, list, logical.picks, p.curves, units, t, host.id]);

  const readings = useMemo(
    (): Readings => ({
      cpu: (id) => live.cpus?.find((c) => c.id === id),
      memory: live.memory ?? undefined,
      load: live.load_avg ?? undefined,
      gpu: (id) => (live.has_sample ? (live.gpus?.find((g) => g.id === id) ?? undefined) : undefined),
    }),
    [live],
  );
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

  return (
    <>
      <DeviceArea
        hostID={host.id}
        devices={devices}
        readings={readings}
        compact={p.compact}
        chart={chart}
        series={series}
        marks={null}
        logical={logical}
        onWidth={widthFor}
      />
      <ProcessTable
        hostID={host.id}
        gpus={gpus}
        title={
          host.state === "reconnecting" && live.has_sample
            ? t("monitor.processesLast", { time: formatClock(live.time) })
            : t("monitor.processes")
        }
        procs={live.processes ?? noProcs}
        collapsed={p.procsCollapsed}
        onToggle={onToggleProcs}
      />
    </>
  );
});
