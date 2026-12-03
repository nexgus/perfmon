import { CURSOR_SNAP_PX } from "../chart/Chart";
import type { CPU, CPUReading, Field, LiveGPU, MemoryReading, QueryResult, RecordedSample, SeriesData, SeriesValues, SystemReading } from "../api/types";

// historyFields 為歷史畫面查詢的欄位. 文字讀數顯示全部數值, 與曲線選單的選擇無關,
// 故一律查詢讀數用到的欄位.
export const historyFields: Field[] = ["util", "sm_util", "sm_occupancy", "tensor_util", "mem_used", "temp", "power_w", "clock_gpu", "clock_mem", "fan"];

function pointTime(res: QueryResult, i: number): number {
  if (res.binned && res.width > 0) {
    return res.times[i] + (res.to - res.from) / res.width / 2;
  }
  return res.times[i];
}

function rounded(d: SeriesData | null | undefined, i: number): number | null {
  const v = d?.avg[i];
  return v === null || v === undefined ? null : Math.round(v);
}

// nearestPoint 回傳最接近時刻 t (Unix 微秒) 且 has 為真的點; 距離超過游標吸附的距離
// (CURSOR_SNAP_PX), 或沒有任何點時回傳 -1, 讀數顯示 N/A. 讀數因此只在曲線圖畫出游標時有值.
function nearestPoint(res: QueryResult, t: number, has: (i: number) => boolean): number {
  const n = res.times.length;
  if (n === 0 || res.width <= 0) {
    return -1;
  }
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (pointTime(res, mid) < t) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  let best = -1;
  let bestDist = Infinity;
  for (let i = Math.max(0, lo - 4); i <= Math.min(n - 1, lo + 4); i++) {
    const dist = Math.abs(pointTime(res, i) - t);
    if (has(i) && dist < bestDist) {
      best = i;
      bestDist = dist;
    }
  }
  const maxDist = ((res.to - res.from) / res.width) * CURSOR_SNAP_PX;
  return best < 0 || bestDist > maxDist ? -1 : best;
}

function roundedAt(v: SeriesValues | null | undefined, i: number): number | null {
  const x = v?.[i];
  return x === null || x === undefined ? null : Math.round(x);
}

// cpuReadingAt 回傳某顆實體 CPU 在時刻 t 的讀數: UTIL, 各邏輯 CPU 的使用率, 封裝溫度與時脈, 皆為
// 最接近 t 且 UTIL, 溫度或時脈有值的像素的平均值 (四捨五入); 沒有時各項為 null. res 為 null 時各項
// 為 null.
export function cpuReadingAt(res: QueryResult | null, cpu: CPU, t: number): CPUReading {
  const none: CPUReading = { id: cpu.id, util: null, logical: cpu.logical_cpus.map(() => null), temp: null, clock: null };
  const c = res?.cpus?.find((x) => x.id === cpu.id);
  if (!res || !c) {
    return none;
  }
  const curves = [c.util, c.temp, c.clock];
  const i = nearestPoint(res, t, (k) => curves.some((d) => d?.avg[k] != null));
  if (i < 0) {
    return none;
  }
  return {
    id: cpu.id,
    util: rounded(c.util, i),
    logical: cpu.logical_cpus.map((id) => roundedAt(res.readings?.logical_cpus?.[String(id)], i)),
    temp: rounded(c.temp, i),
    clock: rounded(c.clock, i),
  };
}

// memoryAt 回傳記憶體與 swap 在時刻 t 的讀數, 為最接近 t 且有任一項數值的像素的平均值. 用量與
// 總量各自平均後四捨五入, 已使用量的分項亦同, 舊記錄檔沒有分項時為 null; 佔比取各自曲線的
// 平均值 (每筆取樣已先取整) 再四捨五入. swap 總量的
// 平均為 0 或無值時以 0 表示, 顯示 No swap. 沒有記憶體的資料, 或距 t 超過游標吸附的距離時為
// undefined.
export function memoryAt(res: QueryResult | null, t: number): MemoryReading | undefined {
  const r = res?.readings;
  const ram = res?.memory?.ram;
  if (!res || !r || !ram) {
    return undefined;
  }
  const series = [r.mem_total, r.mem_used, r.swap_total, r.swap_used];
  const i = nearestPoint(res, t, (k) => ram.avg[k] != null || series.some((s) => s?.[k] != null));
  if (i < 0) {
    return undefined;
  }
  const swapTotal = roundedAt(r.swap_total, i) ?? 0;
  return {
    total: roundedAt(r.mem_total, i),
    used: roundedAt(r.mem_used, i),
    shared: roundedAt(r.mem_shared, i),
    compressed: roundedAt(r.mem_compressed, i),
    buffers: roundedAt(r.mem_buffers, i),
    cache: roundedAt(r.mem_cache, i),
    swap_total: swapTotal,
    swap_used: roundedAt(r.swap_used, i),
    percent: rounded(ram, i),
    swap_percent: swapTotal === 0 ? null : roundedAt(r.swap_percent, i),
  };
}

