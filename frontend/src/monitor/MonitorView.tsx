import { useMemo } from "react";
import type { HostStatus } from "../api/types";
import { StatusIcon } from "../components/StatusIcon";
import { Tab, TabList } from "../components/Tabs";
import { useT } from "../i18n";
import {
  choicesStore,
  closeTab,
  defaultCurves,
  hostsStore,
  liveStore,
  monitorTabsStore,
  selectHost,
  setMonitorSpan,
  settingsStore,
  tabHosts,
  uiStore,
} from "../state/app";
import { useMaximized, zoomShown, type Zoom } from "../state/maximize";
import { useStore } from "../state/store";
import { DeviceControls } from "../devices/DeviceControls";
import { useHidden } from "../devices/model";
import { ZoomControls } from "./controls";
import { statusText } from "./hostText";
import { HostBlock } from "./HostBlock";

const defaultSpanMS = 300_000;
const defaultMinMS = 60_000;
const defaultMaxMS = 86_400_000;

// zoomMonitor 以 factor 倍變更監看畫面的顯示範圍長度, 限制於上下限之間. 右緣維持為最新
// 一筆取樣的時刻, 只改變左緣. 連續的滾輪事件可能發生於重新繪製之前, 長度以設定的最新值
// 為準.
function zoomMonitor(factor: number): void {
  const c = choicesStore.get();
  const min = c?.min_span_ms ?? defaultMinMS;
  const max = c?.max_monitor_span_ms ?? defaultMaxMS;
  const cur = settingsStore.get()?.monitor_span_ms ?? defaultSpanMS;
  setMonitorSpan(Math.min(max, Math.max(min, cur * factor)));
}

const onChartZoom = (factor: number) => zoomMonitor(factor);

// onSpan 把縮放按鍵回報的長度 (微秒) 設為監看畫面的顯示範圍長度.
const onSpan = (span: number) => setMonitorSpan(span / 1000);

// MonitorZoomControls 為監看畫面的縮放控制項, 位於工具列, 或於裝置小卡放大時位於該小卡的標題列;
// 兩處為同一個控制項, 作用於同一個設定.
function MonitorZoomControls() {
  const spanMS = useStore(settingsStore, (s) => s?.monitor_span_ms) ?? defaultSpanMS;
  const minMS = useStore(choicesStore, (c) => c?.min_span_ms) ?? defaultMinMS;
  const maxMS = useStore(choicesStore, (c) => c?.max_monitor_span_ms) ?? defaultMaxMS;
  return <ZoomControls span={spanMS * 1000} min={minMS * 1000} max={maxMS * 1000} onSpan={onSpan} />;
}

// HostContent 為選取中主機的內容; 顯示範圍的右緣為該主機最新一筆取樣的時刻. zoom 見 HostBlock.
function HostContent({ host, zoom }: { host: HostStatus; zoom: Zoom | null }) {
  const to = useStore(liveStore, (m) => (m[host.id]?.has_sample ? m[host.id].time : 0));
  const compact = useStore(settingsStore, (s) => s?.charts_hidden ?? false);
  const procsCollapsed = useStore(settingsStore, (s) => s?.collapsed_procs?.includes(host.id) ?? false);
  const spanMS = useStore(settingsStore, (s) => s?.monitor_span_ms) ?? defaultSpanMS;
  const curves = useStore(settingsStore, (s) => s?.curves) ?? defaultCurves;
  return (
    <HostBlock
      host={host}
      span={spanMS * 1000}
      to={to}
      curves={curves}
      procsCollapsed={procsCollapsed}
      compact={compact}
      onZoom={onChartZoom}
      zoom={zoom}
    />
  );
}

// MonitorView 為監看畫面: 頂端為兩列工具列, 上列為主機分頁, 下列左側為縮放控制項, 右側為選取
// 中主機的裝置控制組; 其下為選取中主機的裝置區與程序卡片. 分頁只列出正在連線, 連線中, 重新連線中
// 的主機與保留的分頁, 依側欄的主機順序; 保留的分頁於名稱右側帶有關閉鍵. 已按下 "連線" 而後端尚未回報的主機視為正在連線.
// 選取中主機放大的卡片在畫面上時, 不顯示兩列工具列, 內容區只有該卡片; 卡片的標題列最左端以
// 狀態圖示與主機名稱標示來源, 外觀與滑鼠停留時的提示文字同分頁. 放大的裝置小卡另於標題列顯示
// 縮放控制項; 程序卡片一律顯示最新一筆, 不移入任何控制項. 監看畫面沒有最大值卡片, 放大的對象為
// 最大值卡片時以一般排列顯示.
export function MonitorView() {
  const t = useT();
  const hosts = useStore(hostsStore, (h) => h);
  const tabsState = useStore(monitorTabsStore, (s) => s);
  const selected = useStore(uiStore, (u) => u.selected);
  const tabs = useMemo(
    () =>
      tabHosts(hosts, tabsState).map((h): HostStatus => (tabsState.opening.has(h.id) && h.state === "disconnected" ? { ...h, state: "connecting" } : h)),
    [hosts, tabsState],
  );
  const current = tabs.find((h) => h.id === selected) ?? null;
  const live = useStore(liveStore, (m) => (current ? m[current.id] : undefined));
  // 與 HostBlock 顯示裝置區的條件相同: 尚無裝置資料時裝置控制組的按鍵停用.
  const devices =
    current && live?.devices && (current.state === "reconnecting" || (current.state === "connected" && live.has_sample)) ? live.devices : null;
  const maxed = useMaximized(current?.id ?? "");
  const hidden = useHidden(current?.id ?? "");
  const compact = useStore(settingsStore, (s) => s?.charts_hidden ?? false);
  const zoom = useMemo((): Zoom | null => {
    if (!current || !maxed || !devices || !zoomShown(maxed, devices, hidden, compact, false)) {
      return null;
    }
    const source = (
      <span className="card-source" title={statusText(current, t)}>
        <StatusIcon state={current.state} />
        <span className="mono ellipsis">{current.name}</span>
      </span>
    );
    return { ...maxed, source, controls: maxed.card === "device" ? <MonitorZoomControls /> : null };
  }, [current, maxed, devices, hidden, compact, t]);

  return (
    <main className="main">
      {!zoom && (
        <>
          <div className="toolbar tabbar">
            <TabList label={t("monitor.hostTabs")} selectedKey={current?.id ?? null} className="flex1">
              {tabs.map((h) => (
                <Tab
                  key={h.id}
                  selected={h.id === current?.id}
                  onSelect={() => selectHost(h.id)}
                  onClose={h.state === "disconnected" ? () => closeTab(h.id) : undefined}
                  closeLabel={t("monitor.closeTab", { name: h.name })}
                  title={statusText(h, t)}
                >
                  <StatusIcon state={h.state} />
                  <span className="mono">{h.name}</span>
                </Tab>
              ))}
            </TabList>
          </div>
          <div className="toolbar controlbar">
            <div className="control-time">
              <MonitorZoomControls />
            </div>
            <DeviceControls hostID={current?.id ?? ""} devices={devices} />
          </div>
        </>
      )}
      <div className="content">
        {tabs.length === 0 && <div className="empty-note">{t("monitor.noTabs")}</div>}
        {current && <HostContent key={current.id} host={current} zoom={zoom} />}
      </div>
    </main>
  );
}
