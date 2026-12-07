import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type Ref } from "react";
import { backend } from "../api/backend";
import { serviceError } from "../api/errors";
import type { RecordingFile, RecordingListing } from "../api/types";
import { ArrowRightIcon, CheckIcon, ChevronDown, ChevronRight, CloseIcon, DeleteIcon, EditIcon } from "../components/Icons";
import { formatDateRange, formatDateTime, formatDuration, formatSize } from "../format";
import { useT, type Translator } from "../i18n";
import { isMac } from "../platform";
import { openRecording, recordingsListStore, reportOperationFailure, setRecordingsHost, settingsStore, useSizeUnits } from "../state/app";
import { useStore } from "../state/store";
import { DeleteRecordingsDialog } from "../dialogs/DeleteRecordingsDialog";

function fileCount(n: number, t: Translator): string {
  return n === 1 ? t("recordings.fileOne") : t("recordings.fileMany", { count: n });
}

function baseName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

// rangeText 為檔案的起訖時刻; 寫入中的檔案終點顯示為 "現在".
function rangeText(f: RecordingFile, t: Translator): string {
  if (f.active) {
    return `${formatDateTime(f.start)} - ${t("recordings.now")}`;
  }
  return formatDateRange(f.start, f.end);
}

// SelectState 為一組列的選取狀況, 對應方框的空白, 淺色的勾, 打勾三種外觀.
type SelectState = "none" | "some" | "all";

function selectState(paths: string[], selected: ReadonlySet<string>): SelectState {
  const n = paths.filter((p) => selected.has(p)).length;
  return n === 0 ? "none" : n === paths.length ? "all" : "some";
}

const noop = () => {};

// TriCheck 為三種外觀的方框: 全部選取為一般打勾, 部分選取為淺色的勾 (.partial), 沒有選取為空白.
// 變更由外層的點擊處理, 方框本身不處理.
function TriCheck({ state, label }: { state: SelectState; label: string }) {
  return (
    <input
      type="checkbox"
      className={state === "some" ? "check partial" : "check"}
      aria-label={label}
      aria-checked={state === "some" ? "mixed" : undefined}
      checked={state === "all"}
      onChange={noop}
    />
  );
}

// 按住 Shift 按下滑鼠時阻止預設的文字選取.
function noShiftSelect(e: MouseEvent) {
  if (e.shiftKey) {
    e.preventDefault();
  }
}

// stop 使事件不傳到列, 列上的點擊與按下滑鼠各有選取的處理.
function stop(e: { stopPropagation: () => void }) {
  e.stopPropagation();
}

// rangeParts 把起訖時刻 "起 - 訖" 拆為兩段, 各段不可再換行, 窄時只能於 " - " 之後換行. 量測用的複本
// (cls 為 "g") 以 g-a 與 g-b 標示兩段.
function rangeParts(range: string, cls: "nb" | "g") {
  const i = range.indexOf(" - ");
  const a = i < 0 ? range : `${range.slice(0, i)} -`;
  const b = i < 0 ? "" : range.slice(i + 3);
  if (cls === "g") {
    return (
      <>
        <span className="g-a">{a}</span>
        <span className="g-b">{b}</span>
      </>
    );
  }
  return (
    <>
      <span className="nb">{a}</span> <span className="nb">{b}</span>
    </>
  );
}

interface RowHandlers {
  selected: boolean;
  onRowClick: (e: MouseEvent) => void;
  onBoxClick: (e: MouseEvent) => void;
}

interface FileRowProps extends RowHandlers {
  file: RecordingFile;
  range: string;
  duration: string | undefined;
  size: string;
  editing: string | null;
  saving: boolean;
  onEdit: () => void;
  onEditChange: (text: string) => void;
  onSave: () => void;
  onCancel: () => void;
  onOpen: () => void;
  openRef?: Ref<HTMLButtonElement>;
}

