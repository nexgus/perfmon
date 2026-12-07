// 預覽頁用的假後端, 以 vite.preview.config.ts 取代 api/backend.ts, 不打包進正式產出.
// 主機與數值為範例資料; 曲線為時刻的確定函數, 使截圖可重現.
import type {
  Backend,
  BackendEvents,
  Choices,
  CPU,
  CPUReading,
  Device,
  Devices,
  Field,
  GPUCurves,
  GPUFileMax,
  HiddenDevices,
  HostConn,
  HostFileMax,
  HostStatus,
  Live,
  MemoryReading,
  Process,
  ProcColumn,
  RecordedProcesses,
  RecordedSample,
  SystemCurves,
  SystemReading,
  RecordingMaxima,
  FieldMax,
  RecordingGroup,
  RecordingInfo,
  SkippedRecording,
  LiveGPU,
  QueryResult,
  ReadingSeries,
  SeriesData,
  SettingsData,
  ExportImage,
  TrimMode,
} from "../api/types";

const GiB = 1024 ** 3;
const MiB = 1024 ** 2;
const params = new URLSearchParams(location.search);
// now 為假資料的 "目前時刻"; 傳入 now=<Unix 秒> 時固定, 使截圖的時間軸可重現.
const fixedNow = params.get("now") ? Number(params.get("now")) * 1e6 : 0;
const startWall = Date.now() * 1000;
function now(): number {
  return fixedNow ? fixedNow + (Date.now() * 1000 - startWall) : Date.now() * 1000;
}
const live = params.get("live") !== "0";

type Listener = (data: unknown) => void;
const listeners = new Map<string, Set<Listener>>();

function emit<K extends keyof BackendEvents>(name: K, data: BackendEvents[K]): void {
  for (const l of listeners.get(name) ?? []) {
    l(data);
  }
}

function fail(code: string, message: string): Error {
  return Object.assign(new Error(message), { cause: { code, message } });
}

function nvidia(id: number, name: string, mem: number, power: number, cg: number, cm: number, gpm = false): Device {
  return {
    id,
    vendor: "nvidia",
    name,
    mem_total: mem,
    power_max_w: power,
    clock_gpu_max: cg,
    clock_mem_max: cm,
    ...(gpm ? { gpm: true } : {}),
    pci_vendor: "10de",
    pci_device: "2bb1",
    pci_subsys_vendor: "10de",
    pci_subsys_device: "204b",
  };
}

const intel: Device = {
  id: 2,
  vendor: "intel",
  name: "Intel UHD Graphics 770",
  clock_gpu_max: 1550,
  pci_vendor: "8086",
  pci_device: "a780",
  pci_subsys_vendor: "1043",
  pci_subsys_device: "8882",
};

// devices 回傳 devices 訊息. cpus 為 null 時為協定版本 1 的主機, 沒有 CPU 與記憶體.
function devices(hostname: string, gpus: Device[], cpus: CPU[] | null = null): Devices {
  return cpus
    ? { type: "devices", protocol: 2, version: "0.2.0", hostname, cpus, gpus }
    : { type: "devices", protocol: 1, version: "0.1.0", hostname, gpus };
}

const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

// 主要主機有兩顆具有核心類型的實體 CPU, 各自的邏輯 CPU 編號不連續.
const hybridCPUs: CPU[] = [
  {
    id: 0,
    name: "Intel Xeon 6 6787P",
    logical_cpus: [...range(0, 15), ...range(32, 47)],
    p_cores: [...range(0, 7), ...range(32, 39)],
    e_cores: [...range(8, 15), ...range(40, 47)],
    temp: true,
  },
  {
    id: 1,
    name: "Intel Xeon 6 6787P",
    logical_cpus: [...range(16, 31), ...range(48, 63)],
    p_cores: [...range(16, 23), ...range(48, 55)],
    e_cores: [...range(24, 31), ...range(56, 63)],
    temp: true,
  },
];

const buildCPUs: CPU[] = [{ id: 0, name: "AMD Ryzen 9 7950X 16-Core Processor", logical_cpus: range(0, 31) }];

// MemSpec 為假主機的記憶體與 swap 總量; swap 為 0 表示沒有 swap. zswap 為真時已使用量含
// compressed 一項, 否則 compressed 為 0.
interface MemSpec {
  total: number;
  swap: number;
  zswap?: boolean;
}

// 網址參數 membreak=0 時記憶體讀數沒有分項, 模擬加入分項之前的記錄檔.
const memBreakdown = params.get("membreak") !== "0";

// GUI 一律以 200 ms 取樣.
const intervalMS = 200;

interface MockHost {
  status: HostStatus;
  devices: Devices | null;
  mem?: MemSpec;
  // lastAt 為重新連線中的主機最後一筆取樣距今的微秒數.
  lastAgo: number;
  seed: number;
}

function status(id: string, addr: string, user: string, state: HostStatus["state"], extra: Partial<HostStatus> = {}): HostStatus {
  return {
    id,
    name: id,
    addr,
    port: 0,
    user,
    key_file: "",
    identities_only: false,
    state,
    reason: "",
    retries: 0,
    max_retries: 5,
    retry_error: "",
    recording: "",
    ...extra,
  };
}

const scenario = params.get("scenario") ?? "design";

function initialHosts(): MockHost[] {
  if (scenario === "empty") {
    return [];
  }
  const list: MockHost[] = [
    {
      status: status("sweetener@10.90.20.55", "10.90.20.55", "sweetener", "connected"),
      devices: devices(
        "ai-x-dev",
        [
          nvidia(0, "NVIDIA RTX PRO 6000 Blackwell", 95.6 * GiB, 600, 2850, 10501, true),
          nvidia(1, "NVIDIA RTX PRO 6000 Blackwell", 95.6 * GiB, 600, 2850, 10501),
          intel,
        ],
        hybridCPUs,
      ),
      mem: { total: 503.6 * GiB, swap: 8 * GiB },
      lastAgo: 0,
      seed: 1,
    },
    {
      status: status("alice@gpu-lab-02", "gpu-lab-02", "alice", "reconnecting", {
        reason: "connection timed out",
        retries: 2,
      }),
      devices: devices("gpu-lab-02", [nvidia(0, "NVIDIA GeForce RTX 4090", 24 * GiB, 450, 2850, 10501)]),
      lastAgo: 31e6,
      seed: 2,
    },
    {
      status: status("bob@render-farm", "render-farm", "bob", "disconnected", { reason: "no response from the remote host" }),
      devices: null,
      lastAgo: 0,
      seed: 3,
    },
    {
      status: status("carol@10.0.8.21", "10.0.8.21", "carol", "connecting"),
      devices: null,
      lastAgo: 0,
      seed: 4,
    },
  ];
  // 沒有 GPU 且沒有 swap 的主機.
  list.push({
    status: status("erin@build-01", "build-01", "erin", "connected"),
    devices: devices("build-01", [], buildCPUs),
    mem: { total: 62.5 * GiB, swap: 0, zswap: true },
    lastAgo: 0,
    seed: 5,
  });
  return list;
}

const hosts = initialHosts();

// hiddenParam 把網址參數 hide 的內容轉為隱藏的裝置.
function hiddenParam(v: string): HiddenDevices {
  const h: HiddenDevices = { system: false, cpus: [], memory: false, gpus: [] };
  for (const x of v.split(",")) {
    const [kind, id] = x.split(":");
    if (kind === "sys") {
      h.system = true;
    } else if (kind === "cpu") {
      h.cpus?.push(Number(id));
    } else if (kind === "gpu") {
      h.gpus?.push(Number(id));
    } else if (kind === "mem") {
      h.memory = true;
    }
  }
  return h;
}

