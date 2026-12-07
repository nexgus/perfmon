import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { backend } from "../api/backend";
import { serviceError } from "../api/errors";
import type { RecordingInfo } from "../api/types";
import type { ChartEdge } from "../chart/Chart";
import type { ChartRange } from "../chart/RangeBar";
import { ArrowLeftIcon } from "../components/Icons";
import { TrimDialog } from "../dialogs/TrimDialog";
import { imageFileName, renderDeviceArea, toPNG } from "../export/exportImage";
import { formatClock, formatDateRange, formatDateTime, formatLength } from "../format";
import { useT } from "../i18n";
import {
  choicesStore,
  defaultCurves,
  historyStore,
  reportOperationFailure,
  selectHistoryMax,
  setHistoryLeft,
  setHistoryPinned,
  setHistorySpan,
  settingsStore,
  showPage,
  uiStore,
  useExportImage,
  useSizeUnits,
  type DeviceKey,
  type MaxSelection,
} from "../state/app";
import { useMaximized, zoomShown, type Zoom } from "../state/maximize";
import { useStore } from "../state/store";
import { DeviceControls } from "../devices/DeviceControls";
import { deviceList, isHidden, useHidden } from "../devices/model";
import { revealCard } from "../devices/reveal";
import { HistoryBlock, type HistoryDataStatus } from "./HistoryBlock";
import { HistoryTitle } from "./HistoryTitle";
import { findMax, maxSelInfo } from "./MaximaCard";
import { PinTag, type PinMax } from "./PinTag";
import { ExportCardButton, RecordOps, type ButtonState } from "./RecordOps";
import { useMaxima } from "./useMaxima";

// 捲動範圍長度的下限 (微秒), 避免所開啟的記錄檔只有一筆記錄時長度為零.
const minSpan = 1e6;
const defaultMinMS = 60_000;
// 慣性捲動速度的指數衰減時間常數 (秒), 與速度低於此值 (像素/秒) 即停止.
const flingTau = 0.2;
const flingStopSpeed = 20;

type Loaded = { info: RecordingInfo } | { error: string };

// useInfo 讀取開啟中記錄檔的說明. 連線中的記錄檔只讀取開啟當下已存檔的內容, 之後不再
// 更新.
function useInfo(path: string | null): Loaded | null {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  useEffect(() => {
    if (path === null) {
      return;
    }
    let alive = true;
    setLoaded(null);
    backend.recordingInfo(path).then(
      (info) => alive && setLoaded({ info }),
      (err) => alive && setLoaded({ error: serviceError(err).message }),
    );
    return () => {
      alive = false;
    };
  }, [path]);
  return loaded;
}

function baseName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

