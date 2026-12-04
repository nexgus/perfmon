import { useMemo } from "react";
import type { Devices } from "../api/types";
import { ResetLayoutIcon } from "../components/Icons";
import { useT } from "../i18n";
import { ChartsToggle } from "../monitor/controls";
import { CurvesButton } from "./CurvesMenu";
import { DeviceListButton } from "./DeviceArea";
import { resetHostLayout, useHostLayout } from "./layout";
import { deviceList } from "./model";

// DeviceControls 為工具列右側的裝置控制組 (監看畫面位於工具列下列), 為一個外框, 框內依序為裝置清單按鍵, 曲線圖開關,
// 曲線按鍵與重設排列按鍵, 沒有標籤文字, 各按鍵的作用由滑鼠停留時的提示文字說明. hostID 為作用的主機;
// devices 為該主機的裝置, 尚無裝置資料時為 null, 此時裝置清單按鍵與重設排列按鍵停用, 曲線圖開關
// 與曲線按鍵為全域設定, 照常操作; 曲線圖開關決定是否畫曲線圖, 曲線按鍵決定曲線圖畫哪些曲線, 故兩者相鄰,
// 開關在前. 重設排列按鍵於小卡的順序不是預設順序時才可按, 精簡狀態亦同.
// 停用以 aria-disabled 表示而不用 disabled 屬性, 使滑鼠停留時仍顯示提示文字.
export function DeviceControls({ hostID, devices }: { hostID: string; devices: Devices | null }) {
  const t = useT();
  const layout = useHostLayout(hostID);
  const list = useMemo(() => deviceList(devices), [devices]);
  const none = devices === null;
  const noReset = none || layout.order === null;
  return (
    <div role="group" aria-label={t("devices.title")} className="zoom-group">
      <div className="devctl">
        <DeviceListButton key={hostID} hostID={hostID} list={list} disabled={none} />
        <ChartsToggle />
        <CurvesButton variant="toolbar" />
        <button
          type="button"
          className="zoom-btn"
          title={t("devices.resetLayout")}
          aria-label={t("devices.resetLayout")}
          aria-disabled={noReset || undefined}
          onClick={() => !noReset && resetHostLayout(hostID)}
        >
          <ResetLayoutIcon />
        </button>
      </div>
    </div>
  );
}
