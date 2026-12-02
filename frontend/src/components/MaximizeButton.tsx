import { useT } from "../i18n";
import { setMaximized, type Maximized } from "../state/maximize";
import { MaximizeIcon, RestoreIcon } from "./Icons";

// MaximizeButton 為卡片標題列的放大按鍵, 只有圖示, 平時沒有框線與底色. on 為假時圖示為四角朝外
// 的箭頭, 按下即放大 target; on 為真 (該卡片已放大) 時於同一位置改為還原按鍵, 圖示為四角朝內
// 的箭頭並呈按下的外觀, 按下即還原. label 為裝置小卡的裝置標籤, 加入提示文字; 程序卡片與
// 最大值卡片省略.
export function MaximizeButton({ hostID, target, on, label }: { hostID: string; target: Maximized; on: boolean; label?: string }) {
  const t = useT();
  let tip: string;
  if (label !== undefined) {
    tip = t(on ? "card.restoreDevice" : "card.maximizeDevice", { label });
  } else {
    tip = t(on ? "card.restore" : "card.maximize");
  }
  return (
    <button
      type="button"
      className="icon-btn card-max"
      aria-pressed={on}
      aria-label={tip}
      title={tip}
      onClick={() => setMaximized(hostID, on ? null : target)}
    >
      {on ? <RestoreIcon /> : <MaximizeIcon />}
    </button>
  );
}