// HistoryView 為歷史畫面. 頂端為一列工具列, 由左至右為返回按鍵, 標題, 固定時刻的標籤 (有固定時刻
// 時), 記錄檔操作組 (裁剪與匯出圖片, 見 RecordOps) 與裝置控制組, 固定時刻的標籤緊鄰記錄檔操作組的
// 左側; 有選取最大值時, 標籤左側加上選取的描述,
// 切換出現處的按鍵與序號 (見 PinTag). 其下為開啟中記錄檔的最大值卡片, 裝置區與程序卡片. 該主機
// 放大的卡片在畫面上時, 不顯示工具列, 內容區只有該卡片; 卡片的標題列最左端為與工具列相同的標題,
// 固定時刻的標籤移至其標題列的放大按鍵左側, 裝置小卡另有匯出圖片按鍵 (位於曲線按鍵左側); 裁剪按鍵不顯示. 最大值卡片沒有放大按鍵. 點選最大值卡片的數值或切換
// 出現處後, 上部捲動至目標裝置小卡完整可見 (見 revealCard).
// 顯示範圍的長度與位置由每張曲線圖上方的顯示範圍指示器 (見 RangeBar), 曲線圖上的橫向滾動, 平移,
// 縮放與選取時段調整. 捲動範圍為該記錄檔的開始時刻到結束時刻.
export function HistoryView() {
  const t = useT();
  const path = useStore(historyStore, (h) => h.path);
  const storedLeft = useStore(historyStore, (h) => h.left);
  const spanMS = useStore(historyStore, (h) => h.spanMS);
  const allState = useStore(historyStore, (h) => h.all);
  const minMS = useStore(choicesStore, (c) => c?.min_span_ms) ?? defaultMinMS;
  const curves = useStore(settingsStore, (s) => s?.curves) ?? defaultCurves;
  const compact = useStore(settingsStore, (s) => s?.charts_hidden ?? false);
  const collapsedProcs = useStore(settingsStore, (s) => s?.collapsed_procs);
  const collapsedMaxima = useStore(settingsStore, (s) => s?.collapsed_maxima);
  const pinned = useStore(historyStore, (h) => h.pinned);
  const maxSel = useStore(historyStore, (h) => h.maxSel);
  const loaded = useInfo(path);
  const exportOptions = useExportImage();
  // 顯示範圍內曲線資料的狀況, 決定裁剪與匯出圖片按鍵可否按下.
  const [status, setStatus] = useState<HistoryDataStatus>({ ready: false, samples: 0 });
  const [trimOpen, setTrimOpen] = useState(false);

  // 有固定時刻且畫面上沒有對話框與設定頁面時, Esc 清除固定時刻. 以擷取階段監聽, 使對話框自己的
  // Esc 處理先關閉對話框之前即可判斷. 曲線圖選取時段時的 Esc 只取消選取: 選取中, 或
  // 曲線圖已先處理並 preventDefault 時不清除.
  const selectingRef = useRef(false);
  useEffect(() => {
    if (pinned === null) {
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && !uiStore.get().settingsOpen && !selectingRef.current && !document.querySelector('[role="dialog"]')) {
        setHistoryPinned(null);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [pinned !== null]);

  const flingId = useRef<number | null>(null);
  const [flinging, setFlinging] = useState(false);
  // 停止慣性捲動, 回傳先前是否正在滑動.
  const stopFling = useCallback((): boolean => {
    if (flingId.current === null) {
      return false;
    }
    cancelAnimationFrame(flingId.current);
    flingId.current = null;
    setFlinging(false);
    return true;
  }, []);
  useEffect(() => {
    window.addEventListener("blur", stopFling);
    return () => {
      window.removeEventListener("blur", stopFling);
      stopFling();
    };
  }, [stopFling]);

  const info = loaded && "info" in loaded ? loaded.info : null;
  const maxed = useMaximized(info?.host ?? "");
  const hidden = useHidden(info?.host ?? "");
  const maxima = useMaxima(info?.path ?? null);
  const units = useSizeUnits();
  const min = info?.start ?? 0;
  const max = info?.end ?? 0;
  // 顯示範圍的長度最短 1 分鐘, 最長為捲動範圍的長度; 捲動範圍短於 1 分鐘時即為捲動範圍
  // 的長度. 開啟記錄檔時處於顯示全部狀態, 即顯示範圍涵蓋整個捲動範圍; 處於顯示全部狀態, 或所記的
  // 長度不短於捲動範圍時, 顯示範圍涵蓋整個捲動範圍.
  const total = Math.max(minSpan, max - min);
  const minLen = Math.min(minMS * 1000, total);
  const stored = Math.max(minLen, spanMS * 1000);
  const all = allState || stored >= total;
  const span = all ? total : stored;
  const maxLeft = Math.max(min, max - span);
  const left = all ? min : Math.min(maxLeft, Math.max(min, storedLeft ?? maxLeft));
  const to = left + span;

  const scrollable = info !== null && maxLeft > min && !all;

  // 捲動與縮放所需的最新值. 滾輪與拖曳可能在重新繪製之間連續觸發, 位置與長度以此為準.
  const view = useRef({ left, span, min, max, total, minLen, maxLeft, scrollable, all });
  view.current = { left, span, min, max, total, minLen, maxLeft, scrollable, all };
  const moveBy = useCallback((delta: number): boolean => {
    const v = view.current;
    const next = Math.min(v.maxLeft, Math.max(v.min, v.left + delta));
    if (next === v.left) {
      return false;
    }
    v.left = next;
    setHistoryLeft(next);
    return true;
  }, []);

  const onPan = useCallback(
    (frac: number) => {
      stopFling();
      void moveBy(frac * view.current.span);
    },
    [moveBy, stopFling],
  );
  const onDrag = useCallback(
    (next: number) => {
      stopFling();
      void moveBy(next - view.current.left);
    },
    [moveBy, stopFling],
  );
  const onFling = useCallback(
    (vx: number, width: number) => {
      stopFling();
      const w = Math.max(1, width);
      // v 為顯示範圍長度的倍數/秒, 曲線跟著手移動, 故與手的方向相反.
      let v = -vx / w;
      const minV = flingStopSpeed / w;
      let last = performance.now();
      const step = (now: number) => {
        const dt = Math.min(0.25, (now - last) / 1000);
        last = now;
        const decay = Math.exp(-dt / flingTau);
        const moved = moveBy(v * view.current.span * flingTau * (1 - decay));
        v *= decay;
        if (!moved || Math.abs(v) < minV) {
          flingId.current = null;
          setFlinging(false);
          return;
        }
        flingId.current = requestAnimationFrame(step);
      };
      flingId.current = requestAnimationFrame(step);
      setFlinging(true);
    },
    [moveBy, stopFling],
  );
  // fitRange 把選取的時段換算為放開後的顯示範圍: 長度取整至毫秒, 短於下限時以時段中心
  // 擴展至下限, 超出捲動範圍時平移至捲動範圍內; 長度達捲動範圍的長度即為整個捲動範圍.
  const fitRange = useCallback((a: number, b: number): [number, number] => {
    const v = view.current;
    const lo = Math.max(v.min, Math.min(a, b));
    const hi = Math.min(v.max, Math.max(a, b));
    const len = Math.min(v.total, Math.max(v.minLen, Math.round((hi - lo) / 1000) * 1000));
    if (len >= v.total) {
      return [v.min, v.min + v.total];
    }
    const left = Math.max(v.min, Math.min(v.max - len, (lo + hi) / 2 - len / 2));
    return [left, left + len];
  }, []);
  // onRange 以選取的時段 (fitRange 的結果) 為新的顯示範圍, 進出顯示全部狀態的規則與 zoomBy 相同.
  const onRange = useCallback(
    (from: number, to: number) => {
      stopFling();
      const v = view.current;
      const next = to - from;
      const toAll = next >= v.total;
      const nextLeft = toAll ? v.min : from;
      v.span = next;
      v.left = nextLeft;
      v.maxLeft = Math.max(v.min, v.max - next);
      setHistoryLeft(nextLeft);
      setHistorySpan(next / 1000, toAll);
    },
    [stopFling],
  );
  const onSelecting = useCallback((on: boolean) => {
    selectingRef.current = on;
  }, []);
  const rangeLabel = useCallback(
    (from: number, to: number) =>
      t("history.selectRange", { from: formatClock(from), to: formatClock(to), length: formatLength(to - from, t) }),
    [t],
  );
  const edge = useMemo(
    (): ChartEdge => ({
      scrollable,
      flinging,
      onPan,
      onStop: stopFling,
      onDrag,
      onFling,
      fitRange,
      onSelecting,
      onRange,
      rangeLabel,
    }),
    [scrollable, flinging, onPan, stopFling, onDrag, onFling, fitRange, onSelecting, onRange, rangeLabel],
  );

  // zoomBy 以 factor 倍變更顯示範圍的長度, 限制於上下限之間, 並使位於 at (佔顯示範圍寬度的
  // 比例) 的時刻維持不動; 結果超出捲動範圍時平移至捲動範圍內. 長度達捲動範圍的長度即進入
  // 顯示全部狀態, 縮短即離開.
  const zoomBy = useCallback(
    (factor: number, at: number) => {
      stopFling();
      const v = view.current;
      let next = Math.min(v.total, Math.max(v.minLen, v.span * factor));
      if (next < v.total) {
        next = Math.min(v.total, Math.max(v.minLen, Math.round(next / 1000) * 1000));
      }
      const toAll = next >= v.total;
      const anchor = v.left + at * v.span;
      const nextLeft = toAll ? v.min : Math.min(v.max - next, Math.max(v.min, anchor - at * next));
      v.span = next;
      v.left = nextLeft;
      v.maxLeft = Math.max(v.min, v.max - next);
      setHistoryLeft(nextLeft);
      setHistorySpan(next / 1000, toAll);
    },
    [stopFling],
  );
  // range 為曲線圖上方的顯示範圍指示器. 軌道代表整個捲動範圍, 縮小與放大按鍵使長度加倍或減半,
  // 以顯示範圍的中點為不動點; 已為整個捲動範圍時不能縮小, 已為下限時不能放大.
  const onRangeZoom = useCallback((factor: number) => zoomBy(factor, 0.5), [zoomBy]);
  const range = useMemo(
    (): ChartRange => ({
      start: min,
      total,
      canOut: span < total,
      canIn: span > minLen,
      onLeft: onDrag,
      onZoom: onRangeZoom,
    }),
    [min, total, span, minLen, onDrag, onRangeZoom],
  );

  const sameDay = info !== null && formatDateTime(min).slice(0, 10) === formatDateTime(max).slice(0, 10);
  const edgeText = useCallback((us: number) => (sameDay ? formatClock(us) : formatDateTime(us)), [sameDay]);

  // pickMax 為最大值卡片的點選: 選取該格並固定至所選出現處的時刻 t. 顯示範圍的長度不變,
  // 平移至 t 位於正中央, 超出捲動範圍時停在邊界; 處於顯示全部狀態時不平移. 平移前停止
  // 慣性捲動.
  const pendingReveal = useRef<DeviceKey | null>(null);
  const zoomed = useRef(false);
  const [revealTick, setRevealTick] = useState(0);
  const pickMax = useCallback(
    (sel: MaxSelection, t: number) => {
      stopFling();
      const v = view.current;
      if (!v.all) {
        const next = Math.min(v.maxLeft, Math.max(v.min, t - v.span / 2));
        if (next !== v.left) {
          v.left = next;
          setHistoryLeft(next);
        }
      }
      selectHistoryMax(sel, t);
      pendingReveal.current = sel.device;
      setRevealTick((n) => n + 1);
    },
    [stopFling],
  );
  // 點選或切換之後, 待版面更新 (目標小卡的圖例多一項, 高度可能改變) 再量測並捲動; 只由點選
  // 與切換觸發, 選取狀態的其他變化, 重新渲染與關閉設定頁面等皆不捲動. 卡片放大時畫面上只有放
  // 大的卡片, 不捲動.
  useLayoutEffect(() => {
    const key = pendingReveal.current;
    pendingReveal.current = null;
    if (key === null) {
      return;
    }
    const id = requestAnimationFrame(() => {
      if (!zoomed.current) {
        revealCard([key]);
      }
    });
    return () => cancelAnimationFrame(id);
  }, [revealTick]);

  // 標題為記錄檔的主機名稱, user@addr 與起訖時刻; 讀取完成之前為 "History", 讀取失敗時為檔名.
  let title = <HistoryTitle text={t("history.title")} host={t("history.title")} />;
  if (info) {
    const host = info.devices?.hostname || info.host;
    const range = formatDateRange(info.start, info.end);
    title = <HistoryTitle text={`${host} ${info.host} ${range}`} host={host} addr={info.host} range={range} />;
  } else if (loaded && path !== null) {
    title = <HistoryTitle text={baseName(path)} host={baseName(path)} />;
  }

  // 固定時刻的標籤, 有選取最大值時並含選取的描述與切換出現處的按鍵. 一般排列時位於工具列, 卡片
  // 放大時位於卡片的標題列.
  const shown = useMemo(() => (info ? deviceList(info.devices).filter((d) => !isHidden(hidden, d)) : []), [info, hidden]);
  const selMax = useMemo((): PinMax | null => {
    if (!maxSel) {
      return null;
    }
    const m = maxSelInfo(maxSel, maxima, shown, units, t);
    if (!m) {
      return null;
    }
    const runs = findMax(maxima, maxSel.device, maxSel.column)?.runs ?? [];
    return {
      desc: m.desc,
      full: m.full,
      index: maxSel.index,
      count: m.count,
      onGo: (k) => runs[k] && pickMax({ ...maxSel, index: k }, runs[k][0]),
    };
  }, [maxSel, maxima, shown, units, t, pickMax]);
  const pinTag = pinned !== null && <PinTag time={edgeText(pinned)} max={selMax} onClear={() => setHistoryPinned(null)} />;

  // 裁剪與匯出圖片按鍵的狀態; 停用時提示文字為原因. 記錄檔尚未讀取完成時優先說明讀取中.
  const loading = info === null || !status.ready;
  const trimState: ButtonState = loading
    ? { disabled: true, tip: t("history.stillLoading") }
    : all
      ? { disabled: true, tip: t("history.trimZoomFirst") }
      : status.samples === 0
        ? { disabled: true, tip: t("history.trimNoData") }
        : { disabled: false, tip: t("history.trim") };
  const exportState: ButtonState = loading
    ? { disabled: true, tip: t("history.stillLoading") }
    : compact
      ? { disabled: true, tip: t("history.exportChartsFirst") }
      : { disabled: false, tip: t("history.export") };

  // 匯出圖片: 把裝置區目前的樣子存成 PNG, 以系統的存檔視窗選擇位置; 使用者取消時不做任何事.
  const exporting = useRef(false);
  const doExport = useCallback(async () => {
    const area = document.querySelector<HTMLElement>(".device-area");
    if (!info || !area || exporting.current) {
      return;
    }
    exporting.current = true;
    try {
      const host = info.devices?.hostname || info.host;
      const canvas = await renderDeviceArea(area, {
        title: {
          host: exportOptions.host ? host : "",
          address: exportOptions.address ? info.host : "",
          range: exportOptions.time_range ? formatDateRange(left, to) : "",
          description: exportOptions.description ? info.description : "",
        },
        readouts: exportOptions.readouts,
      });
      await backend.saveImage(toPNG(canvas), imageFileName(host, left));
    } catch (err) {
      reportOperationFailure("", serviceError(err));
    } finally {
      exporting.current = false;
    }
  }, [info, exportOptions, left, to]);

  let zoom: Zoom | null = null;
  if (info && maxed && zoomShown(maxed, info.devices, hidden, compact)) {
    const controls =
      maxed.card === "device" ? (
        <>
          {pinTag}
          <ExportCardButton state={exportState} onExport={() => void doExport()} />
        </>
      ) : (
        pinTag || null
      );
    zoom = { ...maxed, source: title, controls };
  }
  zoomed.current = zoom !== null;

  return (
    <main className="main">
      {!zoom && (
        <>
          <div className="toolbar history-toolbar">
            <button type="button" className="btn btn-ghost" onClick={() => showPage("recordings")}>
              <ArrowLeftIcon />
              {t("history.back")}
            </button>
            <span className="history-head">{title}</span>
            {pinTag}
            <RecordOps trim={trimState} onTrim={() => setTrimOpen(true)} exporting={exportState} onExport={() => void doExport()} />
            <DeviceControls hostID={info?.host ?? ""} devices={info?.devices ?? null} />
          </div>
        </>
      )}
      <div className="content split">
        {loaded === null && <div className="empty-note">{t("history.loading")}</div>}
        {loaded && "error" in loaded && (
          <div className="card card-note">
            {t("history.readFailed")} {loaded.error}
          </div>
        )}
        {info && (
          <HistoryBlock
            info={info}
            maxima={maxima}
            from={left}
            to={to}
            curves={curves}
            compact={compact}
            procsCollapsed={collapsedProcs?.includes(info.host) ?? false}
            maximaCollapsed={collapsedMaxima?.includes(info.host) ?? false}
            pinned={pinned}
            onPin={setHistoryPinned}
            maxSel={maxSel}
            onMaxPick={pickMax}
            timeText={edgeText}
            edge={edge}
            range={range}
            onZoom={zoomBy}
            cursorDate={!sameDay}
            zoom={zoom}
            onStatus={setStatus}
          />
        )}
      </div>
      {trimOpen && info && <TrimDialog info={info} from={left} to={to} maxima={maxima} onCancel={() => setTrimOpen(false)} />}
    </main>
  );
}