function exportImageParam(): ExportImage {
  const off = (params.get("exportoff") ?? "").split(",");
  return {
    host: !off.includes("host"),
    address: !off.includes("address"),
    time_range: !off.includes("time_range"),
    description: !off.includes("description"),
    readouts: !off.includes("readouts"),
  };
}

const settings: SettingsData = {
  version: 1,
  window: { width: 1280, height: 800, has_position: false, x: 0, y: 0 },
  appearance: (params.get("theme") as SettingsData["appearance"]) ?? "system",
  language: (params.get("lang") as SettingsData["language"]) ?? "en",
  size_units: params.get("units") === "decimal" ? "decimal" : "binary",
  cards_per_row: Number(params.get("cards") ?? 6),
  curves: (params.get("curves")?.split(",") as SettingsData["curves"]) ?? ["util", "tensor_util", "mem"],
  // syscurves, cpucurves 與 memcurves 為系統, CPU 與記憶體小卡所畫的曲線, 以逗號分隔; 空字串表示不畫.
  system_curves: (params.get("syscurves")?.split(",").filter(Boolean) as SettingsData["system_curves"]) ?? [
    "pressure_cpu",
    "pressure_io",
    "pressure_memory",
  ],
  cpu_curves: (params.get("cpucurves")?.split(",").filter(Boolean) as SettingsData["cpu_curves"]) ?? ["util"],
  memory_curves: (params.get("memcurves")?.split(",").filter(Boolean) as SettingsData["memory_curves"]) ?? ["ram"],
  scale_curves: {},
  // charts=0 為精簡狀態. hide 為主要主機隱藏的裝置, 以逗號分隔, 例如 sys,cpu:1,mem,gpu:2. logical
  // 為主要主機已加入曲線圖的邏輯 CPU, 依加入的先後以逗號分隔, 例如 3,40,17.
  charts_hidden: params.get("charts") === "0",
  // bars=0 為讀數不顯示細長條, 預設顯示.
  readout_bars: params.get("bars") !== "0",
  line_width: 1.5,
  sidebar_collapsed: params.get("sidebar") === "0",
  hidden_devices: params.get("hide") ? { "sweetener@10.90.20.55": hiddenParam(params.get("hide")!) } : {},
  logical_cpu_curves: params.get("logical") ? { "sweetener@10.90.20.55": params.get("logical")!.split(",").map(Number) } : {},
  collapsed_procs: params.get("pcollapse") === "1" ? ["sweetener@10.90.20.55"] : [],
  collapsed_maxima: params.get("mcollapse") === "1" ? ["sweetener@10.90.20.55"] : [],
  // psort 為 <欄位>-<方向>, 例如 gpu_mem-desc; pfilter=1 設定 USER 與 COMMAND 兩項條件,
  // pfilter=none 設定沒有任何程序符合的條件, pfilter=gpu 設定勾選 GPU 1 與 No GPU 的 GPU 條件.
  // 皆套用於主要主機.
  proc_sorts: params.get("psort")
    ? {
        "sweetener@10.90.20.55": {
          column: params.get("psort")!.replace(/-(asc|desc)$/, "") as ProcColumn,
          order: params.get("psort")!.endsWith("-desc") ? "desc" : "asc",
        },
      }
    : {},
  proc_filters:
    params.get("pfilter") === "1"
      ? { "sweetener@10.90.20.55": { gpus: [], no_gpu: false, user: "mlin", command: "python" } }
      : params.get("pfilter") === "none"
        ? { "sweetener@10.90.20.55": { gpus: [], no_gpu: false, user: "", command: "blender" } }
        : params.get("pfilter") === "gpu"
          ? { "sweetener@10.90.20.55": { gpus: [1], no_gpu: true, user: "", command: "" } }
          : {},
  no_key_setup_prompt: [],
  // 記錄檔畫面展開的主機卡片不預先設定, 由網址參數 rhost 於畫面上展開. exportoff 為匯出圖片不含的項目,
  // 以逗號分隔, 例如 host,description,readouts.
  recordings_host: "",
  export_image: exportImageParam(),
};

const choices: Choices = {
  curves: ["util", "sm_util", "sm_occupancy", "tensor_util", "mem", "temp", "fan", "power"],
  min_span_ms: 60_000,
  max_monitor_span_ms: 86_400_000,
  system_curves: ["pressure_cpu", "pressure_io", "pressure_memory", "load", "tasks"],
  cpu_curves: ["util", "temp"],
  memory_curves: ["ram", "swap"],
  scale_curves: {
    system: ["load", "tasks"],
    cpu: ["temp"],
    gpu: ["temp", "fan", "power"],
  },
};

// wave 為平滑的確定函數, 值域約為 0 至 1.
function wave(t: number, seed: number, period: number): number {
  const s = t / 1e6;
  return (
    0.5 +
    0.3 * Math.sin(s / period + seed) +
    0.15 * Math.sin(s / (period / 3.7) + seed * 2) +
    0.05 * Math.sin(s * 1.3 + seed * 5)
  );
}

function value(h: MockHost, gpu: Device, f: Field, t: number): number | null {
  const k = h.seed * 10 + gpu.id;
  if (gpu.vendor === "intel") {
    if (f === "util") {
      return Math.round(3 + 4 * wave(t, k, 30));
    }
    if (f === "clock_gpu") {
      return Math.round(300 + 200 * wave(t, k, 50));
    }
    return null;
  }
  const busy = gpu.id === 0 ? 0.85 : 0.35;
  const w = wave(t, k, 25);
  if ((f === "sm_util" || f === "sm_occupancy" || f === "tensor_util") && !gpu.gpm) {
    return null;
  }
  switch (f) {
    case "sm_util":
      return Math.max(0, Math.min(100, Math.round(busy * 100 * (0.7 + 0.35 * wave(t, k + 5, 25)))));
    case "sm_occupancy":
      return Math.max(0, Math.min(100, Math.round(busy * 70 * (0.6 + 0.5 * wave(t, k + 6, 30)))));
    case "tensor_util":
      return Math.max(0, Math.min(100, Math.round(busy * 90 * (0.2 + 0.8 * wave(t, k + 7, 35)))));
    case "util":
      return Math.max(0, Math.min(100, Math.round(busy * 100 * (0.75 + 0.4 * w))));
    case "mem_used":
      return Math.floor((gpu.mem_total ?? 0) * (busy * 0.65 + 0.05 * wave(t, k + 1, 90)));
    case "temp":
      return Math.round(50 + 30 * busy * (0.6 + 0.5 * wave(t, k + 2, 60)));
    case "fan":
      return Math.round(25 + 45 * busy * (0.6 + 0.6 * wave(t, k + 3, 70)) + (gpu.id === 0 && h.seed === 1 ? 60 * wave(t, 9, 40) : 0));
    case "power_w":
      return Math.round((gpu.power_max_w ?? 300) * busy * (0.55 + 0.4 * w));
    case "clock_gpu":
      return Math.round(1500 + 1250 * busy * (0.7 + 0.3 * w));
    case "clock_mem":
      return gpu.id === 0 && h.seed === 1 ? Math.round(10600 + 400 * wave(t, k + 4, 50)) : 10501;
  }
  return null;
}

// naLogical 為假資料中一直沒有使用率的邏輯 CPU.
const naLogical = new Set([13, 50]);

// logicalValue 回傳邏輯 CPU id 在時刻 t 的整數使用率.
function logicalValue(h: MockHost, id: number, t: number): number | null {
  if (h.seed === 1 && naLogical.has(id)) {
    return null;
  }
  const busy = h.seed === 1 ? (id % 16 < 8 ? 0.8 : 0.3) : 0.45;
  return Math.max(0, Math.min(100, Math.round(100 * busy * (0.4 + 0.9 * wave(t, h.seed * 100 + id, 8 + (id % 7))))));
}

