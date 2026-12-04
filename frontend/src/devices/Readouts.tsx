// 裝置小卡的讀數: 系統, 實體 CPU, 記憶體與 GPU 各一種. 監看畫面與歷史畫面共用.
import { Fragment, createContext, memo, useCallback, useContext, useRef, useState, type MouseEvent, type ReactNode } from "react";
import type { CPU, CPUReading, Device, LiveGPU, MemoryReading, SizeUnits, SystemReading } from "../api/types";
import { curveColor } from "../chart/gpuSeries";
import { cpuCurveColor, memoryCurveColor, systemCurveColor } from "../chart/hostSeries";
import { FloatTip } from "../components/FloatTip";
import { memGiga, memGigaKey } from "../format";
import { useT, type MessageKey, type Params, type Translator } from "../i18n";
import { useReadoutBars, useSizeUnits } from "../state/app";
import { rangeText, type LogicalPick } from "./model";

// Bar 為精簡小卡的細橫條, 以 color 單色填滿 pct.
export function Bar({ pct, color, thin }: { pct: number; color: string; thin?: boolean }) {
  return (
    <div className={thin ? "bar bar-thin" : "bar"}>
      <div className="bar-fill" style={{ width: `${Math.max(0, Math.min(100, pct))}%`, background: `var(${color})` }} />
    </div>
  );
}

// textCh 回傳文字以等寬字型顯示的寬度, 單位為 ch; 全形字元以 2 計. 讀數的數值皆以等寬字型顯示.
function textCh(s: string | null | undefined): number {
  let n = 0;
  for (const c of s ?? "") {
    n += (c.codePointAt(0) ?? 0) >= 0x2e80 ? 2 : 1;
  }
  return n;
}

// Keep 以 key 區分各數值, 記住其出現過的最大寬度 (ch), 見 useKeep.
type Keep = (key: string, ...widths: number[]) => number;

// KeepContext 為所在讀數區的 Keep, 供 Value 與 RamParts 取用; 讀數區以外 (標題列的開機時間) 為 null,
// 數值不保留寬度.
const KeepContext = createContext<Keep | null>(null);

// useKeep 回傳讀數區的 Keep: keep(key, ...widths) 以 widths 更新 key 的寬度並回傳之, 只增不減.
// 記住的寬度隨元件掛載而重新開始 (切換主機, 重新連線, 開啟另一個記錄檔時); 語言或容量單位改變時
// 數值的寫法隨之改變, 亦重新開始.
function useKeep(lang: string, units?: SizeUnits): Keep {
  const token = `${lang}|${units ?? ""}`;
  const ref = useRef<{ token: string; map: Map<string, number> } | null>(null);
  if (!ref.current || ref.current.token !== token) {
    ref.current = { token, map: new Map() };
  }
  const map = ref.current.map;
  return useCallback(
    (key: string, ...widths: number[]) => {
      const w = Math.max(map.get(key) ?? 0, ...widths);
      map.set(key, w);
      return w;
    },
    [map],
  );
}

// Seg 為數值中可變的一段, 於保留的寬度內靠右. key 於同一數值內區分各段, 用以記住其出現過的最長
// 寫法; text 為其文字, 取不到時為 null; widest 為有上限者可能的最長寫法, 沒有上限時省略.
interface Seg {
  key: string;
  text: string | null;
  widest?: string;
}

// Piece 為數值的一段: 字串為固定的文字 (分隔符號, 總量等), 其餘為可變的一段.
type Piece = string | Seg;

// seg 回傳只有一段可變文字的數值.
function seg(text: string | null, widest?: string): Piece[] {
  return [{ key: "v", text, widest }];
}

