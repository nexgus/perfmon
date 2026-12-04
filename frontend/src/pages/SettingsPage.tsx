import { useId, type ReactNode } from "react";
import type { Appearance, Curve, Language, SizeUnits } from "../api/types";
import { allCurves, curveColor } from "../chart/gpuSeries";
import { allCPUCurves, allMemoryCurves, allSystemCurves, cpuCurveColor, memoryCurveColor, systemCurveColor } from "../chart/hostSeries";
import { CloseIcon } from "../components/Icons";
import { useT } from "../i18n";
import {
  closeSettings,
  defaultCardsPerRow,
  defaultCPUCurves,
  defaultCurves,
  defaultLineWidth,
  defaultMemoryCurves,
  defaultSystemCurves,
  lineWidthStep,
  maxLineWidth,
  minLineWidth,
  setAppearance,
  setCPUCurves,
  setCurves,
  setLanguage,
  setCardsPerRow,
  setReadoutBars,
  setLineWidth,
  setMemoryCurves,
  setSizeUnits,
  setSystemCurves,
  settingsStore,
  useCardsPerRow,
  useHostCurves,
  useReadoutBars,
  useLineWidth,
  useSizeUnits,
} from "../state/app";
import { useStore } from "../state/store";

const appearances: Appearance[] = ["system", "light", "dark"];
const languages: Language[] = ["en", "zh-TW"];
const sizeUnitsList: SizeUnits[] = ["binary", "decimal"];
// 每列張數滑桿由左至右的值.
const cardsPerRowSteps: number[] = [1, 2, 3, 4, 5, 6];
// 曲線粗細滑桿由左至右的值.
const lineWidthSteps: number[] = Array.from(
  { length: Math.round((maxLineWidth - minLineWidth) / lineWidthStep) + 1 },
  (_, i) => minLineWidth + i * lineWidthStep,
);

// Slider 為離散的滑桿, 右側緊接目前選擇的文字, 再其後為恢復預設值按鍵. 文字區的寬度取 sizers
// (本頁所有滑桿的選項文字) 中最長者, 選擇改變時其後的按鍵不移動, 各滑桿的恢復預設值按鍵也因此
// 上下對齊. 拖動時每跨過一格即呼叫 onChange.
function Slider({
  labelledBy,
  texts,
  sizers,
  index,
  onChange,
  resetLabel,
  resetDisabled,
  onReset,
}: {
  labelledBy: string;
  texts: string[];
  sizers: string[];
  index: number;
  onChange: (index: number) => void;
  resetLabel: string;
  resetDisabled: boolean;
  onReset: () => void;
}) {
  return (
    <div className="slider-row">
      <input
        type="range"
        className="slider"
        min={0}
        max={texts.length - 1}
        step={1}
        value={index}
        aria-labelledby={labelledBy}
        aria-valuetext={texts[index]}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      <span className="slider-value">
        {texts.map((text, i) => (
          <span key={i} className={i === index ? undefined : "slider-value-hidden"} aria-hidden={i === index ? undefined : true}>
            {text}
          </span>
        ))}
        {sizers.map((text, i) => (
          <span key={`sizer-${i}`} className="slider-value-hidden" aria-hidden>
            {text}
          </span>
        ))}
      </span>
      <button type="button" className="btn btn-sm" disabled={resetDisabled} onClick={onReset}>
        {resetLabel}
      </button>
    </div>
  );
}

// sameSet 判斷兩個清單的成員是否相同, 不計順序.
function sameSet<T>(a: T[], b: T[]): boolean {
  return a.length === b.length && a.every((x) => b.includes(x));
}

// CurveItem 為曲線清單的一項, 依序為勾選框, 色塊與曲線名稱. 每條曲線的顏色固定, 色塊因此不論勾選
// 與否皆為該曲線的顏色, 勾選狀態由勾選框表示.
function CurveItem({
  id,
  name,
  color,
  checked,
  disabled,
  onChange,
}: {
  id: string;
  name: string;
  color: string | null;
  checked: boolean;
  disabled?: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <div className="curves-item">
      <input id={id} type="checkbox" className="check" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className="curves-swatch" style={{ background: `var(${color ?? "--border-strong"})` }} />
      <label htmlFor={id}>{name}</label>
    </div>
  );
}

