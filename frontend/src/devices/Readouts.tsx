// 裝置小卡的讀數: 實體 CPU, 記憶體與 GPU 各一種. 監看畫面與歷史畫面共用.
import { memo, useState, type MouseEvent } from "react";
import type { CPU, CPUReading, Device, LiveGPU, MemoryReading, SizeUnits } from "../api/types";
import { FloatTip } from "../components/FloatTip";
import { memGiga, memGigaKey } from "../format";
import { useT, type Translator } from "../i18n";
import { useSizeUnits } from "../state/app";
import { rangeText, type LogicalPick } from "./model";

export function Bar({ pct, color, thin }: { pct: number; color: string; thin?: boolean }) {
  return (
    <div className={thin ? "bar bar-thin" : "bar"}>
      <div className="bar-fill" style={{ width: `${Math.max(0, Math.min(100, pct))}%`, background: `var(${color})` }} />
    </div>
  );
}

function Value({ text, big }: { text: string | null; big?: boolean }) {
  const t = useT();
  return <span className={`${big ? "readout-big" : "readout-value"}${text === null ? " na" : ""}`}>{text ?? t("value.na")}</span>;
}

// memText 回傳 "已使用量 / 總量" 的文字, 單位依容量單位設定; 取不到總量時只有已使用量.
function memText(used: number | null, total: number | null | undefined, units: SizeUnits, t: Translator): string | null {
  if (used === null) {
    return null;
  }
  const key = memGigaKey(units);
  if (!total) {
    return t(key, { value: memGiga(used, units) });
  }
  return t("value.pair", { used: memGiga(used, units), total: t(key, { value: memGiga(total, units) }) });
}

const v = (x: number | null | undefined) => (x === null || x === undefined ? null : x);

// PercentLine 為一列橫條讀數: 標籤與數值在上, 橫條在下, 數值位於橫條右端的正上方.
function PercentLine({ label, pct, color }: { label: string; pct: number | null; color: string }) {
  const t = useT();
  return (
    <div className="readout-main">
      <div className="readout-line">
        <span className="readout-label">{label}</span>
        <Value big text={pct === null ? null : t("unit.percent", { value: pct })} />
      </div>
      <Bar pct={pct ?? 0} color={color} />
    </div>
  );
}

// UsageLine 為記憶體類的橫條讀數: 用量以次要文字色顯示, 佔比與其他百分比上下對齊; 取不到
// 佔比時不顯示佔比.
function UsageLine({ label, text, pct, color }: { label: string; text: string | null; pct: number | null; color: string }) {
  const t = useT();
  return (
    <div className="readout-main">
      <div className="readout-line">
        <span className="readout-label">{label}</span>
        <span className="readout-group">
          <Value big text={text} />
          {pct !== null && <span className="readout-big">{t("unit.percent", { value: pct })}</span>}
        </span>
      </div>
      <Bar pct={pct ?? 0} color={color} />
    </div>
  );
}

// GpuReadouts 為 GPU 小卡的讀數. gpu 為 undefined 時 (尚無取樣) 全部顯示 N/A.
export const GpuReadouts = memo(function GpuReadouts({ device, gpu }: { device: Device; gpu: LiveGPU | undefined }) {
  const t = useT();
  const units = useSizeUnits();
  const used = v(gpu?.mem_used);
  const total = device.mem_total;
  // 記憶體佔比, 取不到已使用量或總量時為 null, 此時不顯示百分比.
  const memPct = used !== null && total ? Math.round((used / total) * 100) : null;
  const temp = v(gpu?.temp);
  const fan = v(gpu?.fan);
  const power = v(gpu?.power_w);
  const powerText =
    power === null
      ? null
      : device.power_max_w
        ? t("value.pair", { used: power, total: t("unit.watt", { value: device.power_max_w }) })
        : t("unit.watt", { value: power });
  const small: [string, string | null][] = [
    [t("readout.temp"), temp === null ? null : t("unit.celsius", { value: temp })],
    [t("readout.fan"), fan === null ? null : t("unit.percent", { value: fan })],
    [t("readout.power"), powerText],
  ];
  // GPM 指標的橫條只列於支援 GPM 的 GPU.
  const gpmBars: [string, number | null | undefined, string][] = device.gpm
    ? [
        [t("readout.smUtil"), gpu?.sm_util, "--curve-sm-util"],
        [t("readout.smOcc"), gpu?.sm_occupancy, "--curve-sm-occ"],
        [t("readout.tensor"), gpu?.tensor_util, "--curve-tensor"],
      ]
    : [];
  return (
    <>
      <PercentLine label={t("readout.util")} pct={v(gpu?.util)} color="--curve-util" />
      {gpmBars.map(([label, raw, color]) => (
        <PercentLine key={label} label={label} pct={v(raw)} color={color} />
      ))}
      <UsageLine label={t("readout.mem")} text={memText(used, total, units, t)} pct={memPct} color="--curve-mem" />
      <div className="readout-grid">
        {small.map(([label, text]) => (
          <div key={label} className="readout-cell">
            <span className="readout-label">{label}</span>
            <Value text={text} />
          </div>
        ))}
      </div>
    </>
  );
});

