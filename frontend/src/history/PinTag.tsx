import { useRef } from "react";
import { PinIcon } from "../components/Icons";
import { useFitHide } from "../components/useFitHide";
import { useT } from "../i18n";

// PinMax 為固定時刻標籤上顯示的選取的最大值: desc 為描述文字, full 為其滑鼠停留提示, index 為
// 第幾處 (自 0 起), count 為處數, onGo 回報切換至第 index 處.
export interface PinMax {
  desc: string;
  full: string;
  index: number;
  count: number;
  onGo: (index: number) => void;
}

export interface PinTagProps {
  // time 為固定時刻的文字. max 為選取的最大值, 沒有選取時為 null. onClear 為清除固定時刻.
  time: string;
  max: PinMax | null;
  onClear: () => void;
}

// PinTag 為固定時刻的標籤, 歷史畫面的工具列與卡片放大時卡片的標題列皆使用. 沒有選取最大值時為圖釘
// 圖示, 時刻與清除按鍵; 有選取時, 左側接上描述文字, 切換出現處的按鍵與序號 (只出現一處時沒有按
// 鍵與序號) 及一條分隔線. 寬度不足時只截斷描述文字, 不足以顯示約 4 個字元時整段不顯示; 其餘部分
// 一律完整顯示.
export function PinTag({ time, max, onClear }: PinTagProps) {
  const t = useT();
  const ref = useRef<HTMLSpanElement>(null);
  useFitHide(ref, max?.desc ?? "");
  const pinText = t("history.pinned", { time });
  const digits = max ? String(max.count).length : 1;
  return (
    <span ref={ref} className={max ? "pin-tag has-max" : "pin-tag"} title={pinText} aria-label={pinText}>
      {max && (
        <span className="pin-desc" data-fit="" title={max.full}>
          {max.desc}
        </span>
      )}
      <span className="pin-fixed">
        {max && max.count > 1 && (
          <>
            <button
              type="button"
              className="pin-nav"
              title={t("history.maxPrev")}
              aria-label={t("history.maxPrev")}
              disabled={max.index <= 0}
              onClick={() => max.onGo(max.index - 1)}
            >
              ‹
            </button>
            <span className="pin-index" style={{ width: `${digits * 2 + 1}ch` }}>
              {max.index + 1}/{max.count}
            </span>
            <button
              type="button"
              className="pin-nav"
              title={t("history.maxNext")}
              aria-label={t("history.maxNext")}
              disabled={max.index >= max.count - 1}
              onClick={() => max.onGo(max.index + 1)}
            >
              ›
            </button>
          </>
        )}
        {max && <span className="pin-sep" aria-hidden="true" />}
        <span className="pin-time">
          <PinIcon />
          {time}
        </span>
        <button type="button" className="pin-tag-clear" aria-label={t("history.clearPin")} title={t("history.clearPin")} onClick={onClear}>
          ✕
        </button>
      </span>
    </span>
  );
}