// cpuReading 回傳一顆實體 CPU 在時刻 t 的讀數; UTIL 為有值的邏輯 CPU 的平均, 算法與後端相同.
// 有溫度來源的實體 CPU 另有封裝溫度; 時脈隨使用率起伏.
function cpuReading(h: MockHost, c: CPU, t: number): CPUReading {
  const logical = c.logical_cpus.map((id) => logicalValue(h, id, t));
  const vals = logical.filter((x): x is number => x !== null);
  const util = vals.length > 0 ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length) : null;
  const out: CPUReading = { id: c.id, util, logical };
  if (c.temp) {
    out.temp = Math.round(42 + 30 * wave(t, h.seed * 100 + 70 + c.id, 45));
  }
  out.clock = Math.round(2400 + 1800 * wave(t, h.seed * 100 + 80 + c.id, 12));
  return out;
}

// memReading 回傳假主機的記憶體讀數. 分項依 htop 的分類: used 為已使用量 (純 used, shared
// 與 compressed 之和), buffers 與 cache 不計入已使用量; 各項之和不超過總量.
function memReading(h: MockHost, t: number): MemoryReading | null {
  const m = h.mem;
  if (!m) {
    return null;
  }
  const shared = Math.floor(m.total * (0.015 + 0.005 * wave(t, h.seed + 42, 90)));
  const compressed = m.zswap ? Math.floor(m.total * (0.01 + 0.006 * wave(t, h.seed + 43, 150))) : 0;
  const pure = Math.floor(m.total * (0.33 + 0.2 * wave(t, h.seed + 40, 120)));
  const used = pure + shared + compressed;
  const buffers = Math.floor(m.total * 0.006);
  const cache = Math.floor(m.total * (0.3 + 0.08 * wave(t, h.seed + 44, 300)));
  const swapUsed = m.swap > 0 ? Math.floor(m.swap * (0.1 + 0.05 * wave(t, h.seed + 41, 200))) : 0;
  const out: MemoryReading = {
    total: m.total,
    used,
    swap_total: m.swap,
    swap_used: swapUsed,
    percent: Math.round((used / m.total) * 100),
    swap_percent: m.swap > 0 ? Math.round((swapUsed / m.swap) * 100) : null,
  };
  if (memBreakdown) {
    out.shared = shared;
    out.compressed = compressed;
    out.buffers = buffers;
    out.cache = cache;
  }
  return out;
}

// 網址參數 pressure=0 時沒有壓力, 開機時間與程序與執行緒總數, 模擬加入系統小卡之前的記錄檔.
const sysData = params.get("pressure") !== "0";

// hasSystem 回報假主機是否有系統的資料, 與協定版本 2 以上的主機相同.
function hasSystem(h: MockHost): boolean {
  return (h.devices?.protocol ?? 0) >= 2;
}

// 假主機的開機時刻, 主要主機的開機時間於預覽頁開啟時約為 291 小時.
const bootTime = Math.floor(now() / 1e6) * 1e6 - (291 * 3600 + 3 * 60 + 12) * 1e6;

// sysReading 回傳假主機的系統讀數. 主要主機的壓力有明顯的起伏, 偶爾為 0; 其餘主機的壓力
// 較低且起伏較小.
function sysReading(h: MockHost, t: number): SystemReading | null {
  if (!hasSystem(h)) {
    return null;
  }
  if (!sysData) {
    return { pressure_cpu: null, pressure_io: null, pressure_memory: null, tasks: null, uptime: null };
  }
  const k = h.seed * 100;
  const main = h.seed === 1;
  const press = (seed: number, period: number, gain: number, base: number) =>
    Math.max(0, Math.min(100, Math.round(100 * gain * (wave(t, k + seed, period) - base))));
  return {
    pressure_cpu: main ? press(61, 14, 2.2, 0.3) : press(61, 40, 0.8, 0.3),
    pressure_io: main ? press(62, 22, 1.4, 0.45) : press(62, 60, 0.5, 0.4),
    pressure_memory: main ? press(63, 30, 0.9, 0.5) : press(63, 90, 0.3, 0.4),
    tasks: Math.round((main ? 4600 : 420) + (main ? 120 : 25) * wave(t, k + 64, 60)),
    uptime: Math.max(0, (t - bootTime) / 1e6 + h.seed * 86400),
  };
}

function loadAvg(h: MockHost, t: number): (number | null)[] | null {
  if (!h.mem) {
    return null;
  }
  const base = h.seed === 1 ? 22 : 3;
  return [0, 1, 2].map((k) => Math.round((base * (0.8 + 0.4 * wave(t, h.seed + 50 + k, 60 * (k + 1)))) * 100) / 100);
}

const step = intervalMS * 1000;

function lastTime(h: MockHost): number {
  return Math.floor((now() - h.lastAgo) / step) * step;
}

// mainGap 為主要主機的假無資料時段, 起訖為取樣時刻; 開啟預覽頁時約位於 5 分鐘顯示範圍的
// 28% 至 36% 處, 之後隨時間左移.
const mainGap: QueryGap = {
  start: Math.floor((now() - 0.72 * 300e6) / step) * step,
  end: Math.floor((now() - 0.64 * 300e6) / step) * step,
  reason: "error",
  message: "nvml timeout",
};

function gapsOf(h: MockHost, from: number, to: number): QueryGap[] {
  return h.seed === 1 && mainGap.end >= from && mainGap.start <= to ? [mainGap] : [];
}

function sampleTimes(h: MockHost, from: number, to: number): number[] {
  const last = Math.min(to, lastTime(h));
  const gaps = gapsOf(h, from, to);
  const out: number[] = [];
  for (let t = Math.ceil(from / step) * step; t <= last; t += step) {
    if (gaps.some((g) => t > g.start && t < g.end)) {
      continue;
    }
    out.push(t);
  }
  return out;
}

// mockConnStart 為預覽頁假設的連線起點; 預覽頁的曲線為合成資料, 不隨連線起點截斷.
const mockConnStart = Math.floor(now() / step) * step;

// 預覽頁假設寫入中的記錄檔自連線起點前 1 小時開始. liveFileMax 依 internal/monitor 的
// 規則逐筆累計該記錄檔 (含最新的取樣) 每張 GPU 每個欄位的最大值, 每次查詢只累計上次之後
// 的新取樣; next 為下一次累計的起點.
const mockFileStart = mockConnStart - 3600e6;
const fileMaxFields: Field[] = ["util", "sm_util", "sm_occupancy", "tensor_util", "mem_used", "temp", "fan", "power_w", "clock_gpu", "clock_mem"];
const fileMaxState = new Map<string, { next: number; gpus: GPUFileMax[] }>();

// liveHostMax 依 liveFileMax 的方式累計寫入中記錄檔每顆實體 CPU 的溫度與時脈, 以及系統的 1 分鐘
// 平均負載與程序與執行緒總數的最大值.
const hostMaxState = new Map<string, { next: number; max: HostFileMax }>();