// EditInput 為編輯描述的輸入框, 出現時取得焦點並全選. Enter 儲存, Esc 取消, 兩者皆不再往上傳,
// 以免 Esc 同時關閉設定頁面.
function EditInput({ value, label, onChange, onSave, onCancel }: { value: string; label: string; onChange: (v: string) => void; onSave: () => void; onCancel: () => void }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
      e.preventDefault();
      e.stopPropagation();
      onSave();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onCancel();
    }
  };
  return (
    <input
      ref={ref}
      type="text"
      className="input rec-edit-input"
      aria-label={label}
      value={value}
      spellCheck={false}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={onKeyDown}
      onClick={stop}
      onMouseDown={stop}
    />
  );
}

// FileRow 為記錄檔的一列, 由左至右為方框, 起訖時刻 (連線中另有標籤), 鉛筆按鍵與描述, 長度, 大小與開啟按鍵.
// 點選方框範圍 (列的左緣至起訖時刻之前) 切換該列的選取, 點選鉛筆, 輸入框, 儲存, 取消與開啟按鍵以外的位置
// 選取該列; 修飾鍵的語意由呼叫端處理. editing 不為 null 時該列處於編輯狀態, 描述的位置為輸入框,
// 其內容為 editing.
function FileRow(p: FileRowProps) {
  const t = useT();
  const f = p.file;
  const edit = t("recordings.edit");
  return (
    <li className={`rec-row${p.selected ? " checked" : ""}${f.active ? " muted" : ""}${p.editing !== null ? " editing" : ""}`} onMouseDown={noShiftSelect} onClick={p.onRowClick}>
      <div
        className="rec-check"
        onClick={(e) => {
          e.stopPropagation();
          p.onBoxClick(e);
        }}
      >
        <TriCheck state={p.selected ? "all" : "none"} label={p.range} />
      </div>
      <span className="rec-range">
        <span className="rec-range-in">
          <span className="rec-range-text">{rangeParts(p.range, "nb")}</span>
          {f.active && <span className="rec-tag">{t("recordings.active")}</span>}
        </span>
        <span className="rec-range-ghost" aria-hidden="true">
          {rangeParts(p.range, "g")}
          {f.active && <span className="rec-tag">{t("recordings.active")}</span>}
        </span>
      </span>
      <button type="button" className="icon-btn rec-pencil" title={edit} aria-label={edit} onClick={(e) => (stop(e), p.onEdit())} onMouseDown={stop}>
        <EditIcon size={14} />
      </button>
      {p.editing !== null ? (
        <span className="rec-desc editing">
          <EditInput value={p.editing} label={t("recordings.descriptionLabel")} onChange={p.onEditChange} onSave={p.onSave} onCancel={p.onCancel} />
          <button
            type="button"
            className="rec-iconbtn rec-save"
            title={t("action.save")}
            aria-label={t("action.save")}
            disabled={p.saving}
            onClick={(e) => (stop(e), p.onSave())}
            onMouseDown={stop}
          >
            <CheckIcon />
          </button>
          <button type="button" className="rec-iconbtn" title={t("action.cancel")} aria-label={t("action.cancel")} onClick={(e) => (stop(e), p.onCancel())} onMouseDown={stop}>
            <CloseIcon size={12} />
          </button>
        </span>
      ) : (
        <span className="rec-desc" title={f.description || undefined}>
          {f.description}
        </span>
      )}
      <span className="rec-duration">{p.duration}</span>
      <span className="rec-size">{p.size}</span>
      <button
        ref={p.openRef}
        type="button"
        className="btn btn-sm rec-open"
        title={t("recordings.open")}
        aria-label={t("recordings.open")}
        onClick={(e) => (stop(e), p.onOpen())}
        onMouseDown={stop}
      >
        <ArrowRightIcon />
      </button>
    </li>
  );
}