// loadText 回傳 1, 5, 15 分鐘的平均負載, 取一位小數, 以 " / " 分隔; 三者皆取不到時為 null.
export function loadText(load: (number | null)[] | null | undefined, t: Translator): string | null {
  if (!load || load.every((x) => x === null)) {
    return null;
  }
  return load.map((x) => (x === null ? t("value.na") : x.toFixed(1))).join(" / ");
}

// ramPercent 回傳記憶體讀數的 RAM 佔比; 後端未附佔比時由用量與總量算出.
export function ramPercent(m: MemoryReading | undefined): number | null {
  if (!m) {
    return null;
  }
  if (m.percent !== undefined) {
    return m.percent;
  }
  return m.used !== null && m.total ? Math.round((m.used / m.total) * 100) : null;
}

function swapPercent(m: MemoryReading): number | null {
  if (m.swap_percent !== undefined) {
    return m.swap_percent;
  }
  return m.swap_used !== null && m.swap_total ? Math.round((m.swap_used / m.swap_total) * 100) : null;
}

// MemReadouts 為記憶體小卡的讀數: RAM, SWAP 與 LOAD AVG. swap 總量為 0 時 SWAP 一列以
// "No swap" 取代數值, 不畫橫條.
export const MemReadouts = memo(function MemReadouts({ memory, load }: { memory: MemoryReading | undefined; load: (number | null)[] | undefined }) {
  const t = useT();
  const units = useSizeUnits();
  const m = memory;
  return (
    <>
      <UsageLine
        label={t("readout.ram")}
        text={m ? memText(v(m.used), m.total, units, t) : null}
        pct={ramPercent(m)}
        color="--curve-mem"
      />
      {m && m.swap_total === 0 ? (
        <div className="readout-main">
          <div className="readout-line">
            <span className="readout-label">{t("readout.swap")}</span>
            <span className="readout-value na">{t("readout.noSwap")}</span>
          </div>
        </div>
      ) : (
        <UsageLine
          label={t("readout.swap")}
          text={m ? memText(v(m.swap_used), m.swap_total, units, t) : null}
          pct={m ? swapPercent(m) : null}
          color="--curve-mem"
        />
      )}
      <div className="readout-line">
        <span className="readout-label">{t("readout.loadAvg")}</span>
        <Value big text={loadText(load, t)} />
      </div>
    </>
  );
});

// cellColor 回傳邏輯 CPU 小格的填色: 0% 為 --grid, 100% 為 --curve-util, 其間依使用率混合;
// 沒有數值時不填色.
function cellColor(pct: number | null): string | undefined {
  if (pct === null) {
    return undefined;
  }
  const p = Math.max(0, Math.min(100, pct));
  return `color-mix(in srgb, var(--curve-util) ${p}%, var(--grid))`;
}

interface Hover {
  id: number;
  x: number;
  y: number;
}

export interface CpuReadoutsProps {
  cpu: CPU;
  reading: CPUReading | undefined;
  // picks 為已加入曲線圖的邏輯 CPU, max 為至多可加入的數目. onToggle 點選小格時呼叫.
  picks: LogicalPick[];
  max: number;
  onToggle: (id: number) => void;
}

