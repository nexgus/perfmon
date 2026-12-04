import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { Curve } from "../api/types";
import { allCurves, curveColor } from "../chart/gpuSeries";
import { allCPUCurves, allMemoryCurves, allSystemCurves, cpuCurveColor, memoryCurveColor, systemCurveColor } from "../chart/hostSeries";
import { CurvesIcon } from "../components/Icons";
import { useT } from "../i18n";
import {
  defaultCPUCurves,
  defaultCurves,
  defaultMemoryCurves,
  defaultSystemCurves,
  setCPUCurves,
  setCurves,
  setMemoryCurves,
  setSystemCurves,
  settingsStore,
  uiStore,
  useHostCurves,
} from "../state/app";
import { useStore } from "../state/store";
import type { DeviceKind } from "./model";

// sameSet 判斷兩個清單的成員是否相同, 不計順序.
function sameSet<T>(a: T[], b: T[]): boolean {
  return a.length === b.length && a.every((x) => b.includes(x));
}

// toggled 回傳把 c 加入 (on 為真, 排在最後, 即依勾選的先後) 或移出 list 後的清單.
function toggled<T>(list: T[], c: T, on: boolean): T[] {
  return on ? [...list.filter((x) => x !== c), c] : list.filter((x) => x !== c);
}

// resetCurves 把 kinds 所列各組的曲線恢復為預設值; CPU 小卡上加入的邏輯 CPU 不受影響.
async function resetCurves(kinds: DeviceKind[]): Promise<void> {
  for (const k of kinds) {
    switch (k) {
      case "sys":
        await setSystemCurves(defaultSystemCurves);
        break;
      case "cpu":
        await setCPUCurves(defaultCPUCurves);
        break;
      case "mem":
        await setMemoryCurves(defaultMemoryCurves);
        break;
      case "gpu":
        await setCurves(defaultCurves);
        break;
    }
  }
}

// CurveItem 為曲線清單的一項, 依序為勾選框, 色塊與曲線名稱. 每條曲線的顏色固定, 色塊因此不論勾選
// 與否皆為該曲線的顏色, 勾選狀態由勾選框表示.
function CurveItem({ id, name, color, checked, onChange }: { id: string; name: string; color: string; checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <div className="curves-item">
      <input id={id} type="checkbox" className="check" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span className="curves-swatch" style={{ background: `var(${color})` }} />
      <label htmlFor={id}>{name}</label>
    </div>
  );
}

// CurveGroup 為曲線清單的一組, 佔一個橫列: 左側為小卡的名稱, 右側為排成等寬欄的勾選清單. 清單只列
// 一組時 (放大的小卡) 不顯示名稱, 因為卡片的標題已表明種類; 名稱仍作為該組的無障礙標籤.
function CurveGroup({ title, solo, children }: { title: string; solo: boolean; children: ReactNode }) {
  const id = useId();
  if (solo) {
    return (
      <div role="group" aria-label={title} className="curves-group">
        <div className="curves-list">{children}</div>
      </div>
    );
  }
  return (
    <div role="group" aria-labelledby={id} className="curves-group">
      <div id={id} className="curves-group-title">
        {title}
      </div>
      <div className="curves-list">{children}</div>
    </div>
  );
}

const allKinds: DeviceKind[] = ["sys", "cpu", "mem", "gpu"];