// tPieces 以 t 取得 key 的文字, params 中為 Seg 者成為數值的可變段, 其餘照常代換; 各段的先後
// 依該語言的寫法.
function tPieces(t: Translator, key: MessageKey, params: Record<string, string | number | Seg>): Piece[] {
  const segs: Seg[] = [];
  const plain: Params = {};
  for (const [name, x] of Object.entries(params)) {
    if (typeof x === "object") {
      plain[name] = `\u0000${segs.length}\u0000`;
      segs.push(x);
    } else {
      plain[name] = x;
    }
  }
  return t(key, plain)
    .split("\u0000")
    .map((s, i) => (i % 2 === 1 ? segs[Number(s)] : s))
    .filter((p) => p !== "");
}

// Value 為讀數的數值. pieces 為數值的各段, 為 null 或任一可變段取不到時整個數值顯示 N/A; na 為真時
// 以淡色顯示 (例如 "No SWAP"). id 提供且位於讀數區內時, 數值依其可能的最長寫法保留寬度並靠右, 數值
// 變化時位置不變: 各可變段的寬度為其 widest 與出現過的最長寫法之較大者, 段內靠右; 整個數值的寬度
// 為各段寬度之和, N/A 與出現過的最大寬度三者之較大者, 顯示 N/A 時寬度不變, N/A 靠右.
function Value({ id, pieces, na }: { id?: string; pieces: Piece[] | null; na?: boolean }) {
  const t = useT();
  const keep = useContext(KeepContext);
  const naText = t("value.na");
  const missing = pieces === null || pieces.some((p) => typeof p !== "string" && p.text === null);
  const cls = `readout-big${missing || na ? " na" : ""}`;
  if (!keep || id === undefined) {
    return <span className={cls}>{missing ? naText : pieces.map((p) => (typeof p === "string" ? p : p.text)).join("")}</span>;
  }
  const widths = (pieces ?? []).map((p) => (typeof p === "string" ? textCh(p) : keep(`${id}.${p.key}`, textCh(p.text), textCh(p.widest))));
  const box = keep(id, widths.reduce((a, b) => a + b, 0), textCh(naText));
  return (
    <span className={`${cls} readout-fixed`} style={{ minWidth: `${box}ch` }}>
      {missing
        ? naText
        : pieces.map((p, i) =>
            typeof p === "string" ? (
              <Fragment key={i}>{p}</Fragment>
            ) : (
              <span key={i} className="readout-seg" style={{ minWidth: `${widths[i]}ch` }}>
                {p.text}
              </span>
            ),
          )}
    </span>
  );
}

// Label 為讀數的標籤. swatch 為曲線顏色的 CSS 變數名稱, 提供時標籤前顯示該色的色塊, 表示此
// 讀數為該曲線的讀數 (該裝置能畫成曲線者一律提供, 與是否勾選該曲線無關); 讀數因此兼作曲線圖的圖例.
// curve 為該曲線的 key (見 chart/gpuSeries.ts 與 chart/hostSeries.ts), 與 swatch 一併提供, 以
// data-curve 標示, 供裝置小卡於滑鼠移到標籤上時凸顯該曲線. 不能畫成曲線的讀數 (CLK) 沒有色塊與
// curve; blank 為真時保留色塊的寬度為空白, 使其標籤與同欄其他標籤左緣對齊.
function Label({ text, swatch, curve, blank }: { text: string; swatch?: string | null; curve?: string; blank?: boolean }) {
  return (
    <span className="readout-label" data-curve={curve}>
      {swatch ? <span className="readout-swatch" style={{ background: `var(${swatch})` }} /> : blank && <span className="readout-swatch blank" />}
      {text}
    </span>
  );
}

// pctText 回傳百分比的文字, 取不到時為 null.
function pctText(x: number | null, t: Translator): string | null {
  return x === null ? null : t("unit.percent", { value: x });
}

// pctWidest 回傳百分比可能的最長寫法 "100%".
function pctWidest(t: Translator): string {
  return t("unit.percent", { value: 100 });
}

