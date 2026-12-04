import { useLayoutEffect, useRef, type RefObject } from "react";

// 寬度不足時整段不顯示的最少字元數. 文字被截斷到只剩不足此數個字元時, 整段改為不顯示, 避免
// 只留下 "G…" 這類殘字.
const minChars = 4;

let canvas: CanvasRenderingContext2D | null | undefined;

// textWidth 回傳 text 以 el 目前的字型排成一行的寬度 (像素).
function textWidth(el: HTMLElement, text: string): number {
  if (canvas === undefined) {
    canvas = document.createElement("canvas").getContext("2d");
  }
  if (!canvas) {
    return 0;
  }
  const s = getComputedStyle(el);
  canvas.font = `${s.fontStyle} ${s.fontWeight} ${s.fontSize} ${s.fontFamily}`;
  return canvas.measureText(text).width;
}

// fitHide 重新判斷 root 之下所有帶 data-fit 屬性的元素是否顯示. 先讓全部元素顯示並量得各自
// 被版面壓縮後的寬度, 再反覆隱藏其中最窄且窄於 "前 minChars 個字元加省略號的寬度" 的一個 (文字
// 本身較短時, 須完整顯示才算足夠), 隱藏後其餘元素取得較多寬度, 再重新判斷, 直到
// 沒有元素過窄. 隱藏的元素帶 data-fit-off 屬性, 版面上不佔空間. 以全部顯示為起點判斷, 結果只
// 取決於目前的可用寬度, 與先前的狀態無關; 整個過程於同一次版面計算之前完成, 畫面上不會閃爍.
function fitHide(root: HTMLElement): void {
  const items = Array.from(root.querySelectorAll<HTMLElement>("[data-fit]"));
  for (const el of items) {
    el.removeAttribute("data-fit-off");
  }
  const need = new Map<HTMLElement, number>();
  for (const el of items) {
    const text = el.textContent ?? "";
    need.set(el, Math.min(el.scrollWidth, textWidth(el, `${Array.from(text).slice(0, minChars).join("")}…`)));
  }
  for (let left = items.length; left > 0; left--) {
    let worst: HTMLElement | null = null;
    for (const el of items) {
      if (el.hasAttribute("data-fit-off") || el.clientWidth >= (need.get(el) ?? 0) - 0.5) {
        continue;
      }
      if (worst === null || el.clientWidth < worst.clientWidth) {
        worst = el;
      }
    }
    if (worst === null) {
      return;
    }
    worst.setAttribute("data-fit-off", "");
  }
}

// useFitHide 使 rootRef 之下帶 data-fit 屬性的元素 (須能被版面壓縮並以省略號截斷) 在可用寬度
// 不足以顯示約 minChars 個字元時整段不顯示. key 為這些元素內容的識別, 內容變動時須變更.
// 版面寬度的變動由 root 與其上一層元素的尺寸觀察取得.
export function useFitHide(rootRef: RefObject<HTMLElement | null>, key: string): void {
  const busy = useRef(false);
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) {
      return;
    }
    const run = () => {
      if (busy.current) {
        return;
      }
      busy.current = true;
      try {
        fitHide(root);
      } finally {
        busy.current = false;
      }
    };
    run();
    const ro = new ResizeObserver(run);
    ro.observe(root);
    if (root.parentElement) {
      ro.observe(root.parentElement);
    }
    return () => ro.disconnect();
  }, [rootRef, key]);
}