function liveHostMax(h: MockHost): HostFileMax {
  const cpus = h.devices?.cpus ?? [];
  let st = hostMaxState.get(h.status.id);
  if (!st) {
    st = {
      next: mockFileStart,
      max: { cpus: cpus.map((c) => ({ id: c.id, temp: null, clock: null })), system: hasSystem(h) ? { load: null, tasks: null } : null },
    };
    hostMaxState.set(h.status.id, st);
  }
  const up = (m: number | null, v: number | null | undefined) => (v === null || v === undefined ? m : m === null ? v : Math.max(m, v));
  const last = lastTime(h);
  for (const t of sampleTimes(h, st.next, last)) {
    cpus.forEach((c, i) => {
      const r = cpuReading(h, c, t);
      const m = st.max.cpus?.[i];
      if (m) {
        m.temp = up(m.temp, r.temp);
        m.clock = up(m.clock, r.clock);
      }
    });
    const sys = st.max.system;
    if (sys) {
      sys.load = up(sys.load, loadAvg(h, t)?.[0]);
      sys.tasks = up(sys.tasks, sysReading(h, t)?.tasks);
    }
  }
  st.next = Math.max(st.next, last + 1);
  return { cpus: (st.max.cpus ?? []).map((c) => ({ ...c })), system: st.max.system ? { ...st.max.system } : null };
}

function liveFileMax(h: MockHost): GPUFileMax[] | undefined {
  const showsData = h.status.state === "connected" || h.status.state === "reconnecting";
  const devs = h.devices?.gpus ?? [];
  if (!showsData || devs.length === 0) {
    return undefined;
  }
  let st = fileMaxState.get(h.status.id);
  if (!st) {
    st = { next: mockFileStart, gpus: devs.map((g) => ({ id: g.id, fields: {} })) };
    fileMaxState.set(h.status.id, st);
  }
  const last = lastTime(h);
  for (const t of sampleTimes(h, st.next, last)) {
    devs.forEach((g, i) => {
      const fields = st.gpus[i].fields;
      for (const f of fileMaxFields) {
        const v = value(h, g, f, t);
        const m = fields[f];
        if (v !== null && (m === undefined || v > m)) {
          fields[f] = v;
        }
      }
    });
  }
  st.next = Math.max(st.next, last + 1);
  return st.gpus.map((g) => ({ id: g.id, fields: { ...g.fields } }));
}

function makeLive(h: MockHost): Live {
  const t = lastTime(h);
  const gpus: LiveGPU[] = (h.devices?.gpus ?? []).map((g) => ({
    id: g.id,
    util: value(h, g, "util", t),
    mem_used: value(h, g, "mem_used", t),
    temp: value(h, g, "temp", t),
    power_w: value(h, g, "power_w", t),
    clock_gpu: value(h, g, "clock_gpu", t),
    clock_mem: value(h, g, "clock_mem", t),
    sm_util: value(h, g, "sm_util", t),
    sm_occupancy: value(h, g, "sm_occupancy", t),
    tensor_util: value(h, g, "tensor_util", t),
    fan: value(h, g, "fan", t),
    enc: 0,
    dec: 0,
    util_computed: g.vendor === "intel",
  }));
  const showsData = h.status.state === "connected" || h.status.state === "reconnecting";
  const has = showsData && !!h.devices;
  return {
    host: h.status.id,
    devices: h.devices,
    conn_start: showsData ? mockConnStart : 0,
    has_sample: has,
    time: t,
    interval_ms: intervalMS,
    gpus,
    cpus: has ? (h.devices?.cpus ?? []).map((c) => cpuReading(h, c, t)) : null,
    memory: has ? memReading(h, t) : null,
    load_avg: has ? loadAvg(h, t) : null,
    system: has ? sysReading(h, t) : null,
    processes: has ? processesOf(h, t) : null,
  };
}

// gp 為程序在一張 GPU 上的用量.
function gp(gpu: number, util: number | null, mem: number | null) {
  return { gpu, util, mem };
}

// proc 組出一列程序; gpus 的合計依後端的規則算出, 任一張取不到時合計為 null.
function proc(pid: number, start: number | null, user: string, cmd: string, cpuUtil: number | null, cpuMem: number | null, gpus: { gpu: number; util: number | null; mem: number | null }[] = []): Process {
  const sum = (f: "util" | "mem") => (gpus.length === 0 || gpus.some((g) => g[f] === null) ? null : gpus.reduce((a, g) => a + (g[f] as number), 0));
  return { pid, start_time: start, user, cmd, cpu_util: cpuUtil, cpu_mem: cpuMem, gpus, gpu_util: sum("util"), gpu_mem: sum("mem") };
}

const daemonCmds = [
  "/usr/lib/systemd/systemd-journald",
  "/usr/sbin/sshd -D",
  "/usr/bin/containerd",
  "[kworker/u512:3-events_unbound]",
  "/usr/bin/dockerd -H fd://",
  "/usr/lib/postgresql/16/bin/postgres -D /var/lib/postgresql/16/main",
  "bash",
  "tmux new -s train",
  "/usr/bin/python3 /usr/bin/networkd-dispatcher",
  "node /home/kchen/.vscode-server/bin/out/server-main.js",
];
const daemonUsers = ["root", "root", "root", "sweetener", "mlin", "kchen", "postgres", "gdm"];

// processesOf 回傳假主機在時刻 t 的程序列表. 主要主機有使用 GPU 的程序, 使用兩張 GPU 的
// 程序, 只出現於 GPU 程序列表的程序 (沒有啟動時刻) 與約三百個未使用 GPU 的程序.
function processesOf(h: MockHost, t: number): Process[] {
  const w = (k: number) => Math.round(100 * wave(t, h.seed * 7 + k, 11));
  if (h.seed === 1) {
    const list: Process[] = [
      proc(48211, 9100211, "sweetener", "python train.py --config configs/vit_l.yaml", 350 + w(1), 38.2 * GiB, [gp(0, 80, 41.8 * GiB)]),
      proc(48377, 9100377, "mlin", "python -m vllm.entrypoints.openai.api_server", 104, 12.4 * GiB, [gp(0, 7, 16.6 * GiB)]),
      proc(51902, 9101902, "sweetener", "python eval.py --ckpt runs/1104/last.pt --data /mnt/datasets/imagenet-21k/train --workers 32 --batch-size 256 --precision bf16 --log-dir /home/sweetener/experiments/2026-11/vit_l_eval_run_0042", 96, 21.0 * GiB, [gp(1, 34, 22.1 * GiB)]),
      proc(2217, 1200, "root", "/usr/lib/xorg/Xorg", 1, 182 * MiB, [gp(2, null, null)]),
      proc(50871, 9100871, "mlin", "python -u /home/mlin/experiments/finetune/run_finetune.py --config configs/lora_r64.yaml --output-dir /data/mlin/runs/1104 --resume latest", 210, 30.5 * GiB, [gp(0, 41, 21.3 * GiB), gp(1, 38, 20.9 * GiB)]),
      proc(49102, 9099102, "Kchen", "jupyter-lab --no-browser --port 8890", 0, 512 * MiB, [gp(0, 2, 3.2 * GiB)]),
      proc(52310, null, "kchen", "Python bench/matmul.py --size 8192", null, null, [gp(1, 0, 812 * MiB)]),
      proc(3150, 1650, "gdm", "/usr/bin/gnome-shell", 3, 402 * MiB, [gp(2, null, null)]),
      proc(53001, 9103001, "sweetener", "python -c 'import time; time.sleep(1e9)'", null, 18 * MiB),
    ];
    for (let i = 0; i < 300; i++) {
      const pid = 100 + i * 37;
      list.push(proc(pid, 500 + i, daemonUsers[i % daemonUsers.length], daemonCmds[i % daemonCmds.length], i % 5 === 0 ? w(i) % 30 : 0, (4 + (i % 50) * 3) * MiB));
    }
    return list.sort((a, b) => a.pid - b.pid);
  }
  if (h.seed === 2) {
    // 協定版本 1 的主機只有 GPU 程序列表, 程序沒有啟動時刻.
    return [proc(9921, null, "alice", "python finetune.py --epochs 40", null, null, [gp(0, 95, 21.2 * GiB)])];
  }
  if (h.seed === 5) {
    return [
      proc(4410, 77001, "erin", "make -j32", 2950 + w(2), 2.1 * GiB),
      proc(1, 1, "root", "/sbin/init", 0, 12 * MiB),
      proc(812, 300, "root", "/usr/sbin/sshd -D", 0, 9 * MiB),
    ];
  }
  return [];
}

