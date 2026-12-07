import { useCallback, useState } from "react";
import type { HostStatus } from "./api/types";
import { Sidebar } from "./components/Sidebar";
import { DeleteHostDialog } from "./dialogs/DeleteHostDialog";
import { ConnectErrorDialog, OperationErrorDialog } from "./dialogs/ErrorDialogs";
import { HostForm } from "./dialogs/HostForm";
import { HostKeyDialog } from "./dialogs/HostKeyDialog";
import { KeyResultDialog, KeySetupDialog } from "./dialogs/KeySetupDialogs";
import { PromptDialog } from "./dialogs/PromptDialog";
import { QuitDialog } from "./dialogs/QuitDialog";
import { UploadDialog } from "./dialogs/UploadDialog";
import { MonitorView } from "./monitor/MonitorView";
import { HistoryView } from "./history/HistoryView";
import { RecordingsPage } from "./pages/RecordingsPage";
import { SettingsPage } from "./pages/SettingsPage";
import { historyStore, uiStore } from "./state/app";
import { useStore } from "./state/store";

// App 為主視窗: 左側為固定側欄, 右側為主區域, 主區域依側欄的選擇顯示監看畫面,
// 記錄檔清單或歷史畫面, 設定面板開啟時疊在其右側. 底層的畫面不加遮罩, 版面寬度不變, 照常操作.
export default function App() {
  const page = useStore(uiStore, (u) => u.page);
  const settingsOpen = useStore(uiStore, (u) => u.settingsOpen);
  const historyReload = useStore(historyStore, (h) => h.reload);
  const [form, setForm] = useState<{ host: HostStatus | null } | null>(null);
  const [deleting, setDeleting] = useState<HostStatus | null>(null);
  const onAdd = useCallback(() => setForm({ host: null }), []);
  const onEdit = useCallback((h: HostStatus) => setForm({ host: h }), []);
  const onDelete = useCallback((h: HostStatus) => setDeleting(h), []);

  return (
    <div className="app">
      <Sidebar onAdd={onAdd} onEdit={onEdit} onDelete={onDelete} />
      <div className="main-stack">
        <div className="main-base">
          {page === "monitor" && <MonitorView />}
          {page === "recordings" && <RecordingsPage />}
          {page === "history" && <HistoryView key={historyReload} />}
        </div>
        {settingsOpen && <SettingsPage />}
      </div>
      {form && <HostForm host={form.host} onClose={() => setForm(null)} />}
      {deleting && <DeleteHostDialog host={deleting} onClose={() => setDeleting(null)} />}
      <PromptDialog />
      <HostKeyDialog />
      <KeySetupDialog />
      <KeyResultDialog />
      <UploadDialog />
      <ConnectErrorDialog />
      <OperationErrorDialog />
      <QuitDialog />
    </div>
  );
}
