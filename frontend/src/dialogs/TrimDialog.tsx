import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { backend } from "../api/backend";
import { serviceError } from "../api/errors";
import type { ChartSeries } from "../chart/Chart";
import { drawChart } from "../chart/Chart";
import { gpuSeries, toChartData } from "../chart/gpuSeries";
import { cpuCard, memSeries, sysSeries } from "../chart/hostSeries";
import type { QueryResult, RecordingInfo, RecordingMaxima, TrimMode } from "../api/types";
import { Dialog, DialogButtons } from "../components/Dialog";
import { fullOrder, useHostLayout } from "../devices/layout";
import { deviceLabel, deviceList, isHidden, logicalQuery, useHidden, useLogicalCurves, type DeviceInfo } from "../devices/model";
import { formatClock, formatDateRange, formatDateTime } from "../format";
import { cpuPeakOf, fileMaxOf, sysPeakOf } from "../history/HistoryBlock";
import { historyFields } from "../history/readout";
import { useT } from "../i18n";
import { defaultCurves, reloadHistory, reopenTrimmed, reportOperationFailure, settingsStore, useHostCurves } from "../state/app";
import { useStore } from "../state/store";

// 預覽區最多完整顯示的列數; 超過時於區內捲動, 其後再露出半列.
const MAX_ROWS = 10;
// 預覽中一列曲線條的高度, 預覽曲線的像素寬度與曲線線寬 (CSS 像素).
const BAR_HEIGHT = 14;
const ROW_GAP = 3;
const ROW_HEIGHT = BAR_HEIGHT + ROW_GAP;
const QUERY_WIDTH = 600;
const LINE_WIDTH = 1;
// 時間軸標籤的字元寬度 (11 px 等寬字型) 與相鄰標籤之間的最小間距.
const AXIS_CHAR = 6.7;
const AXIS_GAP = 8;

function baseName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

interface AxisLabel {
  key: string;
  text: string;
  frac: number;
  // anchor 為標籤相對於所在位置的對齊: 起點靠左, 終點靠右, 切點置中.
  anchor: "start" | "end" | "mid";
}

// visibleLabels 依標籤的寬度挑出放得下的標籤: 互相重疊的兩個標籤, 省略較靠近端點者 (端點本身不省略).
function visibleLabels(labels: AxisLabel[], width: number): AxisLabel[] {
  const span = (l: AxisLabel) => {
    const w = l.text.length * AXIS_CHAR;
    const x = l.frac * width;
    return l.anchor === "start" ? [0, w] : l.anchor === "end" ? [width - w, width] : [x - w / 2, x + w / 2];
  };
  const edgeDist = (l: AxisLabel) => Math.min(l.frac, 1 - l.frac);
  const list = [...labels];
  for (;;) {
    let drop: AxisLabel | null = null;
    for (let i = 0; i < list.length && !drop; i++) {
      for (let j = i + 1; j < list.length && !drop; j++) {
        const a = span(list[i]);
        const b = span(list[j]);
        if (a[1] + AXIS_GAP > b[0] && b[1] + AXIS_GAP > a[0]) {
          const cutA = list[i].anchor === "mid";
          const cutB = list[j].anchor === "mid";
          drop = cutA && cutB ? (edgeDist(list[i]) <= edgeDist(list[j]) ? list[i] : list[j]) : cutA ? list[i] : cutB ? list[j] : list[j];
        }
      }
    }
    if (!drop) {
      return list;
    }
    list.splice(list.indexOf(drop), 1);
  }
}

interface TrimDialogProps {
  info: RecordingInfo;
  // from 與 to 為要保留的範圍 (Unix 微秒), 即歷史畫面的顯示範圍.
  from: number;
  to: number;
  maxima: RecordingMaxima | null | undefined;
  onCancel: () => void;
}