interface QueryGap {
  start: number;
  end: number;
  reason: "unknown" | "not_connected" | "error" | "disconnect";
  message?: string;
}

// Track 為查詢結果中的一條曲線與其數值函數.
interface Track {
  fn: (t: number) => number | null;
  put: (res: QueryResult, d: SeriesData) => void;
}

// tracksOf 列出查詢結果的各條曲線: 各 GPU 的 fields, 各實體 CPU 的 UTIL, 所請求且存在的邏輯
// CPU, 以及記憶體的 RAM 佔比.
function tracksOf(h: MockHost, fields: Field[], logical: number[]): Track[] {
  const out: Track[] = [];
  for (const g of h.devices?.gpus ?? []) {
    for (const f of fields) {
      out.push({
        fn: (t) => value(h, g, f, t),
        put: (res, d) => {
          let c = res.gpus?.find((x) => x.id === g.id);
          if (!c) {
            c = { id: g.id, fields: {} };
            res.gpus?.push(c);
          }
          c.fields[f] = d;
        },
      });
    }
  }
  const cpus = h.devices?.cpus ?? [];
  const cpuOf = (res: QueryResult, id: number) => {
    let x = res.cpus?.find((c) => c.id === id);
    if (!x) {
      x = { id, util: null };
      res.cpus?.push(x);
    }
    return x;
  };
  for (const c of cpus) {
    out.push({ fn: (t) => cpuReading(h, c, t).util, put: (res, d) => (cpuOf(res, c.id).util = d) });
    out.push({ fn: (t) => cpuReading(h, c, t).temp ?? null, put: (res, d) => (cpuOf(res, c.id).temp = d) });
    out.push({ fn: (t) => cpuReading(h, c, t).clock ?? null, put: (res, d) => (cpuOf(res, c.id).clock = d) });
  }
  for (const id of logical) {
    if (cpus.some((c) => c.logical_cpus.includes(id))) {
      out.push({
        fn: (t) => logicalValue(h, id, t),
        put: (res, d) => {
          if (res.logical_cpus) {
            res.logical_cpus[String(id)] = d;
          }
        },
      });
    }
  }
  if (h.mem) {
    out.push({ fn: (t) => memReading(h, t)?.percent ?? null, put: (res, d) => (res.memory = { ...res.memory, ram: d }) });
    out.push({ fn: (t) => memReading(h, t)?.swap_percent ?? null, put: (res, d) => (res.memory = { ram: null, ...res.memory, swap: d }) });
  }
  if (hasSystem(h)) {
    const sys = (key: keyof SystemCurves, f: (s: SystemReading) => number | null): Track => ({
      fn: (t) => {
        const s = sysReading(h, t);
        return s ? f(s) : null;
      },
      put: (res, d) => {
        res.system = { pressure_cpu: null, pressure_io: null, pressure_memory: null, ...res.system, [key]: d };
      },
    });
    out.push(sys("pressure_cpu", (s) => s.pressure_cpu));
    out.push(sys("pressure_io", (s) => s.pressure_io));
    out.push(sys("pressure_memory", (s) => s.pressure_memory));
    out.push({
      fn: (t) => loadAvg(h, t)?.[0] ?? null,
      put: (res, d) => {
        res.system = { pressure_cpu: null, pressure_io: null, pressure_memory: null, ...res.system, load1: d };
      },
    });
    out.push(sys("tasks", (s) => s.tasks));
  }
  return out;
}

// query 依 internal/history 的規則產生查詢結果: 取樣筆數不多於 width 時回傳原始取樣點,
// 否則把 [from, to] 均分為 width 個像素範圍取最大, 最小與平均; stats 為真時另附統計.
function query(
  h: MockHost,
  from: number,
  to: number,
  width: number,
  fields: Field[],
  logical: number[],
  stats = false,
  times: number[] = sampleTimes(h, from, to),
  gaps: QueryGap[] = gapsOf(h, from, to),
  readings = false,
): QueryResult {
  const tracks = tracksOf(h, fields, logical);
  const binned = times.length > width;
  const between = (a: number, b: number) => gaps.some((g) => a <= g.start && b >= g.end);
  const last = times.length > 0 ? times[times.length - 1] : 0;
  const base = (): QueryResult => ({
    from,
    to,
    width,
    binned,
    samples: times.length,
    last,
    times: [],
    breaks: [],
    gpus: [] as GPUCurves[],
    cpus: [],
    logical_cpus: {},
    memory: null,
    system: null,
    gaps,
  });
  if (!binned) {
    const res = base();
    res.times = times;
    for (let i = 0; i + 1 < times.length; i++) {
      if (between(times[i], times[i + 1])) {
        res.breaks?.push(i);
      }
    }
    for (const tr of tracks) {
      tr.put(res, { avg: times.map(tr.fn) });
    }
    if (readings) {
      res.readings = readingSeries(h, (fn) => times.map(fn));
    }
    return res;
  }
  const span = to - from + 1;
  const binOf = (t: number) => Math.floor(((t - from) * width) / span);
  const res = base();
  res.times = Array.from({ length: width }, (_, i) => from + Math.ceil((i * span) / width));
  const counts = new Array<number>(width).fill(0);
  let prev = -1;
  for (const t of times) {
    const b = binOf(t);
    counts[b]++;
    if (prev >= 0 && b === binOf(prev) + 1 && between(prev, t)) {
      res.breaks?.push(b - 1);
    }
    prev = t;
  }
  if (stats) {
    res.counts = counts;
  }
  for (const tr of tracks) {
    const sum = new Array<number>(width).fill(0);
    const count = new Array<number>(width).fill(0);
    const min: (number | null)[] = new Array(width).fill(null);
    const max: (number | null)[] = new Array(width).fill(null);
    for (const t of times) {
      const v = tr.fn(t);
      if (v === null) {
        continue;
      }
      const b = binOf(t);
      min[b] = count[b] === 0 ? v : Math.min(min[b] as number, v);
      max[b] = count[b] === 0 ? v : Math.max(max[b] as number, v);
      sum[b] += v;
      count[b]++;
    }
    const avg = sum.map((x, i) => (count[i] === 0 ? null : x / count[i]));
    tr.put(res, stats ? { avg, min, max, sum, count } : { avg, min, max });
  }
  if (readings) {
    res.readings = readingSeries(h, (fn) => {
      const sum = new Array<number>(width).fill(0);
      const count = new Array<number>(width).fill(0);
      for (const t of times) {
        const v = fn(t);
        if (v !== null) {
          sum[binOf(t)] += v;
          count[binOf(t)]++;
        }
      }
      return sum.map((x, i) => (count[i] === 0 ? null : x / count[i]));
    });
  }
  return res;
}

