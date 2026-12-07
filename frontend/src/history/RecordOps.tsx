import { CameraIcon, ScissorsIcon } from "../components/Icons";
import { useT } from "../i18n";

// ButtonState 為一個按鍵的狀態: disabled 為停用外觀, tip 為滑鼠停留時的提示文字 (停用時為原因).
export interface ButtonState {
  disabled: boolean;
  tip: string;
}

// RecordOps 為歷史畫面工具列的記錄檔操作組, 位於裝置控制組的左側, 為一個外框, 框內以分隔線隔開兩個圖示
// 按鍵, 由左至右為剪刀圖示的裁剪與相機圖示的匯出圖片. 外觀同裝置控制組. 停用以 aria-disabled 表示而不
// 用 disabled 屬性, 使滑鼠停留時仍顯示說明原因的提示文字.
export function RecordOps({ trim, onTrim, exporting, onExport }: { trim: ButtonState; onTrim: () => void; exporting: ButtonState; onExport: () => void }) {
  const t = useT();
  return (
    <div role="group" aria-label={t("history.recordingOps")} className="zoom-group rec-ops">
      <div className="devctl">
        <button
          type="button"
          className="zoom-btn"
          title={trim.tip}
          aria-label={trim.tip}
          aria-disabled={trim.disabled || undefined}
          onClick={() => !trim.disabled && onTrim()}
        >
          <ScissorsIcon />
        </button>
        <button
          type="button"
          className="zoom-btn"
          title={exporting.tip}
          aria-label={exporting.tip}
          aria-disabled={exporting.disabled || undefined}
          onClick={() => !exporting.disabled && onExport()}
        >
          <CameraIcon />
        </button>
      </div>
    </div>
  );
}

// ExportCardButton 為卡片放大時, 該卡片標題列的匯出圖片按鍵, 位於曲線按鍵的左側.
export function ExportCardButton({ state, onExport }: { state: ButtonState; onExport: () => void }) {
  return (
    <button
      type="button"
      className="icon-btn"
      title={state.tip}
      aria-label={state.tip}
      aria-disabled={state.disabled || undefined}
      onClick={() => !state.disabled && onExport()}
    >
      <CameraIcon />
    </button>
  );
}
