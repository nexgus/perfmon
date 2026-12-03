// 裝置小卡的讀數: 系統, 實體 CPU, 記憶體與 GPU 各一種. 監看畫面與歷史畫面共用.
import { memo, useState, type MouseEvent } from "react";
import type { CPU, CPUReading, Curve, Device, LiveGPU, MemoryReading, SizeUnits, SystemReading } from "../api/types";
import { curveColor } from "../chart/gpuSeries";
import { cpuCurveColor, memoryCurveColor, systemCurveColor } from "../chart/hostSeries";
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

// SegmentBar 為依序以多段上色的橫條, 每段的 pct 為佔整條長度的百分比, 其餘為未使用.
function SegmentBar({ segments }: { segments: { pct: number; color: string }[] }) {
  let left = 100;
  return (
    <div className="bar">
      {segments.map((s) => {
        const w = Math.max(0, Math.min(left, s.pct));
        left -= w;
        return <div key={s.color} className="bar-fill" style={{ width: `${w}%`, background: `var(${s.color})` }} />;
      })}
    </div>
  );
}

function Value({ text, na }: { text: string | null; na?: boolean }) {
  const t = useT();
  return <span className={`readout-big${text === null || na ? " na" : ""}`}>{text ?? t("value.na")}</span>;
}

// Label 為讀數的標籤. swatch 為曲線顏色的 CSS 變數名稱, 提供時標籤前顯示該色的色塊, 表示此
// 讀數為該曲線的讀數 (該裝置能畫成曲線者一律提供, 與是否勾選該曲線無關); 讀數因此兼作曲線圖的圖例.
// curve 為該曲線的 key (見 chart/gpuSeries.ts 與 chart/hostSeries.ts), 與 swatch 一併提供, 以
// data-curve 標示, 供裝置小卡於滑鼠移到標籤上時凸顯該曲線.
function Label({ text, swatch, curve }: { text: string; swatch?: string | null; curve?: string }) {
  return (
    <span className="readout-label" data-curve={curve}>
      {swatch && <span className="readout-swatch" style={{ background: `var(${swatch})` }} />}
      {text}
    </span>
  );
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

// 讀數由上而下逐項排列 (見 .dev-readouts). 有橫條的讀數佔兩行, 上一行左側為標籤, 右側為數值,
// 下一行為佔滿寬度的橫條; 數值的長短因此不影響橫條的長度.

// Meter 為一項橫條讀數. usage 提供時為記憶體類的讀數: 數值依序為用量與佔比, 用量以次要文字色
// 顯示; 取不到佔比時只顯示用量. 未提供 usage 時為百分比讀數. segments 提供時橫條依序分段上色,
// 否則以 color 單色. swatch 與 curve 的意義同 Label.
function Meter({
  label,
  swatch,
  curve,
  pct,
  color,
  usage,
  segments,
}: {
  label: string;
  swatch?: string | null;
  curve?: string;
  pct: number | null;
  color: string;
  usage?: { text: string | null };
  segments?: { pct: number; color: string }[];
}) {
  const t = useT();
  const pctText = pct === null ? null : t("unit.percent", { value: pct });
  let value;
  if (usage && pct === null) {
    value = <Value text={usage.text} />;
  } else if (usage && usage.text !== null) {
    value = (
      <>
        <span className="readout-sub">{usage.text}</span>
        <Value text={pctText} />
      </>
    );
  } else {
    value = <Value text={pctText} />;
  }
  return (
    <div className="meter">
      <div className="meter-head">
        <Label text={label} swatch={swatch} curve={curve} />
        <span className="meter-value">{value}</span>
      </div>
      {segments ? <SegmentBar segments={segments} /> : <Bar pct={pct ?? 0} color={color} />}
    </div>
  );
}

// TextLine 為沒有橫條的一行讀數, 標籤靠左, 數值靠右. swatch 與 curve 的意義同 Label.
function TextLine({
  label,
  text,
  na,
  swatch,
  curve,
}: {
  label: string;
  text: string | null;
  na?: boolean;
  swatch?: string | null;
  curve?: string;
}) {
  return (
    <div className="readout-line">
      <Label text={label} swatch={swatch} curve={curve} />
      <Value text={text} na={na} />
    </div>
  );
}

// GpuReadouts 為 GPU 小卡的讀數, 由上而下為使用率類, MEM, 以及 TEMP, FAN, POWER, CLK 並列的一行.
// gpu 為 undefined 時 (尚無取樣) 全部顯示 N/A. 能畫成曲線的讀數,
// 標籤前一律顯示該曲線固定顏色的色塊, 橫條亦為該顏色, 與是否勾選該曲線無關; 取不到記憶體總量時
// MEM 不畫成曲線, 不顯示色塊.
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
  const clock = v(gpu?.clock_gpu);
  const powerText =
    power === null
      ? null
      : device.power_max_w
        ? t("value.pair", { used: power, total: t("unit.watt", { value: device.power_max_w }) })
        : t("unit.watt", { value: power });
  const sw = (c: Curve) => curveColor[c];
  const small: [string, string | null, Curve][] = [
    [t("readout.temp"), temp === null ? null : t("unit.celsius", { value: temp }), "temp"],
    [t("readout.fan"), fan === null ? null : t("unit.percent", { value: fan }), "fan"],
    [t("readout.power"), powerText, "power"],
    [t("readout.clock"), clock === null ? null : t("unit.mhz", { value: clock }), "clock_gpu"],
  ];
  const util = <Meter label={t("readout.util")} swatch={sw("util")} curve="util" pct={v(gpu?.util)} color={curveColor.util} />;
  const memLine = memText(used, total, units, t);
  // 使用率類的讀數: 支援 GPM 的 GPU 為 UTIL 與三項 GPM 指標, 排成兩行兩欄; 不支援 GPM 的 GPU
  // 只有 UTIL, 佔滿一行.
  return (
    <>
      {device.gpm ? (
        <div className="meter-pairs">
          {util}
          <Meter label={t("readout.smUtil")} swatch={sw("sm_util")} curve="sm_util" pct={v(gpu?.sm_util)} color={curveColor.sm_util} />
          <Meter
            label={t("readout.smOcc")}
            swatch={sw("sm_occupancy")}
            curve="sm_occupancy"
            pct={v(gpu?.sm_occupancy)}
            color={curveColor.sm_occupancy}
          />
          <Meter
            label={t("readout.tensor")}
            swatch={sw("tensor_util")}
            curve="tensor_util"
            pct={v(gpu?.tensor_util)}
            color={curveColor.tensor_util}
          />
        </div>
      ) : (
        util
      )}
      {total ? (
        <Meter label={t("readout.mem")} swatch={sw("mem")} curve="mem" pct={memPct} color={curveColor.mem} usage={{ text: memLine }} />
      ) : (
        <TextLine label={t("readout.mem")} text={memLine} />
      )}
      <div className="readout-small">
        {small.map(([label, text, c]) => (
          <span key={label} className="readout-cell">
            <Label text={label} swatch={sw(c)} curve={c} />
            <Value text={text} />
          </span>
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

// uptimeText 回傳開機時間的 "時:分:秒", 分與秒固定兩位, 小時不設上限, 秒數取整 (無條件捨去);
// 取不到時為 null.
export function uptimeText(sec: number | null | undefined): string | null {
  if (sec === null || sec === undefined) {
    return null;
  }
  const n = Math.floor(sec);
  const two = (x: number) => String(x).padStart(2, "0");
  return `${Math.floor(n / 3600)}:${two(Math.floor(n / 60) % 60)}:${two(n % 60)}`;
}

// SysReadouts 為系統小卡的讀數: CPU PRESSURE, I/O PRESSURE, MEM PRESSURE 三條橫條, LOAD AVG
// 一行, 以及 UPTIME 與 TASKS 並列的一行. system 為 undefined 時 (尚無取樣) 全部顯示 N/A.
// 五項讀數皆能畫成曲線, 標籤前一律顯示該曲線固定顏色的色塊.
export const SysReadouts = memo(function SysReadouts({ system, load }: { system: SystemReading | undefined; load: (number | null)[] | undefined }) {
  const t = useT();
  const c = systemCurveColor;
  const sw = (key: keyof typeof systemCurveColor) => c[key];
  const tasks = v(system?.tasks);
  return (
    <>
      <Meter label={t("readout.pressureCpu")} swatch={sw("pressure_cpu")} curve="pressure_cpu" pct={v(system?.pressure_cpu)} color={c.pressure_cpu} />
      <Meter label={t("readout.pressureIo")} swatch={sw("pressure_io")} curve="pressure_io" pct={v(system?.pressure_io)} color={c.pressure_io} />
      <Meter
        label={t("readout.pressureMemory")}
        swatch={sw("pressure_memory")}
        curve="pressure_memory"
        pct={v(system?.pressure_memory)}
        color={c.pressure_memory}
      />
      <TextLine label={t("readout.loadAvg")} text={loadText(load, t)} swatch={sw("load")} curve="load" />
      <div className="readout-small">
        <span className="readout-cell">
          <Label text={t("readout.uptime")} />
          <Value text={uptimeText(system?.uptime)} />
        </span>
        <span className="readout-cell">
          <Label text={t("readout.tasks")} swatch={sw("tasks")} curve="tasks" />
          <Value text={tasks === null ? null : String(tasks)} />
        </span>
      </div>
    </>
  );
});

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

// ramParts 為 RAM 橫條與 RAM 分項的五段, 依序為 used, shared, compressed, buffers 與 cache;
// color 為各段的顏色, label 為分項名稱的文字鍵.
const ramParts = [
  { key: "used", color: "--curve-2", label: "readout.memUsed" },
  { key: "shared", color: "--curve-3", label: "readout.memShared" },
  { key: "compressed", color: "--curve-4", label: "readout.memCompressed" },
  { key: "buffers", color: "--curve-5", label: "readout.memBuffers" },
  { key: "cache", color: "--curve-6", label: "readout.memCache" },
] as const;

// ramBreakdown 回傳 RAM 五段的用量 (位元組), 依 ramParts 的順序; used 段為已使用量減去 shared
// 與 compressed. 沒有分項的資料 (任一項為 null 或缺少) 或取不到已使用量時回傳 null.
function ramBreakdown(m: MemoryReading | undefined): number[] | null {
  if (!m || m.used === null) {
    return null;
  }
  const { shared, compressed, buffers, cache } = m;
  if (shared == null || compressed == null || buffers == null || cache == null) {
    return null;
  }
  return [Math.max(0, m.used - shared - compressed), shared, compressed, buffers, cache];
}

// RamParts 為 RAM 分項: 依 RAM 橫條的順序列出各段的色塊, 名稱與用量, 單位只寫於行末;
// compressed 為 0 時不列. 寬度不足時換行.
function RamParts({ parts, units }: { parts: number[]; units: SizeUnits }) {
  const t = useT();
  const items = ramParts.map((p, i) => ({ ...p, bytes: parts[i] })).filter((p) => p.key !== "compressed" || p.bytes > 0);
  return (
    <div className="ram-parts">
      {items.map((p, i) => {
        const num = memGiga(p.bytes, units);
        return (
          <span key={p.key} className="ram-part">
            <span className="ram-swatch" style={{ background: `var(${p.color})` }} />
            <span className="ram-part-name">{t(p.label)}</span>
            <span className="ram-part-value">{i === items.length - 1 ? t(memGigaKey(units), { value: num }) : num}</span>
          </span>
        );
      })}
    </div>
  );
}

// MemReadouts 為主記憶體小卡的讀數: RAM, RAM 分項與 SWAP. RAM 橫條有分項的資料時
// 依 used, shared, compressed, buffers, cache 五段上色, 其下一行為 RAM 分項; 沒有分項的資料時
// 以 used 段的顏色單色顯示, 不顯示 RAM 分項. swap 總量為 0 時 SWAP 一行以 "No swap" 取代數值,
// 不畫橫條, 也不顯示色塊. RAM 與 SWAP 的標籤前一律顯示該曲線固定顏色的色塊.
export const MemReadouts = memo(function MemReadouts({ memory }: { memory: MemoryReading | undefined }) {
  const t = useT();
  const units = useSizeUnits();
  const m = memory;
  const parts = ramBreakdown(m);
  const total = m?.total;
  const segments =
    parts && total ? parts.map((bytes, i) => ({ pct: (bytes / total) * 100, color: ramParts[i].color })) : undefined;
  return (
    <>
      <Meter
        label={t("readout.ram")}
        swatch={memoryCurveColor.ram}
        curve="ram"
        usage={{ text: m ? memText(v(m.used), m.total, units, t) : null }}
        pct={ramPercent(m)}
        color="--curve-2"
        segments={segments}
      />
      {parts && <RamParts parts={parts} units={units} />}
      {m && m.swap_total === 0 ? (
        <TextLine label={t("readout.swap")} text={t("readout.noSwap")} na />
      ) : (
        <Meter
          label={t("readout.swap")}
          swatch={memoryCurveColor.swap}
          curve="swap"
          usage={{ text: m ? memText(v(m.swap_used), m.swap_total, units, t) : null }}
          pct={m ? swapPercent(m) : null}
          color={memoryCurveColor.swap}
        />
      )}
    </>
  );
});

// cellColor 回傳邏輯 CPU 小格的填色: 0% 為 --grid, 100% 為 --curve-1, 其間依使用率混合;
// 沒有數值時不填色.
function cellColor(pct: number | null): string | undefined {
  if (pct === null) {
    return undefined;
  }
  const p = Math.max(0, Math.min(100, pct));
  return `color-mix(in srgb, var(--curve-1) ${p}%, var(--grid))`;
}

interface Hover {
  id: number;
  x: number;
  y: number;
}

export interface CpuReadoutsProps {
  cpu: CPU;
  reading: CPUReading | undefined;
  // picks 為畫在曲線圖上的邏輯 CPU, max 為邏輯 CPU 上限. onToggle 點選小格時呼叫.
  picks: LogicalPick[];
  max: number;
  onToggle: (id: number) => void;
}

// CpuReadouts 為 CPU 小卡的讀數: UTIL, TEMP 與 CLK 並列的一行, 以及邏輯 CPU 小格; TEMP 只於該實體 CPU
// 有溫度來源時列出, 寫法與 GPU 小卡的 TEMP 相同, 沒有溫度來源時該行只有 CLK. 小格依全域編號排列, 有核心類型時
// 分為效能核心與節能核心兩段, 每段之上為標籤列. 滑鼠停在小格上時顯示自行繪製的提示框, 內容
// 隨每次取樣更新; 點選小格加入或移除該邏輯 CPU 的曲線.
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
  const temp = v(reading?.temp);
  const clock = v(reading?.clock);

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
      <Meter label={t("readout.util")} swatch={cpuCurveColor.util} curve="util" pct={v(reading?.util)} color={cpuCurveColor.util} />
      <div className="readout-small">
        {cpu.temp && (
          <span className="readout-cell">
            <Label text={t("readout.temp")} swatch={cpuCurveColor.temp} curve="temp" />
            <Value text={temp === null ? null : t("unit.celsius", { value: temp })} />
          </span>
        )}
        <span className="readout-cell">
          <Label text={t("readout.clock")} swatch={cpuCurveColor.clock} curve="clock" />
          <Value text={clock === null ? null : t("unit.mhz", { value: clock })} />
        </span>
      </div>
      <div className="lcpu-area" onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
        {sections.map((s) => (
          <div key={s.label} className="lcpu-section">
            <div className="lcpu-head">
              <span className="readout-label">
                {s.label} <span className="lcpu-range">{rangeText(s.ids)}</span>
              </span>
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