// readingSeries 依 internal/history 的 ReadingSeries 產生讀數序列; avg 把一個逐時刻的數值函數
// 換算為與查詢結果的點對應的平均值.
function readingSeries(h: MockHost, avg: (fn: (t: number) => number | null) => (number | null)[]): ReadingSeries {
  const logical: Record<string, (number | null)[]> = {};
  for (const c of h.devices?.cpus ?? []) {
    for (const id of c.logical_cpus) {
      logical[String(id)] = avg((t) => logicalValue(h, id, t));
    }
  }
  const out: ReadingSeries = { logical_cpus: logical };
  if (h.mem) {
    out.mem_total = avg((t) => memReading(h, t)?.total ?? null);
    out.mem_used = avg((t) => memReading(h, t)?.used ?? null);
    out.mem_shared = avg((t) => memReading(h, t)?.shared ?? null);
    out.mem_compressed = avg((t) => memReading(h, t)?.compressed ?? null);
    out.mem_buffers = avg((t) => memReading(h, t)?.buffers ?? null);
    out.mem_cache = avg((t) => memReading(h, t)?.cache ?? null);
    out.swap_total = avg((t) => memReading(h, t)?.swap_total ?? null);
    out.swap_used = avg((t) => memReading(h, t)?.swap_used ?? null);
    out.swap_percent = avg((t) => memReading(h, t)?.swap_percent ?? null);
    out.load1 = avg((t) => loadAvg(h, t)?.[0] ?? null);
    out.load5 = avg((t) => loadAvg(h, t)?.[1] ?? null);
    out.load15 = avg((t) => loadAvg(h, t)?.[2] ?? null);
  }
  if (hasSystem(h)) {
    out.pressure_cpu = avg((t) => sysReading(h, t)?.pressure_cpu ?? null);
    out.pressure_io = avg((t) => sysReading(h, t)?.pressure_io ?? null);
    out.pressure_memory = avg((t) => sysReading(h, t)?.pressure_memory ?? null);
    out.tasks = avg((t) => sysReading(h, t)?.tasks ?? null);
    out.uptime = avg((t) => sysReading(h, t)?.uptime ?? null);
  }
  return out;
}

function find(id: string): MockHost {
  const h = hosts.find((x) => x.status.id === id);
  if (!h) {
    throw fail("not-found", `Host ${id} not found`);
  }
  return h;
}

function idOf(c: HostConn): string {
  return c.user ? `${c.user}@${c.addr}` : c.addr;
}


// 記錄檔的假資料. 時刻為本機時區的固定日期.
interface MockRecording {
  path: string;
  host: string;
  start: number;
  end: number;
  size: number;
  active: boolean;
  gaps: QueryGap[];
  description: string;
}

function at(y: number, mo: number, d: number, h: number, mi: number, sec: number): number {
  return new Date(y, mo - 1, d, h, mi, sec).getTime() * 1000;
}

const MB = 1024 * 1024;

function rec(host: string, file: string, start: number, end: number, sizeMB: number, active = false, gaps: QueryGap[] = [], description = ""): MockRecording {
  return { path: `/data/history/${host}/${file}.perfrec`, host, start, end, size: Math.round(sizeMB * MB), active, gaps, description };
}

const sw = "sweetener@10.90.20.55";
const al = "alice@gpu-lab-02";
const bo = "bob@render-farm";
const er = "erin@build-01";
const fr = "frank@dgx-20";
const recordings: MockRecording[] = scenario === "empty" ? [] : [
  rec(sw, "20261105-091240", at(2026, 11, 5, 9, 12, 40), at(2026, 11, 5, 14, 32, 40), 1.0, true, [], "Nightly baseline run, no other jobs"),
  rec(sw, "20261104-200211", at(2026, 11, 4, 20, 2, 11), at(2026, 11, 4, 23, 47, 30), 0.7, false, [
    { start: at(2026, 11, 4, 21, 15, 0), end: at(2026, 11, 4, 21, 19, 12), reason: "disconnect", message: "connection timed out" },
  ], "ResNet-50 訓練，batch 256，混合精度"),
  rec(sw, "20261103-083002", at(2026, 11, 3, 8, 30, 2), at(2026, 11, 4, 18, 11, 54), 6.2, false, [], "資料前處理壓力測試，8 個 worker"),
  rec(sw, "20261028-100517", at(2026, 10, 28, 10, 5, 17), at(2026, 11, 2, 22, 40, 9), 241.9),
  rec(sw, "20261027-164451", at(2026, 10, 27, 16, 44, 51), at(2026, 10, 27, 19, 2, 33), 18.5, false, [], "驅動程式 570.86 升級後的回歸測試，三張 GPU 同時執行推論與訓練工作並比較升級前後的效能差異，另記錄風扇轉速與功耗是否有異常，共執行三輪，每輪間隔十分鐘"),
  rec(al, "20261105-135803", at(2026, 11, 5, 13, 58, 3), at(2026, 11, 5, 14, 32, 3), 0.2, true),
  rec(al, "20261104-210540", at(2026, 11, 4, 21, 5, 40), at(2026, 11, 4, 22, 10, 2), 0.3),
  rec(al, "20261030-090012", at(2026, 10, 30, 9, 0, 12), at(2026, 11, 3, 17, 26, 45), 131.1),
  rec(bo, "20261101-112035", at(2026, 11, 1, 11, 20, 35), at(2026, 11, 2, 7, 48, 10), 12.8),
  rec(er, "20261105-100000", at(2026, 11, 5, 10, 0, 0), at(2026, 11, 5, 12, 0, 0), 3.4),
  rec(fr, "20261105-080000", at(2026, 11, 5, 8, 0, 0), at(2026, 11, 5, 12, 0, 0), 12.4, false, [], "20 張 GPU 的長時間訓練"),
];
const skippedRecordings: SkippedRecording[] = scenario === "empty" ? [] : [
  { path: `/data/history/${sw}/20260920-101010.perfrec`, size: 2048, error: "unsupported format version 3" },
  { path: `/data/history/${bo}/20260921-090000.perfrec`, size: 0, error: "file is truncated before the end of the header" },
];

// bigHost 為只存在於記錄檔的主機, 有 20 張 GPU, 用於檢視裁剪確認視窗預覽區的捲動. 不列於側欄, 因此
// 不改變 host=<n> 的對應.
const bigHost: MockHost = {
  status: status("frank@dgx-20", "dgx-20", "frank", "disconnected"),
  devices: devices(
    "dgx-20",
    Array.from({ length: 20 }, (_, i) => nvidia(i, "NVIDIA H100 80GB HBM3", 80 * GiB, 700, 1980, 2619, true)),
    hybridCPUs,
  ),
  mem: { total: 2000 * GiB, swap: 8 * GiB },
  lastAgo: 0,
  seed: 6,
};
function hostOfRecording(r: MockRecording): MockHost {
  if (r.host === fr) {
    return bigHost;
  }
  return hosts.find((x) => x.status.id === r.host) ?? hosts[0];
}

function recGroups(): RecordingGroup[] {
  const out: RecordingGroup[] = [];
  for (const host of [sw, al, bo, er, fr]) {
    const files = recordings
      .filter((r) => r.host === host)
      .sort((a, b) => a.start - b.start)
      .map((r) => ({
        path: r.path,
        name: r.path.split("/").pop() ?? r.path,
        start: r.start,
        end: r.end,
        has_data: true,
        size: r.size,
        num_gpus: hostOfRecording(r).devices?.gpus.length ?? 0,
        active: r.active,
        description: r.description,
      }));
    if (files.length > 0) {
      out.push({ host, files, total_size: files.reduce((n, f) => n + f.size, 0) });
    }
  }
  return out;
}

function findRecording(path: string): MockRecording {
  const r = recordings.find((x) => x.path === path);
  if (!r) {
    throw fail("not-found", `${path} not found`);
  }
  return r;
}

function recordingInfo(r: MockRecording): RecordingInfo {
  const h = hostOfRecording(r);
  return {
    path: r.path,
    host: r.host,
    devices: h.devices ?? devices(r.host, []),
    start: r.start,
    end: r.end,
    has_data: true,
    active: r.active,
    description: r.description,
  };
}

// recordingStep 為假記錄檔的取樣間隔 (微秒), 使每個記錄檔約有 30000 筆取樣.
function recordingStep(r: MockRecording): number {
  return Math.max(1e6, Math.ceil((r.end - r.start) / 30000 / 1e6) * 1e6);
}

