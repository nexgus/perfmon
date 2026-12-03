import type { ReactNode } from "react";
import { ChartIcon, MinusIcon, PlusIcon } from "../components/Icons";
import { formatSpan } from "../format";
import { useT } from "../i18n";
import { isMac } from "../platform";
import { setChartsHidden, settingsStore } from "../state/app";
import { useStore } from "../state/store";

// ChartsToggle 為裝置控制組內的曲線圖開關. 顯示曲線圖時呈按下的外觀; 按下即切換裝置區是否
// 為精簡狀態. 監看畫面與歷史畫面共用同一個設定.
export function ChartsToggle() {
  const t = useT();
  const hidden = useStore(settingsStore, (s) => s?.charts_hidden ?? false);
  const tip = t(hidden ? "charts.show" : "charts.hide");
  return (
    <button
      type="button"
      className="zoom-btn"
      aria-pressed={!hidden}
      aria-label={tip}
      title={tip}
      onClick={() => void setChartsHidden(!hidden)}
    >
      <ChartIcon />
    </button>
  );
}

// spanLevels 為縮放按鍵的固定級距 (微秒), 由短至長.
const spanLevels = [1, 5, 10, 30, 60, 180, 360, 720, 1440].map((m) => m * 60e6);

// stepSpan 回傳由 span 往較長 (dir 為 1) 或較短 (dir 為 -1) 方向的相鄰級距, 限制於 min 與 max
// 之間. span 不在級距上時 (以滾輪或捏合調整後), 取該方向最近的級距; 該方向已無級距時取邊界.
// 不足 1 秒的差距視為相等.
export function stepSpan(span: number, dir: 1 | -1, min: number, max: number): number {
  const eps = 1e6;
  const next = dir === 1 ? spanLevels.find((l) => l > span + eps) : [...spanLevels].reverse().find((l) => l < span - eps);
  return Math.min(max, Math.max(min, next ?? (dir === 1 ? max : min)));
}

// ZoomControls 為監看畫面與歷史畫面的縮放控制項, 由左至右為標籤, 縮小按鍵, 範圍長度與放大按鍵,
// 後三者位於同一個外框內; children 接於放大按鍵之後, 同在外框內 (歷史畫面的 "顯示全部" 按鍵).
// span, min 與 max 為顯示範圍的長度與其上下限 (微秒). 範圍長度只供顯示, 欄寬固定, 文字長短
// 變化時兩側按鍵不移動. 縮小按鍵把長度移至較長的相鄰級距, 放大按鍵移至較短的相鄰級距, 以
// onSpan 回報新的長度; 已達上下限的按鍵停用. inTip 取代放大按鍵的滑鼠提示文字.
export function ZoomControls({
  span,
  min,
  max,
  onSpan,
  inTip,
  children,
}: {
  span: number;
  min: number;
  max: number;
  onSpan: (span: number) => void;
  inTip?: string;
  children?: ReactNode;
}) {
  const t = useT();
  return (
    <div role="group" aria-label={t("zoom.group")} className="zoom-group">
      <span className="zoom-label">{t("zoom.span")}</span>
      <div className="zoom">
        <button
          type="button"
          className="zoom-btn"
          aria-label={t("zoom.out")}
          title={t(isMac ? "zoom.outTipMac" : "zoom.outTipWin")}
          disabled={span >= max}
          onClick={() => onSpan(stepSpan(span, 1, min, max))}
        >
          <MinusIcon />
        </button>
        <span className="zoom-span">{formatSpan(span, t)}</span>
        <button
          type="button"
          className="zoom-btn"
          aria-label={t("zoom.in")}
          title={inTip ?? t(isMac ? "zoom.inTipMac" : "zoom.inTipWin")}
          disabled={span <= min}
          onClick={() => onSpan(stepSpan(span, -1, min, max))}
        >
          <PlusIcon />
        </button>
        {children}
      </div>
    </div>
  );
}
