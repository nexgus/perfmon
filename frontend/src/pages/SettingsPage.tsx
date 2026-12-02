import { useId } from "react";
import type { Appearance, Curve, Language, SizeUnits } from "../api/types";
import { allCurves, assignCurveColors, curveColor } from "../chart/gpuSeries";
import { useT } from "../i18n";
import { choicesStore, defaultCurves, setAppearance, setCurves, setLanguage, setCardsPerRow, setSizeUnits, settingsStore, useCardsPerRow, useSizeUnits } from "../state/app";
import { useStore } from "../state/store";

const appearances: Appearance[] = ["system", "light", "dark"];
const languages: Language[] = ["en", "zh-TW"];
const sizeUnitsList: SizeUnits[] = ["binary", "decimal"];
const cardsPerRowList: number[] = Array.from({ length: 12 }, (_, i) => i + 1);

// defaultMaxExtra 為尚未取得可選值時的加選曲線上限.
const defaultMaxExtra = 5;

// isExtra 判斷曲線是否為加選曲線, 即使用率與記憶體佔比以外的曲線.
const isExtra = (c: Curve) => c !== "util" && c !== "mem";

// SettingsPage 為設定頁面, 含外觀, 語言, 容量單位, 每列張數與曲線五項, 選擇後立即生效並記住.
export function SettingsPage() {
  const t = useT();
  const appearance = useStore(settingsStore, (s) => s?.appearance) ?? "system";
  const language = useStore(settingsStore, (s) => s?.language) ?? "en";
  const sizeUnits = useSizeUnits();
  const cardsPerRow = useCardsPerRow();
  const labelID = useId();
  const langID = useId();
  const unitsID = useId();
  const cardsID = useId();
  const curvesID = useId();
  const curves = useStore(settingsStore, (s) => s?.curves) ?? defaultCurves;
  const maxExtra = useStore(choicesStore, (c) => c?.max_extra_curves) ?? defaultMaxExtra;
  const extraCount = curves.filter(isExtra).length;
  assignCurveColors(curves);
  const toggleCurve = (c: Curve, on: boolean) => {
    void setCurves(on ? [...curves, c] : curves.filter((x) => x !== c));
  };
  return (
    <main className="main">
      <div className="toolbar">
        <span className="toolbar-title">{t("page.settings")}</span>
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
              <div className="settings-hint">{t("settings.languageHint")}</div>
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
          <div className="settings-row">
            <div className="settings-text">
              <label htmlFor={cardsID} className="settings-title">
                {t("settings.cardsPerRow")}
              </label>
              <div className="settings-hint">{t("settings.cardsPerRowHint")}</div>
            </div>
            <select
              id={cardsID}
              className="select settings-select"
              value={cardsPerRow}
              onChange={(e) => void setCardsPerRow(Number(e.target.value))}
            >
              <option value={0}>{t("cardsPerRow.auto")}</option>
              {cardsPerRowList.map((n) => (
                <option key={n} value={n}>
                  {t("cardsPerRow.n", { n })}
                </option>
              ))}
            </select>
          </div>
          <div className="settings-row top">
            <div className="settings-text">
              <div id={curvesID} className="settings-title">
                {t("monitor.curves")}
              </div>
              <div className="settings-hint">{t("settings.curvesHint")}</div>
            </div>
            <div role="group" aria-labelledby={curvesID} className="curves-list">
              {allCurves.map((c) => {
                const checked = curves.includes(c);
                const id = `curve-${c}`;
                return (
                  <div key={c} className="curves-item">
                    <input
                      id={id}
                      type="checkbox"
                      className="check"
                      checked={checked}
                      disabled={!checked && isExtra(c) && extraCount >= maxExtra}
                      onChange={(e) => toggleCurve(c, e.target.checked)}
                    />
                    <span className="curves-swatch" style={{ background: checked ? `var(${curveColor(c) ?? "--text-3"})` : "transparent" }} />
                    <label htmlFor={id}>{t(`curve.${c}`)}</label>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </main>
  );
}