// CpuReadouts 為 CPU 小卡的讀數: UTIL 與邏輯 CPU 小格. 小格依全域編號排列, 有核心類型時
// 分為效能核心與節能核心兩段, 每段之上為標籤列, 第一個標籤列的右端為色階圖例. 滑鼠停在小格
// 上時顯示自行繪製的提示框, 內容隨每次取樣更新; 點選小格加入或移除該邏輯 CPU 的曲線.
export const CpuReadouts = memo(function CpuReadouts({ cpu, reading, picks, max, onToggle }: CpuReadoutsProps) {
  const t = useT();
  const [hover, setHover] = useState<Hover | null>(null);
  const values = new Map<number, number | null>();
  cpu.logical_cpus.forEach((id, k) => values.set(id, v(reading?.logical[k])));
  const pCores = cpu.p_cores ?? [];
  const eCores = cpu.e_cores ?? [];
  const typed = pCores.length > 0 || eCores.length > 0;
  const sections: { label: string; ids: number[] }[] = typed
    ? [
        { label: t("readout.pCores"), ids: [...pCores].sort((a, b) => a - b) },
        { label: t("readout.eCores"), ids: [...eCores].sort((a, b) => a - b) },
      ].filter((s) => s.ids.length > 0)
    : [{ label: t("readout.logicalCpus"), ids: [...cpu.logical_cpus].sort((a, b) => a - b) }];
  const pickOf = (id: number) => picks.find((p) => p.id === id);
  const full = picks.length >= max;

  const onMove = (e: MouseEvent<HTMLElement>) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-lcpu]");
    if (!el) {
      setHover(null);
      return;
    }
    const id = Number(el.dataset.lcpu);
    setHover((h) => (h && h.id === id && h.x === e.clientX && h.y === e.clientY ? h : { id, x: e.clientX, y: e.clientY }));
  };

  let tip = null;
  if (hover && values.has(hover.id)) {
    const pct = values.get(hover.id) ?? null;
    const value = pct === null ? t("value.na") : t("unit.percent", { value: pct });
    const core = pCores.includes(hover.id) ? t("logical.pCore") : eCores.includes(hover.id) ? t("logical.eCore") : null;
    tip = (
      <FloatTip x={hover.x} y={hover.y}>
        <div>{core ? t("logical.tipCore", { id: hover.id, core, value }) : t("logical.tip", { id: hover.id, value })}</div>
        {full && !pickOf(hover.id) && <div className="chart-tip-hint">{t("logical.limit", { max })}</div>}
      </FloatTip>
    );
  }

  return (
    <>
      <PercentLine label={t("readout.util")} pct={v(reading?.util)} color="--curve-util" />
      <div className="lcpu-area" onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
        {sections.map((s, i) => (
          <div key={s.label} className="lcpu-section">
            <div className="lcpu-head">
              <span className="readout-label">
                {s.label} <span className="lcpu-range">{rangeText(s.ids)}</span>
              </span>
              {i === 0 && (
                <span className="lcpu-scale" aria-hidden="true">
                  <span>{t("logical.scaleMin")}</span>
                  <span className="lcpu-scale-bar" />
                  <span>{t("logical.scaleMax")}</span>
                </span>
              )}
            </div>
            <div className="lcpu-grid">
              {s.ids.map((id) => {
                const pct = values.get(id) ?? null;
                const pick = pickOf(id);
                return (
                  <button
                    key={id}
                    type="button"
                    data-lcpu={id}
                    className={`lcpu${pct === null ? " na" : ""}${pick ? " on" : ""}`}
                    style={{ background: cellColor(pct), ...(pick ? { boxShadow: `0 0 0 2px var(${pick.color})` } : {}) }}
                    aria-label={t("logical.tip", { id, value: pct === null ? t("value.na") : t("unit.percent", { value: pct }) })}
                    aria-pressed={!!pick}
                    onClick={() => onToggle(id)}
                  />
                );
              })}
            </div>
          </div>
        ))}
      </div>
      {tip}
    </>
  );
});