// memGigaWidest 回傳不大於 total (位元組) 的容量以 memGiga 寫出時可能的最長寫法. 總量達 10 GiB
// (十進位為 GB) 時, 10 至 99.9 之間的容量寫成四個字元 (例如 "99.9"), 比總量本身 (例如 "504") 長.
function memGigaWidest(total: number, units: SizeUnits): string {
  const s = memGiga(total, units);
  return Number(s) >= 10 && s.length < 4 ? "99.9" : s;
}

// memPieces 回傳記憶體讀數的數值, 為已使用量, 總量與佔比合成的單一數值, 例如 "255/504 GiB 51%",
// 單位依容量單位設定: 已使用量一段保留不大於總量的容量可能的最長寫法, 佔比一段保留 "100%" 的寬度.
// 取不到總量時只有已使用量, 例如 "54.1 GiB", 沒有上限. 取不到已使用量時為 N/A; 取不到佔比時佔比一段
// 留白.
function memPieces(used: number | null, total: number | null | undefined, pct: number | null, units: SizeUnits, t: Translator): Piece[] {
  const key = memGigaKey(units);
  if (!total) {
    return seg(used === null ? null : t(key, { value: memGiga(used, units) }));
  }
  return [
    ...tPieces(t, "value.pair", {
      used: { key: "used", text: used === null ? null : memGiga(used, units), widest: memGigaWidest(total, units) },
      total: t(key, { value: memGiga(total, units) }),
    }),
    " ",
    { key: "pct", text: pctText(pct, t) ?? "", widest: pctWidest(t) },
  ];
}

const v = (x: number | null | undefined) => (x === null || x === undefined ? null : x);

// 讀數區的版面. 系統, CPU 與 GPU 小卡的讀數為三欄的網格 (見 .readout-grid), 每項讀數為一格, 標籤在
// 前, 數值於其後依可能的最長寫法保留寬度並靠右 (見 Value), 數值變化時各格的寬度與位置不變; 每格
// 放在固定的欄, 數值較長的格跨兩欄, 同一欄的格因此左緣對齊. 記憶體小卡為標籤與數值兩欄的網格
// (見 .readout-pairs). 設定頁面的讀數長條開啟時, 有固定上限的讀數於該格下方
// 畫一條細長條 (Gauge), 細長條位於列距之中, 不佔版面, 開關因此不改變任何格的位置與大小.

// Gauge 為讀數長條. segments 提供時依序分段上色, 每段的 pct 為佔整條長度的百分比, 總和超過 100
// 的部分不畫; 否則以 color 單色填滿 pct.
function Gauge({ pct, color, segments }: { pct?: number; color?: string; segments?: { pct: number; color: string }[] }) {
  const segs = segments ?? [{ pct: pct ?? 0, color: color ?? "--curve-1" }];
  let left = 100;
  return (
    <span className="readout-gauge">
      {segs.map((s, i) => {
        const w = Math.max(0, Math.min(left, s.pct));
        left -= w;
        return <span key={i} style={{ width: `${w}%`, background: `var(${s.color})` }} />;
      })}
    </span>
  );
}

// Cell 為三欄網格的一格. id 於同一讀數區內區分各格, 供數值保留寬度 (見 Value); pieces 為數值.
// wide 為真時跨兩欄. gauge 為該格的讀數長條, 沒有長條時為 null. swatch, curve 與 blank 的意義同 Label.
function Cell({
  id,
  label,
  swatch,
  curve,
  blank,
  pieces,
  wide,
  gauge,
}: {
  id: string;
  label: string;
  swatch?: string | null;
  curve?: string;
  blank?: boolean;
  pieces: Piece[] | null;
  wide?: boolean;
  gauge?: ReactNode;
}) {
  return (
    <span className={wide ? "readout-cell wide" : "readout-cell"}>
      <Label text={label} swatch={swatch} curve={curve} blank={blank} />
      <Value id={id} pieces={pieces} />
      {gauge}
    </span>
  );
}

