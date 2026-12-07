import { useEffect, useId } from "react";
import type { Appearance, ExportImage, Language, SizeUnits } from "../api/types";
import { CloseIcon } from "../components/Icons";
import { useT } from "../i18n";
import {
  closeSettings,
  defaultCardsPerRow,
  defaultLineWidth,
  lineWidthStep,
  maxLineWidth,
  minLineWidth,
  setAppearance,
  setLanguage,
  setCardsPerRow,
  setReadoutBars,
  setLineWidth,
  setExportImage,
  setSizeUnits,
  settingsStore,
  useCardsPerRow,
  useExportImage,
  useReadoutBars,
  useLineWidth,
  useSizeUnits,
} from "../state/app";
import { useStore } from "../state/store";

const appearances: Appearance[] = ["system", "light", "dark"];
const languages: Language[] = ["en", "zh-TW"];
const sizeUnitsList: SizeUnits[] = ["binary", "decimal"];
// 匯出圖片的五個勾選框, 由上而下的順序; 前四項決定圖片頂端標題列的內容.
const exportChoices: { key: keyof ExportImage; label: "settings.exportHost" | "settings.exportAddress" | "settings.exportTimeRange" | "settings.exportDescription" | "settings.exportReadouts" }[] = [
  { key: "host", label: "settings.exportHost" },
  { key: "address", label: "settings.exportAddress" },
  { key: "time_range", label: "settings.exportTimeRange" },
  { key: "description", label: "settings.exportDescription" },
  { key: "readouts", label: "settings.exportReadouts" },
];
// 每列張數滑桿由左至右的值.
const cardsPerRowSteps: number[] = [1, 2, 3, 4, 5, 6];
// 曲線粗細滑桿由左至右的值.
const lineWidthSteps: number[] = Array.from(
  { length: Math.round((maxLineWidth - minLineWidth) / lineWidthStep) + 1 },
  (_, i) => minLineWidth + i * lineWidthStep,
);

// Slider 為離散的滑桿, 長度隨面板寬度伸縮, 右側緊接目前選擇的文字, 再其後為恢復預設值按鍵. 文字區
// 的寬度取 sizers (本面板所有滑桿的選項文字) 中最長者, 選擇改變時其後的按鍵不移動, 各滑桿的恢復預設值
// 按鍵也因此上下對齊. 拖動時每跨過一格即呼叫 onChange.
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

// SettingsPage 為設定面板, 寬 400 像素, 位於主區域右側, 由頂端延伸到底部, 疊在底層的畫面之上.
// 含外觀, 語言, 容量單位, 每列張數, 讀數長條, 曲線粗細與匯出圖片七項, 選擇後立即生效並記住; 每項的標題與說明
// 在上, 選項在下. 底層的畫面照常操作, 調整每列張數等設定時即可看到實際結果. 按 Esc 關閉面板, 但曲線圖
// 選取時段時 (該處已 preventDefault), 拖曳小卡時與有對話框開啟時不關閉; 其餘依 Esc 關閉一層的處理
// (清除固定時刻, 關閉裝置清單與曲線清單) 在面板開啟時皆讓位, 面板關閉後再按 Esc 才輪到它們. 各項依作用範圍由大到小排列; 讀數長條與曲線粗細皆只作用於裝置小卡的一部分,
// 讀數位於曲線圖之上, 讀數長條因此排在曲線粗細之前; 匯出圖片只作用於匯出的圖片, 範圍最小, 排在最後. 曲線的勾選位於監看畫面與歷史畫面工具列的曲線按鍵.
// 每列張數與曲線粗細以滑桿調整, 另有恢復預設值按鍵, 理由為滑桿不易剛好停在預設值; 外觀, 容量單位與
// 讀數長條按一下即可選回預設值, 語言沒有預設值, 因此不設此按鍵.
export function SettingsPage() {
  const t = useT();
  const appearance = useStore(settingsStore, (s) => s?.appearance) ?? "system";
  const language = useStore(settingsStore, (s) => s?.language) ?? "en";
  const sizeUnits = useSizeUnits();
  const cardsPerRow = useCardsPerRow();
  const readoutBars = useReadoutBars();
  const lineWidth = useLineWidth();
  const exportImage = useExportImage();
  const labelID = useId();
  const langID = useId();
  const unitsID = useId();
  const cardsID = useId();
  const barsID = useId();
  const widthID = useId();
  const exportID = useId();
  // 每列 1 張一定放得下, 不寫 "最多"; 2 張以上在裝置區寬度不足時會減少, 所選張數只是上限.
  const cardsTexts = cardsPerRowSteps.map((n) => (n === 1 ? t("cardsPerRow.one") : t("cardsPerRow.n", { n })));
  const widthTexts = lineWidthSteps.map((w) => t("lineWidth.value", { w: w.toFixed(1) }));
  const sliderSizers = [...cardsTexts, ...widthTexts];

  // 以冒泡階段監聽, 使擷取階段已處理 Esc 的曲線圖選取與小卡拖曳先行取消並 preventDefault. 關閉面板後
  // 以 stopImmediatePropagation 使其餘監聽者看不到這次 Esc, 一次 Esc 因此只關閉一層.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || document.querySelector('[role="dialog"][aria-modal="true"]')) {
        return;
      }
      e.preventDefault();
      e.stopImmediatePropagation();
      closeSettings();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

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
          <div className="settings-row">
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
          <div className="settings-row">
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
          <div className="settings-row">
            <div className="settings-text">
              <div id={exportID} className="settings-title">
                {t("settings.exportImage")}
              </div>
              <div className="settings-hint">{t("settings.exportImageHint")}</div>
            </div>
            <div role="group" aria-labelledby={exportID} className="settings-checks">
              {exportChoices.map((c) => (
                <label key={c.key} className="check-row">
                  <input
                    type="checkbox"
                    className="check"
                    checked={exportImage[c.key]}
                    onChange={(e) => void setExportImage({ ...exportImage, [c.key]: e.target.checked })}
                  />
                  {t(c.label)}
                </label>
              ))}
            </div>
          </div>
        </div>
      </div>
    </main>
  );
}