// loadAt 回傳 1, 5, 15 分鐘的平均負載在時刻 t 的讀數, 為最接近 t 且有任一項數值的像素的平均值,
// 不取整; 沒有資料或距 t 超過游標吸附的距離時為 undefined.
export function loadAt(res: QueryResult | null, t: number): (number | null)[] | undefined {
  const r = res?.readings;
  if (!res || !r) {
    return undefined;
  }
  const series = [r.load1, r.load5, r.load15];
  const i = nearestPoint(res, t, (k) => series.some((s) => s?.[k] != null));
  return i < 0 ? undefined : series.map((s) => s?.[i] ?? null);
}

// systemAt 回傳系統小卡在時刻 t 的讀數 (不含平均負載, 見 loadAt), 為最接近 t 且有任一項數值的
// 像素的平均值. 三項壓力與程序與執行緒總數四捨五入, 開機時間無條件捨去為整秒; 沒有資料或距 t
// 超過游標吸附的距離時為 undefined.
export function systemAt(res: QueryResult | null, t: number): SystemReading | undefined {
  const r = res?.readings;
  if (!res || !r) {
    return undefined;
  }
  const series = [r.pressure_cpu, r.pressure_io, r.pressure_memory, r.tasks, r.uptime];
  const i = nearestPoint(res, t, (k) => series.some((s) => s?.[k] != null));
  if (i < 0) {
    return undefined;
  }
  const up = r.uptime?.[i];
  return {
    pressure_cpu: roundedAt(r.pressure_cpu, i),
    pressure_io: roundedAt(r.pressure_io, i),
    pressure_memory: roundedAt(r.pressure_memory, i),
    tasks: roundedAt(r.tasks, i),
    uptime: up === null || up === undefined ? null : Math.floor(up),
  };
}

// liveAt 回傳某張 GPU 在時刻 t (Unix 微秒) 的數值, 供文字讀數使用. 取最接近 t 且有
// 任一欄位有值的點; 距離超過游標吸附的距離, 或沒有任何點時回傳 undefined, 讀數顯示 N/A.
export function liveAt(res: QueryResult | null, gpuID: number, t: number): LiveGPU | undefined {
  const g = res?.gpus?.find((x) => x.id === gpuID);
  if (!res || !g) {
    return undefined;
  }
  const best = nearestPoint(res, t, (i) => historyFields.some((f) => g.fields[f]?.avg[i] != null));
  if (best < 0) {
    return undefined;
  }
  const f = g.fields;
  return {
    id: gpuID,
    util: rounded(f.util, best),
    mem_used: rounded(f.mem_used, best),
    temp: rounded(f.temp, best),
    power_w: rounded(f.power_w, best),
    clock_gpu: rounded(f.clock_gpu, best),
    clock_mem: rounded(f.clock_mem, best),
    sm_util: rounded(f.sm_util, best),
    sm_occupancy: rounded(f.sm_occupancy, best),
    tensor_util: rounded(f.tensor_util, best),
    fan: rounded(f.fan, best),
    enc: null,
    dec: null,
    util_computed: false,
  };
}

function round(v: number | null | undefined): number | null {
  return v === null || v === undefined ? null : Math.round(v);
}

// sampleGPU 回傳一筆取樣中某張 GPU 的數值, 供文字讀數使用; 取樣為 null 或其中沒有該 GPU
// 時回傳 undefined, 讀數全部顯示 N/A.
export function sampleGPU(s: RecordedSample | null, gpuID: number): LiveGPU | undefined {
  const g = s?.gpus.find((x) => x.id === gpuID);
  if (!g) {
    return undefined;
  }
  return {
    id: gpuID,
    util: round(g.util),
    mem_used: round(g.mem_used),
    temp: round(g.temp),
    power_w: round(g.power_w),
    clock_gpu: round(g.clock_gpu),
    clock_mem: round(g.clock_mem),
    sm_util: round(g.sm_util),
    sm_occupancy: round(g.sm_occupancy),
    tensor_util: round(g.tensor_util),
    fan: round(g.fan),
    enc: null,
    dec: null,
    util_computed: false,
  };
}
