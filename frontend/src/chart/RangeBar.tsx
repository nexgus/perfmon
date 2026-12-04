import { useRef, useState } from "react";
import { ZoomInIcon, ZoomOutIcon } from "../components/Icons";
import { useT } from "../i18n";
import { isMac } from "../platform";

// ChartRange 為歷史畫面曲線圖的顯示範圍指示器介面. start 與 total 為整個記錄檔 (捲動範圍) 的開始
// 時刻與長度 (Unix 微秒與微秒). canOut 與 canIn 表示顯示範圍還能加長或縮短. onLeft 將顯示範圍
// 左緣設為指定時刻, 超出範圍時限制於捲動範圍內. onZoom 以 factor 倍變更顯示範圍的長度, 以顯示
// 範圍的中點為不動點.
export interface ChartRange {
  start: number;
  total: number;
  canOut: boolean;
  canIn: boolean;
  onLeft: (left: number) => void;
  onZoom: (factor: number) => void;
}

// ThumbDrag 為拖曳實心段的起點, per 為每移動一像素對應的時間 (微秒).
interface ThumbDrag {
  pointerId: number;
  x0: number;
  left0: number;
  per: number;
}

// RangeBar 為顯示範圍指示器, 位於曲線圖繪圖區的上方, 佔曲線圖網格的第一列, 由左至右為縮小按鍵
// (縱軸刻度欄的上方), 軌道 (與繪圖區同寬) 與放大按鍵 (右側欄的上方). 軌道代表整個記錄檔, 以強調色
// 實心段表示目前的顯示範圍 [from, to]; 實心段的寬度依顯示範圍佔整個記錄檔的比例, 不小於最小寬度,
// 左緣於軌道上可移動的距離 (軌道寬度減去實心段寬度) 依顯示範圍左緣在捲動範圍內的位置而定, 因此
// 顯示範圍位於記錄檔的開頭或結尾時實心段貼齊軌道的兩端. 拖曳實心段即依同一比例捲動顯示範圍;
// 點選軌道上實心段以外的位置, 以該點為實心段的中心換算顯示範圍. 縮小與放大按鍵使顯示範圍的長度
// 加倍或減半. 按鍵與軌道的尺寸隨 --readout-scale 等比放大, 見 .chart.ranged.
export function RangeBar({ from, to, range }: { from: number; to: number; range: ChartRange }) {
  const t = useT();
  const trackRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLDivElement>(null);
  const drag = useRef<ThumbDrag | null>(null);
  const [dragging, setDragging] = useState(false);

  const span = Math.max(1, to - from);
  const total = Math.max(span, range.total);
  const room = total - span;
  const pos = room > 0 ? Math.min(1, Math.max(0, (from - range.start) / room)) : 0;
  const width = `max(var(--range-thumb-min), ${((span / total) * 100).toFixed(4)}%)`;

  // geometry 回傳軌道的位置與實心段可移動的像素距離.
  const geometry = () => {
    const track = trackRef.current?.getBoundingClientRect();
    const thumb = thumbRef.current?.getBoundingClientRect();
    if (!track || !thumb) {
      return null;
    }
    return { track, thumbW: thumb.width, free: track.width - thumb.width };
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) {
      return;
    }
    const g = geometry();
    if (!g) {
      return;
    }
    e.preventDefault();
    if (thumbRef.current?.contains(e.target as Node)) {
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { pointerId: e.pointerId, x0: e.clientX, left0: from, per: g.free > 0 ? room / g.free : 0 };
      setDragging(true);
      return;
    }
    if (g.free <= 0) {
      return;
    }
    const x = e.clientX - g.track.left - g.thumbW / 2;
    range.onLeft(range.start + Math.min(1, Math.max(0, x / g.free)) * room);
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.pointerId !== e.pointerId) {
      return;
    }
    range.onLeft(d.left0 + (e.clientX - d.x0) * d.per);
  };
  const endDrag = () => {
    if (drag.current) {
      drag.current = null;
      setDragging(false);
    }
  };

  return (
    <>
      <button
        type="button"
        className="zoom-btn range-btn range-out"
        aria-label={t("zoom.out")}
        title={t(isMac ? "zoom.outTipMac" : "zoom.outTipWin")}
        disabled={!range.canOut}
        onClick={() => range.onZoom(2)}
      >
        <ZoomOutIcon size={18} />
      </button>
      <div
        ref={trackRef}
        className={dragging ? "range-track dragging" : "range-track"}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onLostPointerCapture={endDrag}
      >
        <div
          ref={thumbRef}
          className="range-thumb"
          style={{ width, left: `calc((100% - ${width}) * ${pos.toFixed(6)})` }}
          title={t("history.dragToScroll")}
        />
      </div>
      <button
        type="button"
        className="zoom-btn range-btn range-in"
        aria-label={t("zoom.in")}
        title={t(isMac ? "history.zoomInTipMac" : "history.zoomInTipWin")}
        disabled={!range.canIn}
        onClick={() => range.onZoom(0.5)}
      >
        <ZoomInIcon size={18} />
      </button>
    </>
  );
}
