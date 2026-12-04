import { useRef } from "react";
import { useFitHide } from "../components/useFitHide";

export interface HistoryTitleProps {
  // text 為滑鼠停留時的完整提示. host 為主機名稱; addr 與 range 為 user@addr 與起訖時刻, 讀取
  // 完成之前或讀取失敗時沒有 (host 為 "History" 或檔名).
  text: string;
  host: string;
  addr?: string;
  range?: string;
}

// HistoryTitle 為歷史畫面的標題, 依序為主機名稱, user@addr 與起訖時刻. 歷史畫面的工具列與卡片放大
// 時卡片的標題列最左端皆使用此標題. 寬度不足時, 先截斷 user@addr 與起訖時刻, 各自不足以顯示約 4
// 個字元時整段不顯示, 不留殘字; 主機名稱維持完整.
export function HistoryTitle({ text, host, addr, range }: HistoryTitleProps) {
  const ref = useRef<HTMLSpanElement>(null);
  useFitHide(ref, text);
  if (addr === undefined || range === undefined) {
    return (
      <span className="history-title plain" title={text}>
        <span className="toolbar-title">{host}</span>
      </span>
    );
  }
  return (
    <span ref={ref} className="history-title" title={text}>
      <span className="toolbar-title">{host}</span>
      <span className="history-title-detail" data-fit="">
        {addr}
      </span>
      <span className="history-title-detail" data-fit="">
        {range}
      </span>
    </span>
  );
}