function recordingTimes(r: MockRecording, from: number, to: number): number[] {
  const step = recordingStep(r);
  const times: number[] = [];
  for (let t = Math.ceil(Math.max(from, r.start) / step) * step; t <= Math.min(to, r.end); t += step) {
    if (!r.gaps.some((g) => t > g.start && t < g.end)) {
      times.push(t);
    }
  }
  return times;
}

function recordingQuery(r: MockRecording, from: number, to: number, width: number, fields: Field[], logical: number[], readings: boolean): QueryResult {
  return query(hostOfRecording(r), from, to, width, fields, logical, false, recordingTimes(r, from, to), r.gaps, readings);
}

const maximaFields: Field[] = ["util", "sm_util", "sm_occupancy", "tensor_util", "mem_used", "temp", "fan", "power_w", "clock_gpu", "clock_mem"];

// maxOf 依 internal/history 的規則求一項數值於整個記錄檔的最大值: 出現處為數值等於最大值
// 的連續取樣, 中間隔著無資料時段即分為兩處. total 為記憶體與 swap 於最大值時刻的總量.
function maxOf(r: MockRecording, times: number[], fn: (t: number) => number | null, total?: (t: number) => number | null): FieldMax | null {
  let m: FieldMax | null = null;
  let prev = -1;
  for (const t of times) {
    const v = fn(t);
    const broken = prev >= 0 && r.gaps.some((x) => prev <= x.start && t >= x.end);
    const last = m?.runs[m.runs.length - 1];
    if (v === null) {
      prev = -1;
      continue;
    }
    if (!m || v > m.value) {
      m = total ? { value: v, runs: [[t, t]], total: total(t) } : { value: v, runs: [[t, t]] };
    } else if (v === m.value) {
      if (last && last[1] === prev && !broken) {
        last[1] = t;
      } else {
        m.runs.push([t, t]);
      }
    }
    prev = t;
  }
  return m;
}

function recordingMaxima(r: MockRecording): RecordingMaxima {
  const h = hostOfRecording(r);
  const times = recordingTimes(r, r.start, r.end);
  const gpus = (h.devices?.gpus ?? []).map((g) => {
    const fields: Partial<Record<Field, FieldMax>> = {};
    for (const f of maximaFields) {
      const m = maxOf(r, times, (t) => value(h, g, f, t));
      if (m) {
        fields[f] = m;
      }
    }
    return { id: g.id, fields };
  });
  const cpus = (h.devices?.cpus ?? []).map((c) => ({
    id: c.id,
    util: maxOf(r, times, (t) => cpuReading(h, c, t).util),
    temp: maxOf(r, times, (t) => cpuReading(h, c, t).temp ?? null),
    clock: maxOf(r, times, (t) => cpuReading(h, c, t).clock ?? null),
  }));
  const memory = h.mem
    ? {
        mem: maxOf(r, times, (t) => memReading(h, t)?.used ?? null, () => h.mem?.total ?? null),
        swap: h.mem.swap > 0 ? maxOf(r, times, (t) => memReading(h, t)?.swap_used ?? null, () => h.mem?.swap ?? null) : maxOf(r, times, () => 0, () => 0),
      }
    : null;
  const system = hasSystem(h)
    ? {
        pressure_cpu: maxOf(r, times, (t) => sysReading(h, t)?.pressure_cpu ?? null),
        pressure_io: maxOf(r, times, (t) => sysReading(h, t)?.pressure_io ?? null),
        pressure_memory: maxOf(r, times, (t) => sysReading(h, t)?.pressure_memory ?? null),
        load: maxOf(r, times, (t) => loadAvg(h, t)?.[0] ?? null),
        tasks: maxOf(r, times, (t) => sysReading(h, t)?.tasks ?? null),
      }
    : null;
  return { system, cpus, memory, gpus };
}

// recordingSample 回傳時刻不晚於 t 的最近一筆取樣, 規則與 internal/history 的 SampleAt 相同.
function recordingSample(r: MockRecording, t: number): RecordedSample | null {
  const step = recordingStep(r);
  const at = Math.min(r.end, Math.floor(t / step) * step);
  if (at < r.start || t - at > 2 * step || r.gaps.some((g) => at < g.end && t > g.start)) {
    return null;
  }
  const h = hostOfRecording(r);
  return {
    time: at,
    gpus: (h.devices?.gpus ?? []).map((g) => ({
      id: g.id,
      util: value(h, g, "util", at),
      mem_used: value(h, g, "mem_used", at),
      temp: value(h, g, "temp", at),
      fan: value(h, g, "fan", at),
      power_w: value(h, g, "power_w", at),
      clock_gpu: value(h, g, "clock_gpu", at),
      clock_mem: value(h, g, "clock_mem", at),
      sm_util: value(h, g, "sm_util", at),
      sm_occupancy: value(h, g, "sm_occupancy", at),
      tensor_util: value(h, g, "tensor_util", at),
    })),
    cpus: (h.devices?.cpus ?? []).map((c) => cpuReading(h, c, at)),
    memory: memReading(h, at),
    load_avg: loadAvg(h, at),
    system: sysReading(h, at),
  };
}

function recordingProcesses(r: MockRecording, t: number): RecordedProcesses | null {
  if (t < r.start) {
    return null;
  }
  const at = Math.floor(Math.min(t, r.end) / 4e6) * 4e6;
  return { time: at, processes: processesOf(hostOfRecording(r), at) };
}

if (live) {
  window.setInterval(() => {
    for (const h of hosts) {
      if (h.status.state === "connected" && h.devices) {
        emit("monitor:sample", makeLive(h));
      }
    }
  }, intervalMS);
}

// mock 供預覽頁觸發事件, 例如輸入要求與錯誤視窗.
export const mock = {
  emit,
  hosts,
  // lastImage 為最近一次 saveImage 收到的 PNG (base64), 供預覽頁顯示匯出的圖片.
  lastImage: null as string | null,
};

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

// fileStamp 回傳記錄檔檔名中的時刻 YYYYMMDD-HHMMSS (本機時區).
function fileStamp(us: number): string {
  const d = new Date(us / 1000);
  return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
}

// trim 依 internal/history 的規則裁剪假記錄檔: 保留時刻在 [from, to] 內的取樣.
function trim(path: string, from: number, to: number, mode: TrimMode, description: string): string {
  const r = findRecording(path);
  const times = recordingTimes(r, from, to);
  if (times.length === 0) {
    throw fail("invalid", "no samples in the range");
  }
  if (mode === "replace" && r.active) {
    throw fail("active", "the recording is being written");
  }
  if (params.get("trimfail") === "1") {
    throw fail("failed", "write /data/history: no space left on device");
  }
  const start = times[0];
  const end = times[times.length - 1];
  const next: MockRecording = {
    ...r,
    path: `/data/history/${r.host}/${fileStamp(start)}.perfrec`,
    start,
    end,
    active: false,
    size: Math.max(1024, Math.round((r.size * (end - start)) / Math.max(1, r.end - r.start))),
    gaps: r.gaps.filter((g) => g.start >= start && g.end <= end),
    description: mode === "save_as" ? description : r.description,
  };
  if (mode === "replace") {
    recordings.splice(recordings.indexOf(r), 1);
  }
  recordings.push(next);
  return next.path;
}