// SkippedRow 為無法開啟的檔案的一列, 由左至右為方框, 路徑, 原因與大小, 沒有鉛筆與開啟按鍵.
function SkippedRow({ path, error, size, ...h }: RowHandlers & { path: string; error: string; size: string }) {
  return (
    <li className={`rec-row${h.selected ? " checked" : ""}`} onMouseDown={noShiftSelect} onClick={h.onRowClick}>
      <div
        className="rec-check"
        onClick={(e) => {
          e.stopPropagation();
          h.onBoxClick(e);
        }}
      >
        <TriCheck state={h.selected ? "all" : "none"} label={path} />
      </div>
      <span className="rec-label" title={path}>
        {path}
      </span>
      <span className="rec-note">{error}</span>
      <span className="rec-size">{size}</span>
    </li>
  );
}

// GroupCheck 為展開的標題列上的主機分組方框, 點擊該組全部已選則清除該組, 否則選取該組全部.
function GroupCheck({
  paths,
  selected,
  label,
  onChange,
}: {
  paths: string[];
  selected: ReadonlySet<string>;
  label: string;
  onChange: (fn: (sel: ReadonlySet<string>) => ReadonlySet<string>) => void;
}) {
  const state = selectState(paths, selected);
  return (
    <div
      className="rec-check"
      onClick={(e) => {
        e.stopPropagation();
        onChange((sel) => {
          const next = new Set(sel);
          for (const p of paths) {
            if (state === "all") {
              next.delete(p);
            } else {
              next.add(p);
            }
          }
          return next;
        });
      }}
    >
      <TriCheck state={state} label={label} />
    </div>
  );
}

interface CardHeadProps {
  title: string;
  mono: boolean;
  expanded: boolean;
  onToggle: () => void;
  // 以下只於展開時使用: 主機分組方框, 刪除按鍵與已選取的個數與總大小的文字 (沒有選取時為空字串).
  check?: { paths: string[]; label: string };
  selected: ReadonlySet<string>;
  onSelect: (fn: (sel: ReadonlySet<string>) => ReadonlySet<string>) => void;
  selectedText: string;
  canDelete: boolean;
  onDelete: () => void;
  files: string;
  size: string;
}