// CurveGroup 為曲線一項的一組, 佔一個橫列: 左側為小卡的名稱, 右側為橫向排列, 放不下時換行的勾選
// 清單.
function CurveGroup({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <div role="group" aria-labelledby={id} className="curves-group">
      <div id={id} className="curves-group-title">
        {title}
      </div>
      <div className="curves-list">
        {children}
      </div>
    </div>
  );
}

// resetCurves 把四組曲線都恢復為預設值; CPU 小卡上加入的邏輯 CPU 不受影響.
async function resetCurves(): Promise<void> {
  await setSystemCurves(defaultSystemCurves);
  await setCPUCurves(defaultCPUCurves);
  await setMemoryCurves(defaultMemoryCurves);
  await setCurves(defaultCurves);
}

// toggled 回傳把 c 加入 (on 為真, 排在最後, 即依勾選的先後) 或移出 list 後的清單.
function toggled<T>(list: T[], c: T, on: boolean): T[] {
  return on ? [...list.filter((x) => x !== c), c] : list.filter((x) => x !== c);
}

// SettingsPage 為設定頁面, 含外觀, 語言, 容量單位, 每列張數, 讀數長條, 曲線與曲線粗細七項, 選擇後
// 立即生效並記住. 各項依作用範圍由大到小排列; 讀數長條, 曲線與曲線粗細皆只作用於裝置小卡的一部分,
// 讀數位於曲線圖之上, 讀數長條因此排在曲線之前; 曲線決定畫哪些曲線, 曲線粗細決定曲線怎麼畫, 因此
// 排在曲線之後. 曲線一項依裝置小卡的預設順序分為系統, CPU, 主記憶體與 GPU 四組.
// 每列張數與曲線粗細以滑桿調整. 這兩項與曲線一項另有恢復預設值按鍵, 理由為滑桿不易剛好停在預設值,
// 曲線的勾選項目多而記不得預設; 外觀, 容量單位與讀數長條按一下即可選回預設值, 語言沒有預設值,
// 因此不設此按鍵.
export function SettingsPage() {
  const t = useT();
  const appearance = useStore(settingsStore, (s) => s?.appearance) ?? "system";
  const language = useStore(settingsStore, (s) => s?.language) ?? "en";
  const sizeUnits = useSizeUnits();
  const cardsPerRow = useCardsPerRow();
  const readoutBars = useReadoutBars();
  const lineWidth = useLineWidth();
  const labelID = useId();
  const langID = useId();
  const unitsID = useId();
  const cardsID = useId();
  const barsID = useId();
  const curvesID = useId();
  const widthID = useId();
  const curves = useStore(settingsStore, (s) => s?.curves) ?? defaultCurves;
  const hostCurves = useHostCurves();
  const curvesAtDefault =
    sameSet(hostCurves.system, defaultSystemCurves) &&
    sameSet(hostCurves.cpu, defaultCPUCurves) &&
    sameSet(hostCurves.memory, defaultMemoryCurves) &&
    sameSet(curves, defaultCurves);
  // 每列 1 張一定放得下, 不寫 "最多"; 2 張以上在裝置區寬度不足時會減少, 所選張數只是上限.
  const cardsTexts = cardsPerRowSteps.map((n) => (n === 1 ? t("cardsPerRow.one") : t("cardsPerRow.n", { n })));
  const widthTexts = lineWidthSteps.map((w) => t("lineWidth.value", { w: w.toFixed(1) }));
  const sliderSizers = [...cardsTexts, ...widthTexts];
  return (
    <main className="main settings-overlay">
      <div className="toolbar">
        <span className="toolbar-title">{t("page.settings")}</span>
        <button type="button" className="icon-btn side-icon-btn toolbar-close" aria-label={t("settings.close")} title={t("settings.close")} onClick={closeSettings}>
          <CloseIcon size={14} />
        </button>
      </div>
      <div className="content">
        <div className="settings-card">
          <div className="settings-row">
            <div className="settings-text">
              <div id={labelID} className="settings-title">
                {t("settings.appearance")}
              </div>
              <div className="settings-hint">{t("settings.appearanceHint")}</div>
            </div>
            <div role="group" aria-labelledby={labelID} className="segmented">
              {appearances.map((a) => (
                <button key={a} type="button" aria-pressed={appearance === a} onClick={() => void setAppearance(a)}>
                  {t(`appearance.${a}`)}
                </button>
              ))}
            </div>
          </div>
          <div className="settings-row">
            <div className="settings-text">
              <label htmlFor={langID} className="settings-title">
                {t("settings.language")}
              </label>
            </div>
            <select
              id={langID}
              className="select settings-select"
              value={language}
              onChange={(e) => void setLanguage(e.target.value as Language)}
            >
              {languages.map((l) => (
                <option key={l} value={l}>
                  {t(`language.${l}`)}
                </option>
              ))}
            </select>
          </div>
          <div className="settings-row">
            <div className="settings-text">
              <div id={unitsID} className="settings-title">
                {t("settings.sizeUnits")}
              </div>
              <div className="settings-hint">{t("settings.sizeUnitsHint")}</div>
            </div>
            <div role="group" aria-labelledby={unitsID} className="segmented">
              {sizeUnitsList.map((u) => (
                <button key={u} type="button" aria-pressed={sizeUnits === u} onClick={() => void setSizeUnits(u)}>
                  {t(`sizeUnits.${u}`)}
                </button>
              ))}
            </div>
          </div>
          <div className="settings-row slider-item">
            <div className="settings-text">
              <div id={cardsID} className="settings-title">
                {t("settings.cardsPerRow")}
              </div>
              <div className="settings-hint">{t("settings.cardsPerRowHint")}</div>
            </div>
            <Slider
              labelledBy={cardsID}
              texts={cardsTexts}
              sizers={sliderSizers}
              index={Math.max(0, cardsPerRowSteps.indexOf(cardsPerRow))}
              onChange={(i) => void setCardsPerRow(cardsPerRowSteps[i])}
              resetLabel={t("settings.reset")}
              resetDisabled={cardsPerRow === defaultCardsPerRow}
              onReset={() => void setCardsPerRow(defaultCardsPerRow)}
            />
          </div>
          <div className="settings-row">
            <div className="settings-text">
              <div id={barsID} className="settings-title">
                {t("settings.readoutBars")}
              </div>
              <div className="settings-hint">{t("settings.readoutBarsHint")}</div>
            </div>
            <div role="group" aria-labelledby={barsID} className="segmented">
              {[false, true].map((on) => (
                <button key={String(on)} type="button" aria-pressed={readoutBars === on} onClick={() => void setReadoutBars(on)}>
                  {t(on ? "readoutBars.show" : "readoutBars.hide")}
                </button>
              ))}
            </div>
          </div>
          <div className="settings-row top curves-row">
            <div className="settings-text">
              <div id={curvesID} className="settings-title">
                {t("monitor.curves")}
              </div>
              <div className="settings-hint">{t("settings.curvesHint")}</div>
              <div className="curves-reset">
                <button type="button" className="btn btn-sm" disabled={curvesAtDefault} onClick={() => void resetCurves()}>
                  {t("settings.reset")}
                </button>
              </div>
            </div>
            <div role="group" aria-labelledby={curvesID} className="curves-groups">
              <CurveGroup title={t("settings.curvesSystem")}>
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
              <CurveGroup title={t("settings.curvesCpu")}>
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
              <CurveGroup title={t("settings.curvesMemory")}>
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
              <CurveGroup title={t("settings.curvesGpu")}>
                {allCurves.map((c) => {
                  const checked = curves.includes(c);
                  return (
                    <CurveItem
                      key={c}
                      id={`curve-gpu-${c}`}
                      name={t(`curve.${c}`)}
                      color={curveColor[c]}
                      checked={checked}
                      onChange={(on) => void setCurves(toggled<Curve>(curves, c, on))}
                    />
                  );
                })}
              </CurveGroup>
            </div>
          </div>
          <div className="settings-row slider-item">
            <div className="settings-text">
              <div id={widthID} className="settings-title">
                {t("settings.lineWidth")}
              </div>
              <div className="settings-hint">{t("settings.lineWidthHint")}</div>
            </div>
            <Slider
              labelledBy={widthID}
              texts={widthTexts}
              sizers={sliderSizers}
              index={Math.max(0, lineWidthSteps.indexOf(lineWidth))}
              onChange={(i) => void setLineWidth(lineWidthSteps[i])}
              resetLabel={t("settings.reset")}
              resetDisabled={lineWidth === defaultLineWidth}
              onReset={() => void setLineWidth(defaultLineWidth)}
            />
          </div>
        </div>
      </div>
    </main>
  );
}