// pctGauge 回傳百分比讀數的讀數長條: 讀數長條關閉或沒有數值時為 null.
function pctGauge(on: boolean, pct: number | null, color: string): ReactNode {
  return on && pct !== null ? <Gauge pct={pct} color={color} /> : null;
}

// GpuReadouts 為 GPU 小卡的讀數. 支援 GPM 的 GPU 依序為 UTIL, SM UTIL, SM OCC; TENSOR, MEM;
// TEMP, POWER; FAN, CLK 四列, 不支援 GPM 的 GPU 為 UTIL, MEM; TEMP, POWER; FAN, CLK 三列, MEM 與
// POWER 跨兩欄. gpu 為 undefined 時 (尚無取樣) 全部顯示 N/A. 能畫成曲線的讀數, 標籤前一律顯示該
// 曲線固定顏色的色塊, 與是否勾選該曲線無關; 取不到記憶體總量時 MEM 不畫成曲線, 不顯示色塊; CLK 不能畫成
// 曲線, 標籤前保留色塊寬度的空白.
// 讀數長條畫於各使用率, MEM (依記憶體佔比) 與有功耗上限的 POWER (依功耗與上限的比例) 之下.
// 數值保留的寬度: 百分比為 "100%", TEMP 為 3 位數, CLK 為 4 位數, MEM 見 memPieces; 有功耗上限的
// POWER 寫成 "功耗/上限 W", 功耗一段保留上限的位數, 沒有上限時不設下限. 超出者依出現過的最長寫法.
export const GpuReadouts = memo(function GpuReadouts({ device, gpu }: { device: Device; gpu: LiveGPU | undefined }) {
  const t = useT();
  const units = useSizeUnits();
  const bars = useReadoutBars();
  const keep = useKeep(t.lang, units);
  const used = v(gpu?.mem_used);
  const total = device.mem_total;
  // 記憶體佔比, 取不到已使用量或總量時為 null, 此時不顯示百分比.
  const memPct = used !== null && total ? Math.round((used / total) * 100) : null;
  const temp = v(gpu?.temp);
  const fan = v(gpu?.fan);
  const power = v(gpu?.power_w);
  const clock = v(gpu?.clock_gpu);
  const powerMax = device.power_max_w;
  const powerPieces = powerMax
    ? tPieces(t, "value.pair", { used: { key: "w", text: power === null ? null : String(power), widest: String(powerMax) }, total: t("unit.watt", { value: powerMax }) })
    : seg(power === null ? null : t("unit.watt", { value: power }));
  const c = curveColor;
  const pct = (x: number | null) => seg(pctText(x, t), pctWidest(t));
  const usage = (key: "util" | "sm_util" | "sm_occupancy" | "tensor_util", label: string) => {
    const x = v(gpu?.[key]);
    return <Cell id={key} label={label} swatch={c[key]} curve={key} pieces={pct(x)} gauge={pctGauge(bars, x, c[key])} />;
  };
  return (
    <KeepContext.Provider value={keep}>
      <div className="readout-grid">
        {usage("util", t("readout.util"))}
        {device.gpm && (
          <>
            {usage("sm_util", t("readout.smUtil"))}
            {usage("sm_occupancy", t("readout.smOcc"))}
            {usage("tensor_util", t("readout.tensor"))}
          </>
        )}
        <Cell
          id="mem"
          label={t("readout.mem")}
          swatch={total ? c.mem : null}
          curve={total ? "mem" : undefined}
          pieces={memPieces(used, total, memPct, units, t)}
          wide
          gauge={pctGauge(bars, memPct, c.mem)}
        />
        <Cell id="temp" label={t("readout.temp")} swatch={c.temp} curve="temp" pieces={celsiusPieces(temp, t)} />
        <Cell
          id="power"
          label={t("readout.power")}
          swatch={c.power}
          curve="power"
          pieces={powerPieces}
          wide
          gauge={pctGauge(bars, power !== null && powerMax ? (power / powerMax) * 100 : null, c.power)}
        />
        <Cell id="fan" label={t("readout.fan")} swatch={c.fan} curve="fan" pieces={pct(fan)} />
        <Cell id="clock" label={t("readout.clock")} blank pieces={mhzPieces(clock, t)} />
      </div>
    </KeepContext.Provider>
  );
});