// CardHead 為主機卡片的標題列. 收合時由左至右為收合箭頭, 主機識別, 已選取數與靠右的檔案數及總大小;
// 展開時於收合箭頭之後多了主機分組方框與刪除按鍵. 點選方框與刪除按鍵以外的任何位置即切換展開與收合.
function CardHead(p: CardHeadProps) {
  const t = useT();
  const onKey = (e: KeyboardEvent) => {
    if ((e.key === "Enter" || e.key === " ") && e.target === e.currentTarget) {
      e.preventDefault();
      p.onToggle();
    }
  };
  const del = t("recordings.deleteSelected");
  return (
    <div className={p.expanded ? "rec-card-head expanded" : "rec-card-head"} role="button" tabIndex={0} aria-expanded={p.expanded} onClick={p.onToggle} onKeyDown={onKey} onMouseDown={noShiftSelect}>
      <span className="rec-chevron">{p.expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</span>
      {p.expanded && p.check && (
        <>
          <GroupCheck paths={p.check.paths} selected={p.selected} label={p.check.label} onChange={p.onSelect} />
          <button
            type="button"
            className="rec-iconbtn"
            title={del}
            aria-label={del}
            aria-disabled={!p.canDelete || undefined}
            onClick={(e) => {
              e.stopPropagation();
              if (p.canDelete) {
                p.onDelete();
              }
            }}
          >
            <DeleteIcon />
          </button>
        </>
      )}
      <span className={p.mono ? "rec-host ellipsis" : "rec-title ellipsis"} title={p.title}>
        {p.title}
      </span>
      {p.selectedText !== "" && <span className="sel-count">{p.selectedText}</span>}
      <span className="flex1" />
      <span className="rec-files">{p.files}</span>
      <span className="rec-size head">{p.size}</span>
    </div>
  );
}

// skippedKey 為 "無法開啟的檔案" 卡片的識別; 主機卡片的識別為 "h:" 加主機識別字串.
const skippedKey = "s";
// skippedSetting 為設定檔 recordings_host 中 "無法開啟的檔案" 卡片的保留值.
const skippedSetting = "@skipped";

function hostKey(host: string): string {
  return `h:${host}`;
}

function groupKeys(l: RecordingListing): string[] {
  return [...l.hosts.map((g) => hostKey(g.host)), ...(l.skipped.length > 0 ? [skippedKey] : [])];
}

// entryKey 回傳進入記錄檔畫面時展開的主機卡片, null 為全部收合: 只有一張卡片時為該張, 否則為設定檔
// 記住的那張; 記住的主機已無記錄檔時全部收合.
function entryKey(l: RecordingListing, remembered: string): string | null {
  const keys = groupKeys(l);
  if (keys.length === 1) {
    return keys[0];
  }
  const key = remembered === skippedSetting ? skippedKey : remembered === "" ? null : hostKey(remembered);
  return key !== null && keys.includes(key) ? key : null;
}

function settingValue(key: string | null): string {
  return key === null ? "" : key === skippedKey ? skippedSetting : key.slice(2);
}

// RecordingsPage 為記錄檔畫面: 每台有記錄檔的主機一張卡片 (下稱主機卡片), 無法開啟的檔案為最後一張.
// 一次至多展開一張, 展開的卡片列出該主機的檔案, 每個檔案可個別開啟於歷史畫面, 編輯描述, 亦可選取
// 任意多個檔案刪除; 選取, 範圍選取與刪除只作用於展開中的卡片. 連線中的記錄檔可開啟, 可編輯描述,
// 不可刪除. 各主機的選取與捲動位置於離開畫面後保留, 再次進入時還原; 進入時展開的卡片見 entryKey,
// 展開中恰好只有一列選取且該列有開啟按鍵時, 把鍵盤焦點移至該按鍵. 清單重新讀取而展開中的卡片已無
// 檔案時全部收合. 同一時間只有一列處於編輯描述的狀態.
export function RecordingsPage() {
  const t = useT();
  const units = useSizeUnits();
  const [listing, setListing] = useState<RecordingListing | null>(null);
  const [failed, setFailed] = useState(false);
  // expanded 為展開中的卡片, null 為全部收合; undefined 為清單尚未讀取, 讀取完成時依 entryKey 決定.
  const [expanded, setExpanded] = useState<string | null | undefined>(undefined);
  const selected = useStore(recordingsListStore, (r) => r.selected);
  const [confirming, setConfirming] = useState(false);
  const [editing, setEditing] = useState<{ path: string; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const contentRef = useRef<HTMLDivElement>(null);
  const soleRef = useRef<HTMLButtonElement>(null);
  const restored = useRef(false);
  // 範圍選取的起點列, 為最近一次未按 Shift 而點擊的列; 只保留於此元件存在期間.
  const anchorRef = useRef<string | null>(null);

  const reload = useCallback(async () => {
    try {
      const l = await backend.recordings();
      const keys = groupKeys(l);
      const sole = recordingsListStore.get().sole;
      setListing(l);
      setFailed(false);
      setExpanded((cur) => {
        if (sole) {
          return hostKey(sole.host);
        }
        if (cur === undefined) {
          return entryKey(l, settingsStore.get()?.recordings_host ?? "");
        }
        return cur !== null && keys.includes(cur) ? cur : null;
      });
      const all = new Set([...l.hosts.flatMap((g) => g.files.map((f) => f.path)), ...l.skipped.map((s) => s.path)]);
      recordingsListStore.update((r) => {
        let next = new Set([...r.selected].filter((p) => all.has(p)));
        if (sole) {
          const group = l.hosts.find((g) => g.host === sole.host);
          if (group && all.has(sole.path)) {
            const own = new Set(group.files.map((f) => f.path));
            next = new Set([...next].filter((p) => !own.has(p)));
            next.add(sole.path);
          }
        }
        return { ...r, selected: next, sole: null };
      });
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  // 離開畫面時記住捲動位置.
  useLayoutEffect(() => {
    const el = contentRef.current;
    return () => {
      if (el) {
        recordingsListStore.update((r) => ({ ...r, scrollTop: el.scrollTop }));
      }
    };
  }, []);

  // 清單第一次讀取完成後還原捲動位置, 再把唯一選取且有 "開啟" 按鍵的那一列捲入可視範圍並移入焦點.
  useLayoutEffect(() => {
    if (!listing || restored.current) {
      return;
    }
    restored.current = true;
    const el = contentRef.current;
    if (el) {
      el.scrollTop = recordingsListStore.get().scrollTop;
    }
    const btn = soleRef.current;
    if (btn) {
      btn.scrollIntoView({ block: "nearest" });
      btn.focus({ preventScroll: true });
    }
  }, [listing]);

  const skipped = listing?.skipped ?? [];
  const cur = expanded ?? null;
  const curHost = listing?.hosts.find((g) => hostKey(g.host) === cur) ?? null;
  const onSkipped = cur === skippedKey;
  // 展開中的主機的檔案, 由新到舊.
  const curFiles = useMemo(() => (curHost ? [...curHost.files].reverse() : []), [curHost]);
  const curPaths = useMemo(() => (onSkipped ? skipped.map((s) => s.path) : curFiles.map((f) => f.path)), [onSkipped, skipped, curFiles]);

  // 展開的卡片改變時清除範圍選取的起點列與編輯狀態.
  useEffect(() => {
    anchorRef.current = null;
    setEditing(null);
  }, [cur]);

  // 起訖時刻一欄的寬度為展開中的主機所有列中最長者, 各列的鉛筆按鍵因此對齊. 量測各列起訖時刻的自然
  // 寬度 (含連線中的標籤) 取最大值寫入列表的 --rec-range-w, 兩段時刻中較寬者寫入 --rec-range-min (欄寬不足時
  // 換行的下限); 字型載入或內容改變時重新量測.
  const listRef = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => {
    const ul = listRef.current;
    if (!ul) {
      return;
    }
    const fit = () => {
      let w = 0;
      let min = 0;
      for (const g of ul.querySelectorAll<HTMLElement>(".rec-range-ghost")) {
        w = Math.max(w, g.getBoundingClientRect().width);
        for (const part of g.querySelectorAll<HTMLElement>(".g-a, .g-b")) {
          min = Math.max(min, part.getBoundingClientRect().width);
        }
      }
      ul.style.setProperty("--rec-range-w", `${Math.ceil(w)}px`);
      ul.style.setProperty("--rec-range-min", `${Math.ceil(min)}px`);
    };
    fit();
    const ro = new ResizeObserver(fit);
    for (const el of ul.querySelectorAll<HTMLElement>(".rec-range-ghost")) {
      ro.observe(el);
    }
    return () => ro.disconnect();
  }, [cur, curFiles, t.lang]);

  // toggle 展開或收合 key 那張卡片; 展開時原本展開的自動收合. 記住展開的卡片.
  const toggle = (key: string) => {
    const next = cur === key ? null : key;
    setExpanded(next);
    void setRecordingsHost(settingValue(next));
  };

  // setSelected 只改動展開中的主機的選取, 其他主機的選取不變.
  const setSelected = (fn: (sel: ReadonlySet<string>) => ReadonlySet<string>) =>
    recordingsListStore.update((r) => {
      const own = new Set(curPaths);
      const next = fn(new Set([...r.selected].filter((p) => own.has(p))));
      return { ...r, selected: new Set([...[...r.selected].filter((p) => !own.has(p)), ...[...next].filter((p) => own.has(p))]) };
    });

  // 展開中的主機恰好只有一列選取且該列有 "開啟" 按鍵時, 為該列的路徑.
  const selectedPaths = curPaths.filter((p) => selected.has(p));
  const solePath = selectedPaths.length === 1 && !onSkipped ? selectedPaths[0] : null;

  const deletable = onSkipped ? skipped.filter((s) => selected.has(s.path)) : curFiles.filter((f) => selected.has(f.path) && !f.active);
  const deletableSize = deletable.reduce((n, f) => n + f.size, 0);

  const toggleRow = (path: string, on: boolean) =>
    setSelected((sel) => {
      const next = new Set(sel);
      if (on) {
        next.add(path);
      } else {
        next.delete(path);
      }
      return next;
    });

  // rangeTo 回傳起點列至 path 之間 (含兩端) 的所有列, 只在展開中的主機的列中計算; 沒有起點列或起點列不在其中時回傳 null.
  const rangeTo = (path: string): string[] | null => {
    const from = anchorRef.current === null ? -1 : curPaths.indexOf(anchorRef.current);
    const to = curPaths.indexOf(path);
    if (from < 0 || to < 0) {
      return null;
    }
    return curPaths.slice(Math.min(from, to), Math.max(from, to) + 1);
  };

  // clickRow 處理點擊列 (方框範圍以外): 一般點擊只選取該列, Ctrl (macOS 為 Command) 切換該列,
  // Shift 以起點列至該列的範圍取代展開中的主機的選取, 兩者並用則把範圍加入原有選取.
  const clickRow = (path: string, e: MouseEvent) => {
    const mod = isMac ? e.metaKey : e.ctrlKey;
    const range = e.shiftKey ? rangeTo(path) : null;
    if (range) {
      setSelected((sel) => new Set(mod ? [...sel, ...range] : range));
      return;
    }
    anchorRef.current = path;
    if (mod) {
      toggleRow(path, !selected.has(path));
    } else {
      setSelected(() => new Set([path]));
    }
  };

  // clickBox 處理點擊方框範圍: 切換該列; 按住 Shift 時把起點列至該列的範圍加入選取.
  const clickBox = (path: string, e: MouseEvent) => {
    const range = e.shiftKey ? rangeTo(path) : null;
    if (range) {
      setSelected((sel) => new Set([...sel, ...range]));
      return;
    }
    anchorRef.current = path;
    toggleRow(path, !selected.has(path));
  };

  // openFile 把該檔案所屬主機 (即展開中的主機) 的選取改為只有該列, 再開啟檔案.
  const openFile = (path: string) => {
    setSelected(() => new Set([path]));
    openRecording(path);
  };

  // 編輯描述: 按另一列的鉛筆時先放棄目前的編輯. 儲存失敗時該列維持編輯狀態.
  const startEdit = (f: RecordingFile) => setEditing({ path: f.path, text: f.description });
  const saveEdit = async () => {
    if (!editing || saving) {
      return;
    }
    const { path, text } = editing;
    const old = curFiles.find((f) => f.path === path)?.description ?? "";
    if (text === old) {
      setEditing(null);
      return;
    }
    setSaving(true);
    try {
      // 改寫檔案之前先結束對它的讀取, Windows 無法取代開啟中的檔案.
      await backend.releaseRecording(path);
      await backend.setDescription(path, text);
      setEditing((e) => (e?.path === path ? null : e));
      await reload();
    } catch (err) {
      reportOperationFailure(baseName(path), serviceError(err));
    } finally {
      setSaving(false);
    }
  };

  const deleteGroups =
    curHost && deletable.length > 0
      ? [
          {
            host: curHost.host,
            files: curFiles
              .filter((f) => selected.has(f.path) && !f.active)
              .map((f) => ({ path: f.path, range: rangeText(f, t), size: formatSize(f.size, units, t) })),
          },
        ]
      : [];
  const deleteSkipped = onSkipped ? skipped.filter((s) => selected.has(s.path)).map((s) => ({ path: s.path, size: formatSize(s.size, units, t) })) : [];

  const doDelete = async () => {
    setConfirming(false);
    const paths = deletable.map((f) => f.path);
    try {
      const results = await backend.deleteRecordings(paths);
      for (const r of results.filter((x) => x.error)) {
        reportOperationFailure(baseName(r.path), { code: r.code || "failed", message: r.error });
      }
    } catch (err) {
      reportOperationFailure("", serviceError(err));
    }
    await reload();
  };

  // headProps 回傳一張卡片標題列的共同屬性.
  const headProps = (key: string, title: string, mono: boolean, paths: string[], files: RecordingFile[] | null, total: number, label: string): CardHeadProps => {
    const open = cur === key;
    const chosen = paths.filter((p) => selected.has(p));
    const chosenSize = files
      ? files.filter((f) => selected.has(f.path)).reduce((n, f) => n + f.size, 0)
      : skipped.filter((s) => selected.has(s.path)).reduce((n, s) => n + s.size, 0);
    let selectedText = "";
    if (chosen.length > 0) {
      selectedText = open
        ? t("recordings.selectedSize", { count: chosen.length, size: formatSize(chosenSize, units, t) })
        : t("recordings.selectedCount", { count: chosen.length });
    }
    return {
      title,
      mono,
      expanded: open,
      onToggle: () => toggle(key),
      check: { paths, label },
      selected,
      onSelect: setSelected,
      selectedText,
      canDelete: deletable.length > 0,
      onDelete: () => setConfirming(true),
      files: fileCount(paths.length, t),
      size: formatSize(total, units, t),
    };
  };

  const keys = listing ? groupKeys(listing) : [];

  return (
    <main className="main">
      <div className="toolbar">
        <span className="toolbar-title">{t("sidebar.recordings")}</span>
      </div>
      <div className="content" ref={contentRef}>
        {failed && <div className="empty-note">{t("recordings.loadFailed")}</div>}
        {listing && keys.length === 0 && <div className="empty-note">{t("recordings.empty")}</div>}
        {listing?.hosts.map((g) => {
          const key = hostKey(g.host);
          const open = cur === key;
          const paths = g.files.map((f) => f.path);
          return (
            <section key={g.host} className={open ? "rec-card open" : "rec-card"}>
              <CardHead {...headProps(key, g.host, true, paths, g.files, g.total_size, t("recordings.selectHost", { host: g.host }))} />
              {open && (
                <ul className="rec-list" ref={listRef}>
                  {curFiles.map((f) => (
                    <FileRow
                      key={f.path}
                      file={f}
                      selected={selected.has(f.path)}
                      onRowClick={(e) => clickRow(f.path, e)}
                      onBoxClick={(e) => clickBox(f.path, e)}
                      range={rangeText(f, t)}
                      duration={f.has_data ? formatDuration(f.end - f.start) : undefined}
                      size={formatSize(f.size, units, t)}
                      editing={editing?.path === f.path ? editing.text : null}
                      saving={saving}
                      onEdit={() => startEdit(f)}
                      onEditChange={(text) => setEditing({ path: f.path, text })}
                      onSave={() => void saveEdit()}
                      onCancel={() => setEditing(null)}
                      onOpen={() => openFile(f.path)}
                      openRef={f.path === solePath ? soleRef : undefined}
                    />
                  ))}
                </ul>
              )}
            </section>
          );
        })}
        {skipped.length > 0 && (
          <section className={onSkipped ? "rec-card open" : "rec-card"}>
            <CardHead
              {...headProps(
                skippedKey,
                t("recordings.skippedTitle"),
                false,
                skipped.map((s) => s.path),
                null,
                skipped.reduce((n, s) => n + s.size, 0),
                t("recordings.selectSkipped"),
              )}
            />
            {onSkipped && (
              <ul className="rec-list">
                {skipped.map((s) => (
                  <SkippedRow
                    key={s.path}
                    path={s.path}
                    error={s.error}
                    size={formatSize(s.size, units, t)}
                    selected={selected.has(s.path)}
                    onRowClick={(e) => clickRow(s.path, e)}
                    onBoxClick={(e) => clickBox(s.path, e)}
                  />
                ))}
              </ul>
            )}
          </section>
        )}
      </div>
      {confirming && (
        <DeleteRecordingsDialog
          count={deletable.length}
          size={formatSize(deletableSize, units, t)}
          groups={deleteGroups}
          skipped={deleteSkipped}
          onCancel={() => setConfirming(false)}
          onConfirm={() => void doDelete()}
        />
      )}
    </main>
  );
}