// CurvesPanel 為曲線清單: 由上而下為標題列 (標題與恢復預設值按鍵), 勾選清單, 以及說明文字. kind 未
// 指定時 (工具列) 列出系統, CPU, 主記憶體與 GPU 四組; 指定時 (放大的小卡) 只列該種小卡的一組,
// 恢復預設值按鍵也只作用於該組, 使按鍵不改變清單上看不到的組; 說明文字改為該種小卡的作用範圍, 只有
// CPU 小卡另提曲線數的上限, 因為只有 CPU 小卡會達到上限. 勾選立即生效並記住. 再按一次按鍵,
// 點選清單外的區域或按 Esc 即關閉.
function CurvesPanel({ kind, anchor, onClose }: { kind?: DeviceKind; anchor: HTMLElement | null; onClose: () => void }) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const curves = useStore(settingsStore, (s) => s?.curves) ?? defaultCurves;
  const hostCurves = useHostCurves();
  const kinds = kind ? [kind] : allKinds;
  const solo = kinds.length === 1;
  const atDefault = kinds.every((k) => {
    switch (k) {
      case "sys":
        return sameSet(hostCurves.system, defaultSystemCurves);
      case "cpu":
        return sameSet(hostCurves.cpu, defaultCPUCurves);
      case "mem":
        return sameSet(hostCurves.memory, defaultMemoryCurves);
      case "gpu":
        return sameSet(curves, defaultCurves);
    }
    return true;
  });

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!ref.current?.contains(target) && !anchor?.contains(target)) {
        onClose();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !uiStore.get().settingsOpen) {
        e.preventDefault();
        onClose();
      }
    };
    document.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [anchor, onClose]);

  return (
    <div ref={ref} className={solo ? `devlist curvelist solo solo-${kind}` : "devlist curvelist"} role="dialog" aria-label={t("monitor.curves")}>
      <div className="devlist-head">
        <span className="devlist-title">{t("monitor.curves")}</span>
        <button type="button" className="btn btn-sm" disabled={atDefault} onClick={() => void resetCurves(kinds)}>
          {t("settings.reset")}
        </button>
      </div>
      <div className="curvelist-body">
        <div className={solo ? "curves-groups solo" : "curves-groups"}>
          {kinds.includes("sys") && (
            <CurveGroup title={t("settings.curvesSystem")} solo={solo}>
              {allSystemCurves.map((c) => (
                <CurveItem
                  key={c}
                  id={`curve-system-${c}`}
                  name={t(`curveSys.${c}`)}
                  color={systemCurveColor[c]}
                  checked={hostCurves.system.includes(c)}
                  onChange={(on) => void setSystemCurves(toggled(hostCurves.system, c, on))}
                />
              ))}
            </CurveGroup>
          )}
          {kinds.includes("cpu") && (
            <CurveGroup title={t("settings.curvesCpu")} solo={solo}>
              {allCPUCurves.map((c) => (
                <CurveItem
                  key={c}
                  id={`curve-cpu-${c}`}
                  name={t(`curveCpu.${c}`)}
                  color={cpuCurveColor[c]}
                  checked={hostCurves.cpu.includes(c)}
                  onChange={(on) => void setCPUCurves(toggled(hostCurves.cpu, c, on))}
                />
              ))}
            </CurveGroup>
          )}
          {kinds.includes("mem") && (
            <CurveGroup title={t("settings.curvesMemory")} solo={solo}>
              {allMemoryCurves.map((c) => (
                <CurveItem
                  key={c}
                  id={`curve-memory-${c}`}
                  name={t(`curveMem.${c}`)}
                  color={memoryCurveColor[c]}
                  checked={hostCurves.memory.includes(c)}
                  onChange={(on) => void setMemoryCurves(toggled(hostCurves.memory, c, on))}
                />
              ))}
            </CurveGroup>
          )}
          {kinds.includes("gpu") && (
            <CurveGroup title={t("settings.curvesGpu")} solo={solo}>
              {allCurves.map((c) => (
                <CurveItem
                  key={c}
                  id={`curve-gpu-${c}`}
                  name={t(`curve.${c}`)}
                  color={curveColor[c]}
                  checked={curves.includes(c)}
                  onChange={(on) => void setCurves(toggled<Curve>(curves, c, on))}
                />
              ))}
            </CurveGroup>
          )}
        </div>
      </div>
      <div className="devlist-foot">{solo ? t(`curves.hint.${kinds[0]}`) : t("settings.curvesHint")}</div>
    </div>
  );
}

// CurvesButton 為曲線按鍵, 按下即在其正下方開啟曲線清單, 清單開啟時按鍵呈按下的外觀. 位於工具列
// 的裝置控制組內 (toolbar, 清單列出四組), 或放大的裝置小卡的標題列內 (card, 清單只列 kind 那一組);
// 兩處的按鍵外觀各同所在處的其他按鍵.
export function CurvesButton({ variant, kind }: { variant: "toolbar" | "card"; kind?: DeviceKind }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);
  const tip = t("monitor.curves");
  return (
    <div className="devlist-anchor">
      <button
        ref={btnRef}
        type="button"
        className={variant === "toolbar" ? "zoom-btn" : "icon-btn"}
        title={tip}
        aria-label={tip}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <CurvesIcon />
      </button>
      {open && <CurvesPanel kind={kind} anchor={btnRef.current} onClose={() => setOpen(false)} />}
    </div>
  );
}