// TrimDialog 為裁剪確認視窗. 預覽以每個未隱藏的裝置一列, 順序同裝置區的排列, 畫出整個記錄檔的降採樣曲線,
// 將刪除的開頭與末端以斜線底覆蓋, 兩條切點的虛線貫穿所有列, 下方為時間軸. 確認後先結束歷史畫面對該檔案
// 的所有讀取, 再裁剪; 成功時歷史畫面改為顯示結果檔, 失敗時以操作失敗視窗顯示原因, 歷史畫面維持原檔.
export function TrimDialog({ info, from, to, maxima, onCancel }: TrimDialogProps) {
  const t = useT();
  const hidden = useHidden(info.host);
  const layout = useHostLayout(info.host);
  const curves = useStore(settingsStore, (s) => s?.curves) ?? defaultCurves;
  const hostCurves = useHostCurves();
  const cpus = info.devices.cpus ?? [];
  const logical = useLogicalCurves(info.host, cpus);

  // 預覽的列: 未隱藏的裝置, 依裝置區的排列順序.
  const rows = useMemo((): DeviceInfo[] => {
    const list = deviceList(info.devices);
    const byKey = new Map(list.map((d) => [d.key, d]));
    return fullOrder(layout, list.map((d) => d.key))
      .map((k) => byKey.get(k))
      .filter((d): d is DeviceInfo => !!d && !isHidden(hidden, d));
  }, [info.devices, layout, hidden]);

  const logicalIDs = logicalQuery(
    logical.ids,
    rows.filter((d) => d.kind === "cpu").map((d) => d.id),
  );
  const logicalKey = logicalIDs.join(",");
  const [res, setRes] = useState<QueryResult | null | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    backend.queryRecording(info.path, info.start, info.end, QUERY_WIDTH, historyFields, logicalIDs, false).then(
      (r) => alive && setRes(r),
      () => alive && setRes(null),
    );
    return () => {
      alive = false;
    };
    // logicalIDs 以 logicalKey 代表其內容.
  }, [info.path, info.start, info.end, logicalKey]);

  const series = useMemo(() => {
    const m = new Map<string, ChartSeries[]>();
    if (!res) {
      return m;
    }
    for (const d of rows) {
      if (d.kind === "sys") {
        m.set(d.key, sysSeries(res, hostCurves.system, sysPeakOf(maxima), t));
      } else if (d.kind === "mem") {
        m.set(d.key, memSeries(res, hostCurves.memory, t));
      } else if (d.kind === "cpu" && d.cpu) {
        m.set(d.key, cpuCard(res, info.host, d.cpu, hostCurves.cpu, cpuPeakOf(maxima, d.id), logical.ids.get(d.id) ?? [], logical.base, t, () => {}).series);
      } else {
        m.set(d.key, gpuSeries(res, d.id, d.gpu, curves, t, fileMaxOf(maxima, d.id)));
      }
    }
    return m;
  }, [res, rows, hostCurves, curves, maxima, logical, info.host, t]);
  const data = useMemo(() => (res ? toChartData(res, t, []) : null), [res, t]);

  // 預覽區的寬度 (曲線條的寬度) 與捲軸的寬度, 供斜線底與時間軸對齊曲線條.
  const rowsRef = useRef<HTMLDivElement>(null);
  const plotRef = useRef<HTMLDivElement>(null);
  const [plotW, setPlotW] = useState(0);
  const [scrollW, setScrollW] = useState(0);
  useLayoutEffect(() => {
    const box = rowsRef.current;
    const plot = plotRef.current;
    if (!box || !plot) {
      return;
    }
    const fit = () => {
      setPlotW(Math.floor(plot.getBoundingClientRect().width));
      setScrollW(box.offsetWidth - box.clientWidth);
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(box);
    return () => ro.disconnect();
  }, [rows.length]);

  useEffect(() => {
    const box = rowsRef.current;
    if (!box || plotW <= 0 || !data) {
      return;
    }
    const canvases = box.querySelectorAll<HTMLCanvasElement>("canvas");
    rows.forEach((d, i) => {
      const c = canvases[i];
      if (c) {
        drawChart(c, plotW, BAR_HEIGHT, info.start, info.end, data, series.get(d.key) ?? [], null, null, 0, LINE_WIDTH);
      }
    });
  }, [rows, data, series, plotW, info.start, info.end]);

  const total = Math.max(1, info.end - info.start);
  const fromFrac = Math.min(1, Math.max(0, (from - info.start) / total));
  const toFrac = Math.min(1, Math.max(0, (to - info.start) / total));
  const sameDay = formatDateTime(info.start).slice(0, 10) === formatDateTime(info.end).slice(0, 10);
  const timeText = (us: number) => (sameDay ? formatClock(us) : formatDateTime(us));
  const labels = useMemo(() => {
    const l: AxisLabel[] = [{ key: "start", text: timeText(info.start), frac: 0, anchor: "start" }];
    if (fromFrac > 0) {
      l.push({ key: "from", text: timeText(from), frac: fromFrac, anchor: "mid" });
    }
    if (toFrac < 1) {
      l.push({ key: "to", text: timeText(to), frac: toFrac, anchor: "mid" });
    }
    l.push({ key: "end", text: timeText(info.end), frac: 1, anchor: "end" });
    return plotW > 0 ? visibleLabels(l, plotW) : l;
    // timeText 由 sameDay 決定.
  }, [info.start, info.end, from, to, fromFrac, toFrac, plotW, sameDay]);

  const [mode, setMode] = useState<TrimMode>("save_as");
  const [description, setDescription] = useState(() => {
    const range = formatDateRange(info.start, info.end);
    return info.description === "" ? t("trim.defaultDesc", { range }) : t("trim.defaultDescWith", { description: info.description, range });
  });
  const [busy, setBusy] = useState(false);
  const replace = mode === "replace";

  const confirm = async () => {
    if (busy) {
      return;
    }
    setBusy(true);
    try {
      await backend.releaseRecording(info.path);
      const path = await backend.trimRecording(info.path, from, to, mode, mode === "save_as" ? description : "");
      reopenTrimmed(info.host, path);
    } catch (err) {
      reportOperationFailure(baseName(info.path), serviceError(err));
      reloadHistory();
    }
  };

  const visibleRows = rows.length > MAX_ROWS ? MAX_ROWS + 0.5 : rows.length;
  return (
    <Dialog title={t("trim.title")} width={640} onCancel={busy ? undefined : onCancel} onSubmit={() => void confirm()}>
      <p className="dialog-text">{t("trim.text")}</p>
      <div className="trim-preview" role="img" aria-label={t("trim.preview")}>
        <div className="trim-body">
          <div className={rows.length > MAX_ROWS ? "trim-rows scroll" : "trim-rows"} ref={rowsRef} style={{ height: visibleRows * ROW_HEIGHT }}>
            {rows.map((d, i) => (
              <div key={d.key} className="trim-row" style={{ height: ROW_HEIGHT }}>
                <span className="trim-label">{deviceLabel(d, t)}</span>
                <div className="trim-plot" ref={i === 0 ? plotRef : undefined}>
                  <canvas />
                </div>
              </div>
            ))}
          </div>
          <div className="trim-overlay" style={{ right: scrollW }}>
            <div className="trim-cover" style={{ left: 0, width: `${fromFrac * 100}%` }} />
            <div className="trim-cover" style={{ right: 0, width: `${(1 - toFrac) * 100}%` }} />
            {fromFrac > 0 && <div className="trim-cut" style={{ left: `${fromFrac * 100}%` }} />}
            {toFrac < 1 && <div className="trim-cut" style={{ left: `${toFrac * 100}%` }} />}
          </div>
        </div>
        <div className="trim-axis" style={{ marginRight: scrollW }}>
          {labels.map((l) => (
            <span key={l.key} className={`trim-tick ${l.anchor}`} style={l.anchor === "end" ? undefined : { left: `${l.frac * 100}%` }}>
              {l.text}
            </span>
          ))}
        </div>
      </div>
      <div className="trim-modes" role="radiogroup">
        <label className="check-row">
          <input type="radio" name="trim-mode" className="radio" checked={!replace} onChange={() => setMode("save_as")} />
          {t("trim.saveAs")}
        </label>
        <label className={info.active ? "check-row disabled" : "check-row"}>
          <input type="radio" name="trim-mode" className="radio" checked={replace} disabled={info.active} onChange={() => setMode("replace")} />
          {t("trim.replace")}
          {info.active && <span className="field-hint">{t("trim.replaceActive")}</span>}
        </label>
      </div>
      {replace ? (
        <p className="dialog-text">{t("trim.warning")}</p>
      ) : (
        <label className="field">
          <span className="field-label">{t("trim.description")}</span>
          <input type="text" className="input" value={description} spellCheck={false} onChange={(e) => setDescription(e.target.value)} />
        </label>
      )}
      <DialogButtons>
        <button type="button" className="btn" disabled={busy} onClick={onCancel}>
          {t("action.cancel")}
        </button>
        <button type="submit" className={replace ? "btn btn-danger" : "btn btn-primary"} disabled={busy}>
          {t("trim.confirm")}
        </button>
      </DialogButtons>
    </Dialog>
  );
}
