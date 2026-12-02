import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

// tipGap 為提示框與游標之間的距離, tipMargin 為提示框與視窗邊緣的最小距離 (像素).
const tipGap = 14;
const tipMargin = 4;

// FloatTip 為程式自行繪製的滑鼠提示框, 外觀沿用曲線圖無資料時段的說明框. 繪於 body 之下的
// 獨立圖層, 不被捲動區域裁切. (x, y) 為游標於視窗內的位置; 提示框預設位於游標右下方, 下方
// 放不下時改顯示於游標上方, 右側放不下時向左移入視窗.
export function FloatTip({ x, y, children }: { x: number; y: number; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  // sizeRef 為最後一次交給 setSize 的值. 量得的大小與它比較, 而不在更新函數內與佇列中的
  // 狀態比較: 佇列中可能留有尚未處理的更新, 更新函數收到的舊狀態因而可能不是畫面上的值,
  // 比較結果永遠不同, 每次繪製後都產生新的狀態而無限重繪.
  const sizeRef = useRef(size);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) {
      return;
    }
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const old = sizeRef.current;
    if (old.w !== w || old.h !== h) {
      sizeRef.current = { w, h };
      setSize(sizeRef.current);
    }
  });
  const below = y + tipGap + size.h <= window.innerHeight - tipMargin;
  const top = below ? y + tipGap : Math.max(tipMargin, y - tipGap - size.h);
  const left = Math.max(tipMargin, Math.min(x + tipGap / 2, window.innerWidth - size.w - tipMargin));
  return createPortal(
    <div ref={ref} className="chart-tip float-tip" style={{ left, top }}>
      {children}
    </div>,
    document.body,
  );
}