export const backend: Backend = {
  async hosts() {
    return hosts.map((h) => ({ ...h.status }));
  },
  async addHost(conn) {
    if (!conn.user) {
      throw fail("user-required", `No user name is specified for ${conn.addr} in the form or in the SSH configuration`);
    }
    const id = idOf(conn);
    if (hosts.some((h) => h.status.id === id)) {
      throw fail("duplicate", `${id} already exists`);
    }
    const h: MockHost = { status: status(id, conn.addr, conn.user, "disconnected"), devices: null, lastAgo: 0, seed: 6 };
    Object.assign(h.status, conn);
    hosts.push(h);
    return { ...h.status };
  },
  async updateHost(id, conn) {
    const h = find(id);
    if (h.status.state !== "disconnected") {
      throw fail("busy", `Disconnect ${id} before editing it`);
    }
    if (!conn.user) {
      throw fail("user-required", `No user name is specified for ${conn.addr} in the form or in the SSH configuration`);
    }
    Object.assign(h.status, conn, { id: idOf(conn), name: idOf(conn) });
    return { ...h.status };
  },
  async removeHost(id) {
    const i = hosts.findIndex((h) => h.status.id === id);
    if (i >= 0) {
      hosts.splice(i, 1);
    }
  },
  async connect(id) {
    const h = find(id);
    h.status = { ...h.status, state: "connecting", reason: "" };
    emit("monitor:host", { ...h.status });
  },
  async disconnect(id) {
    const h = find(id);
    h.status = { ...h.status, state: "disconnected", reason: "", retries: 0 };
    emit("monitor:host", { ...h.status });
  },
  async answerPrompt() {},
  async cancelPrompt() {},
  async answerHostKey() {},
  async answerKeySetup() {},
  async confirmUpload() {},
  async liveAll() {
    return hosts.map(makeLive);
  },
  async live(id) {
    return makeLive(find(id));
  },
  async query(id, from, to, width, fields, logical, stats, readings) {
    const h = find(id);
    const res = query(h, from, to, width, fields, logical, stats, undefined, undefined, readings);
    const fileMax = liveFileMax(h);
    return fileMax ? { ...res, file_max: fileMax, file_max_host: liveHostMax(h) } : res;
  },
  async chooseKeyFile() {
    return "~/.ssh/lab_ed25519";
  },
  async sshConfigDefaults(addr) {
    if (addr === "lab-gpu") {
      return { port: 2222, key_file: "~/.ssh/lab_ed25519", identities_only: true, identities_only_set: true, warnings: [] };
    }
    if (addr === "bad-config") {
      return { port: 0, key_file: "", identities_only: false, identities_only_set: false, warnings: ["line 12: unsupported option \"Foo\" is ignored"] };
    }
    return { port: 0, key_file: "", identities_only: false, identities_only_set: false, warnings: [] };
  },
  async recordings() {
    return { hosts: recGroups(), skipped: skippedRecordings.map((x) => ({ ...x })) };
  },
  async deleteRecordings(paths) {
    return paths.map((path) => {
      const i = recordings.findIndex((r) => r.path === path);
      if (i >= 0 && recordings[i].active) {
        return { path, code: "active" as const, error: "the recording is being written" };
      }
      if (i >= 0) {
        recordings.splice(i, 1);
        return { path, code: "" as const, error: "" };
      }
      const k = skippedRecordings.findIndex((x) => x.path === path);
      if (k >= 0) {
        skippedRecordings.splice(k, 1);
        return { path, code: "" as const, error: "" };
      }
      return { path, code: "not-found" as const, error: "no such file" };
    });
  },
  async recordingInfo(path) {
    return recordingInfo(findRecording(path));
  },
  async setDescription(path, description) {
    if (params.get("descfail") === "1") {
      throw fail("failed", "write /data/history: permission denied");
    }
    findRecording(path).description = description.replace(/[\r\n\t]/g, " ").trim();
  },
  async trimRecording(path, from, to, mode, description) {
    return trim(path, from, to, mode, description);
  },
  async saveImage(pngBase64, defaultName) {
    mock.lastImage = pngBase64;
    console.log(`save image ${defaultName}: ${pngBase64.length} chars`);
    return `/Users/demo/Pictures/${defaultName}`;
  },
  async releaseRecording() {},
  async queryRecording(path, from, to, width, fields, logical, readings) {
    return recordingQuery(findRecording(path), from, to, width, fields, logical, readings);
  },
  async processesAt(path, t) {
    return recordingProcesses(findRecording(path), t);
  },
  async maxima(path) {
    return recordingMaxima(findRecording(path));
  },
  async sampleAt(path, t) {
    return recordingSample(findRecording(path), t);
  },
  async getSettings() {
    return structuredClone(settings);
  },
  async choices() {
    return choices;
  },
  async setAppearance() {},
  async setLanguage() {},
  async setSizeUnits(v) {
    settings.size_units = v;
  },
  async setCardsPerRow(n) {
    settings.cards_per_row = n;
  },
  async setCurves() {},
  async setSystemCurves() {},
  async setCPUCurves() {},
  async setMemoryCurves() {},
  async setScaleCurve() {},
  async setChartsHidden(hidden) {
    settings.charts_hidden = hidden;
  },
  async setReadoutBars(on) {
    settings.readout_bars = on;
  },
  async setLineWidth(w) {
    settings.line_width = w;
  },
  async setSidebarCollapsed(collapsed) {
    settings.sidebar_collapsed = collapsed;
  },
  async setHiddenDevices(hostID, hidden) {
    settings.hidden_devices = { ...(settings.hidden_devices ?? {}), [hostID]: hidden };
  },
  async setLogicalCPUCurves(hostID, ids) {
    settings.logical_cpu_curves = { ...(settings.logical_cpu_curves ?? {}), [hostID]: ids };
  },
  async setProcessesCollapsed(hostID, collapsed) {
    const rest = (settings.collapsed_procs ?? []).filter((id) => id !== hostID);
    settings.collapsed_procs = collapsed ? [...rest, hostID].sort() : rest;
  },
  async setMaximaCollapsed(hostID, collapsed) {
    const rest = (settings.collapsed_maxima ?? []).filter((id) => id !== hostID);
    settings.collapsed_maxima = collapsed ? [...rest, hostID].sort() : rest;
  },
  async setProcessSort(hostID, sort) {
    const all = { ...(settings.proc_sorts ?? {}) };
    if (sort.column === "pid" && sort.order === "asc") {
      delete all[hostID];
    } else {
      all[hostID] = sort;
    }
    settings.proc_sorts = all;
  },
  async setRecordingsHost(host) {
    settings.recordings_host = host;
  },
  async setExportImage(v) {
    settings.export_image = v;
  },
  async setProcessFilter(hostID, filter) {
    const all = { ...(settings.proc_filters ?? {}) };
    if ((filter.gpus?.length ?? 0) === 0 && !filter.no_gpu && filter.user === "" && filter.command === "") {
      delete all[hostID];
    } else {
      all[hostID] = filter;
    }
    settings.proc_filters = all;
  },
  async about() {
    const windows = params.get("platform") === "windows";
    return {
      name: "Remote System Monitor",
      version: "0.1.0+3f2a9c1",
      build_date: "2026-11-05T10:42:17+08:00",
      go_version: "go1.26.0",
      os_name: windows ? "Windows 11 Pro" : "macOS",
      os_version: windows ? "25H2" : "15.6",
      os_build: windows ? "26200.9457" : "",
      platform: windows ? "windows/amd64" : "darwin/arm64",
      webview2_version: windows ? "142.0.3595.53" : "",
    };
  },
  async confirmQuit() {},
  async copyText(text) {
    console.log(`copy:\n${text}`);
  },
  async openURL(url) {
    console.log(`open: ${url}`);
  },
  on(name, cb) {
    let set = listeners.get(name);
    if (!set) {
      set = new Set();
      listeners.set(name, set);
    }
    const l = cb as Listener;
    set.add(l);
    return () => set.delete(l);
  },
};