// celsiusPieces 回傳溫度的數值, 保留 3 位數 ("100°C") 的寬度.
function celsiusPieces(x: number | null, t: Translator): Piece[] {
  return seg(x === null ? null : t("unit.celsius", { value: x }), t("unit.celsius", { value: 100 }));
}

// mhzPieces 回傳時脈的數值, 保留 4 位數 ("9999 MHz") 的寬度.
function mhzPieces(x: number | null, t: Translator): Piece[] {
  return seg(x === null ? null : t("unit.mhz", { value: x }), t("unit.mhz", { value: 9999 }));
}

// loadPieces 回傳 1, 5, 15 分鐘的平均負載, 取一位小數, 以 "/" 分隔, 例如 "20.9/23.7/19.8"; 三段沒有
// 上限, 各自依出現過的最長寫法保留寬度. 只取不到其中幾段時該段寫成 N/A, 三者皆取不到時為 null.
function loadPieces(load: (number | null)[] | null | undefined, t: Translator): Piece[] | null {
  if (!load || load.every((x) => x === null)) {
    return null;
  }
  return load.flatMap((x, i): Piece[] => [...(i > 0 ? ["/"] : []), { key: String(i), text: x === null ? t("value.na") : x.toFixed(1) }]);
}

// uptimeText 回傳開機時間, 寫成 "時:分:秒", 時數照實累計不換算為天數, 例如 "123:48:56" 與 "7:48:12";
// 三段寫法使讀者不會把時與分誤讀為分與秒. 取不到時為 null.
export function uptimeText(sec: number | null | undefined): string | null {
  if (sec === null || sec === undefined) {
    return null;
  }
  const s = Math.floor(sec);
  const two = (x: number) => String(x).padStart(2, "0");
  return `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
}

// UptimeReadout 為系統小卡標題列的開機時間, 標籤在前, 數值緊接其後. 開機時間不能畫成曲線, 沒有色塊.
export function UptimeReadout({ sec }: { sec: number | null | undefined }) {
  const t = useT();
  return (
    <span className="dev-head-readout">
      <Label text={t("readout.uptime")} />
      <Value pieces={sec === null || sec === undefined ? null : [uptimeText(sec) ?? ""]} />
    </span>
  );
}

// SysReadouts 為系統小卡的讀數, 依序為 CPU PSI, I/O PSI, MEM PSI; LOAD AVG, TASKS 兩列, LOAD AVG
// 跨兩欄; 開機時間位於標題列 (見 UptimeReadout). system 為 undefined 時 (尚無取樣) 全部顯示 N/A.
// 五項讀數皆能畫成曲線, 標籤前一律顯示該曲線固定顏色的色塊. 讀數長條只畫於三項壓力之下. 三項壓力
// 保留 "100%" 的寬度; LOAD AVG 與 TASKS 沒有上限, 依出現過的最長寫法保留寬度.
export const SysReadouts = memo(function SysReadouts({ system, load }: { system: SystemReading | undefined; load: (number | null)[] | undefined }) {
  const t = useT();
  const bars = useReadoutBars();
  const keep = useKeep(t.lang);
  const c = systemCurveColor;
  const tasks = v(system?.tasks);
  const pressure = (key: "pressure_cpu" | "pressure_io" | "pressure_memory", label: string) => {
    const x = v(system?.[key]);
    return <Cell id={key} label={label} swatch={c[key]} curve={key} pieces={seg(pctText(x, t), pctWidest(t))} gauge={pctGauge(bars, x, c[key])} />;
  };
  return (
    <KeepContext.Provider value={keep}>
      <div className="readout-grid">
        {pressure("pressure_cpu", t("readout.pressureCpu"))}
        {pressure("pressure_io", t("readout.pressureIo"))}
        {pressure("pressure_memory", t("readout.pressureMemory"))}
        <Cell id="load" label={t("readout.loadAvg")} swatch={c.load} curve="load" pieces={loadPieces(load, t)} wide />
        <Cell id="tasks" label={t("readout.tasks")} swatch={c.tasks} curve="tasks" pieces={seg(tasks === null ? null : String(tasks))} />
      </div>
    </KeepContext.Provider>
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

// ramParts 為 RAM 長條與 RAM 分項的五段, 依序為 used, shared, compressed, buffers 與 cache;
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

// RamParts 為 RAM 分項, 橫跨標籤與數值兩欄: 依 RAM 長條的順序列出各段的名稱與用量, 單位只寫於
// 行末; compressed 為 0 時不列. 各項的用量保留不大於 RAM 總量 (total) 的容量可能的最長寫法的寬度
// 並靠右, 取不到總量時依出現過的最長寫法; 用量變化時各項的位置與換行處因此不變. 各項前一律保留
// 該段顏色的色塊的位置, swatch 為真 (讀數長條開啟) 時顯示色塊, 否則隱藏而不移除, 開關讀數長條時
// 各項的位置與換行處因此不變. 寬度不足時換行.
function RamParts({ parts, total, units, swatch }: { parts: number[]; total: number | null | undefined; units: SizeUnits; swatch: boolean }) {
  const t = useT();
  const keep = useContext(KeepContext);
  const items = ramParts.map((p, i) => ({ ...p, bytes: parts[i] })).filter((p) => p.key !== "compressed" || p.bytes > 0);
  const widest = total ? memGigaWidest(total, units) : "";
  return (
    <div className={swatch ? "ram-parts swatched" : "ram-parts"}>
      {items.map((p, i) => {
        const last = i === items.length - 1;
        const unit = (s: string) => (last ? t(memGigaKey(units), { value: s }) : s);
        const text = unit(memGiga(p.bytes, units));
        const w = keep ? keep(`part.${p.key}`, textCh(text), widest ? textCh(unit(widest)) : 0) : 0;
        return (
          <span key={p.key} className="ram-part">
            <span className="ram-swatch" style={{ background: `var(${p.color})` }} />
            <span className="ram-part-name">{t(p.label)}</span>
            <span className="ram-part-value" style={w ? { minWidth: `${w}ch` } : undefined}>
              {text}
            </span>
          </span>
        );
      })}
    </div>
  );
}

// MemReadouts 為主記憶體小卡的讀數, 為標籤與數值兩欄的網格, 由上而下為 RAM, RAM 分項與 SWAP.
// RAM 與 SWAP 的數值為用量與佔比, 例如 "255/504 GiB 51%", 保留的寬度見 memPieces. 沒有分項的資料時
// 不顯示 RAM 分項.
// swap 總量為 0 時 SWAP 以 "No swap" 取代數值, 不畫讀數長條, 也不顯示色塊. RAM 與 SWAP 的標籤前
// 一律顯示該曲線固定顏色的色塊. 讀數長條位於該列之下, 由色塊下方延伸至數值欄右緣, 與三欄網格的格
// 一致; RAM 的長條有分項的資料時依 used, shared, compressed, buffers, cache 五段上色, 否則以 used 段
// 的顏色單色顯示佔比.
export const MemReadouts = memo(function MemReadouts({ memory }: { memory: MemoryReading | undefined }) {
  const t = useT();
  const units = useSizeUnits();
  const bars = useReadoutBars();
  const keep = useKeep(t.lang, units);
  const m = memory;
  const parts = ramBreakdown(m);
  const total = m?.total;
  const ramPct = ramPercent(m);
  const segments = parts && total ? parts.map((bytes, i) => ({ pct: (bytes / total) * 100, color: ramParts[i].color })) : undefined;
  let ramGauge: ReactNode = null;
  if (bars && segments) {
    ramGauge = <Gauge segments={segments} />;
  } else if (bars && ramPct !== null) {
    ramGauge = <Gauge pct={ramPct} color="--curve-2" />;
  }
  const noSwap = !!m && m.swap_total === 0;
  const swapPct = m && !noSwap ? swapPercent(m) : null;
  return (
    <KeepContext.Provider value={keep}>
      <div className="readout-pairs">
        <div className="readout-pair-row">
          <Label text={t("readout.ram")} swatch={memoryCurveColor.ram} curve="ram" />
          <span className="readout-value">
            <Value id="ram" pieces={m ? memPieces(v(m.used), m.total, ramPct, units, t) : null} />
          </span>
          {ramGauge}
        </div>
        {parts && <RamParts parts={parts} total={total} units={units} swatch={bars} />}
        {noSwap ? (
          <div className="readout-pair-row">
            <Label text={t("readout.swap")} />
            <span className="readout-value">
              <Value pieces={[t("readout.noSwap")]} na />
            </span>
          </div>
        ) : (
          <div className="readout-pair-row">
            <Label text={t("readout.swap")} swatch={memoryCurveColor.swap} curve="swap" />
            <span className="readout-value">
              <Value id="swap" pieces={m ? memPieces(v(m.swap_used), m.swap_total, swapPct, units, t) : null} />
            </span>
            {pctGauge(bars, swapPct, memoryCurveColor.swap)}
          </div>
        )}
      </div>
    </KeepContext.Provider>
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

// CpuReadouts 為 CPU 小卡的讀數: UTIL, TEMP, CLK 一列, 以及邏輯 CPU 小格; TEMP 只於該實體 CPU 有溫度
// 來源時列出, 寫法與 GPU 小卡的 TEMP 相同, 沒有溫度來源時該列為 UTIL, CLK, CLK 位於第二欄. 數值保留
// 的寬度與 GPU 小卡的同名讀數相同. 讀數長條只畫於 UTIL 之下. 小格依全域編號排列, 有核心類型時分為效能核心與節能核心兩列, 否則為一列; 每列
// 左欄為標籤與編號範圍, 右欄為小格, 左欄寬度取各列最寬者, 各列小格的左緣因此對齊, 小格放不下時於
// 右欄內換行. 滑鼠停在小格上時顯示自行繪製的提示框, 內容隨每次取樣更新; 點選小格加入或移除該
// 邏輯 CPU 的曲線.
export const CpuReadouts = memo(function CpuReadouts({ cpu, reading, picks, max, onToggle }: CpuReadoutsProps) {
  const t = useT();
  const bars = useReadoutBars();
  const keep = useKeep(t.lang);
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
  const util = v(reading?.util);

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
      <KeepContext.Provider value={keep}>
        <div className="readout-grid">
          <Cell
            id="util"
            label={t("readout.util")}
            swatch={cpuCurveColor.util}
            curve="util"
            pieces={seg(pctText(util, t), pctWidest(t))}
            gauge={pctGauge(bars, util, cpuCurveColor.util)}
          />
          {cpu.temp && <Cell id="temp" label={t("readout.temp")} swatch={cpuCurveColor.temp} curve="temp" pieces={celsiusPieces(temp, t)} />}
          <Cell id="clock" label={t("readout.clock")} blank pieces={mhzPieces(clock, t)} />
        </div>
      </KeepContext.Provider>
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
                    style={{ background: cellColor(pct), ...(pick ? { boxShadow: `0 0 0 calc(2px * var(--readout-scale, 1)) var(${pick.color})` } : {}) }}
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
