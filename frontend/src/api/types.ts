// 前端使用的後端資料型別. 結構與 frontend/bindings/ 下自動產生的型別相同, 但以字串
// 聯集取代列舉, 使預覽頁的假資料與程式內的字面值可直接使用.

export type HostState = "disconnected" | "connecting" | "connected" | "reconnecting";

export type Appearance = "system" | "light" | "dark";
export type Language = "en" | "zh-TW";
export type SizeUnits = "binary" | "decimal";
export type Curve = "util" | "sm_util" | "sm_occupancy" | "tensor_util" | "mem" | "temp" | "fan" | "power";
// SystemCurve, CPUCurve 與 MemoryCurve 依序為系統小卡, CPU 小卡與記憶體小卡曲線圖可畫的曲線.
// ScaleKind 為有換算曲線的小卡種類, 右側刻度所屬的曲線依此種類各記住一條.
export type SystemCurve = "pressure_cpu" | "pressure_io" | "pressure_memory" | "load" | "tasks";
export type CPUCurve = "util" | "temp";
export type MemoryCurve = "ram" | "swap";
export type ScaleKind = "system" | "cpu" | "gpu";
export type Field =
  | "util"
  | "sm_util"
  | "sm_occupancy"
  | "tensor_util"
  | "mem_used"
  | "temp"
  | "power_w"
  | "clock_gpu"
  | "clock_mem"
  | "fan"
  | "enc"
  | "dec";

export type ErrorKind =
  | "connect"
  | "auth"
  | "host-key"
  | "platform"
  | "upload"
  | "exec"
  | "protocol-too-new"
  | "config"
  | "first-message"
  | "protocol-mismatch";

export type ErrorCode =
  | "invalid"
  | "not-found"
  | "duplicate"
  | "user-required"
  | "busy"
  | "active"
  | "failed"
  | "closed";

// HostConn 為主機表單的欄位. port 為 0 表示留空 (以 22 連線); key_file 留空表示只用預設
// 名稱的金鑰檔; identities_only 為真表示只使用 key_file 指定的金鑰檔.
export interface HostConn {
  addr: string;
  port: number;
  user: string;
  key_file: string;
  identities_only: boolean;
}

// SSHConfigDefaults 為 ~/.ssh/config 對某個位址的設定. port 為 0 與 key_file 為空字串
// 表示無設定; identities_only_set 為真表示 identities_only 取自設定檔. warnings 為略過的
// 問題, 每則一個, 為英文.
export interface SSHConfigDefaults {
  port: number;
  key_file: string;
  identities_only: boolean;
  identities_only_set: boolean;
  warnings: string[];
}

export interface HostStatus extends HostConn {
  id: string;
  name: string;
  state: HostState;
  reason: string;
  retries: number;
  max_retries: number;
  retry_error: string;
  recording: string;
}

export interface Device {
  id: number;
  vendor: string;
  name: string;
  mem_total?: number | null;
  uuid?: string;
  power_max_w?: number | null;
  clock_gpu_max?: number | null;
  clock_mem_max?: number | null;
  // gpm 為該 GPU 是否支援 GPM; 缺少, null 或 false 皆視為不支援.
  gpm?: boolean | null;
  pci_vendor: string;
  pci_device: string;
  pci_subsys_vendor: string;
  pci_subsys_device: string;
}

// CPU 為 devices 訊息內一顆實體 CPU. logical_cpus 為所含邏輯 CPU 的全域編號, 遞增;
// p_cores 與 e_cores 為效能核心與節能核心的邏輯 CPU 編號, 沒有核心類型的資訊時省略. temp 為
// 是否有溫度來源, 省略表示沒有.
export interface CPU {
  id: number;
  name?: string;
  logical_cpus: number[];
  p_cores?: number[];
  e_cores?: number[];
  temp?: boolean;
}

// Devices 為 devices 訊息. cpus 於協定版本 1 與讀不到 CPU 資訊時省略; 記憶體只於協定版本
// 2 以上存在.
export interface Devices {
  type: string;
  protocol: number;
  version: string;
  hostname: string;
  cpus?: CPU[] | null;
  gpus: Device[];
}

// CPUReading 為一顆實體 CPU 某一筆取樣的讀數. logical[k] 對應 devices 訊息該實體 CPU 的
// logical_cpus[k], 沒有使用率者為 null. temp 為封裝溫度 (攝氏度), clock 為時脈 (MHz), 沒有數值
// 時省略.
export interface CPUReading {
  id: number;
  util: number | null;
  logical: (number | null)[];
  temp?: number | null;
  clock?: number | null;
}

// MemoryReading 為記憶體與 swap 的讀數, 用量與總量的單位為位元組. percent 為 RAM 的佔比,
// 亦即記憶體曲線的值; swap_percent 於 swap 總量為 0 時為 null. used 為記憶體的已使用量, 即
// 純 used, shared 與 compressed 之和; shared, compressed, buffers 與 cache 為已使用量的分項,
// 沒有分項的資料 (加入分項之前的記錄檔) 時為 null 或缺少.
export interface MemoryReading {
  total: number | null;
  used: number | null;
  shared?: number | null;
  compressed?: number | null;
  buffers?: number | null;
  cache?: number | null;
  swap_total: number | null;
  swap_used: number | null;
  percent?: number | null;
  swap_percent?: number | null;
}

// SystemReading 為系統小卡除平均負載以外的讀數, 取不到的數值為 null. pressure_cpu,
// pressure_io 與 pressure_memory 為 CPU, I/O 與記憶體的壓力, 整數百分比, 每次連線的第一筆取樣,
// 遠端主機沒有該資源的壓力檔案, 以及加入系統小卡之前的記錄檔與遠端程式為 null. tasks 為程序
// 與執行緒總數 (個). uptime 為開機至今的時間, 單位為秒, 可帶小數 (精確至毫秒).
export interface SystemReading {
  pressure_cpu: number | null;
  pressure_io: number | null;
  pressure_memory: number | null;
  tasks: number | null;
  uptime: number | null;
}

// ProcessGPU 為一個程序在一張 GPU 上的用量.
export interface ProcessGPU {
  gpu: number;
  util: number | null;
  mem: number | null;
}

// Process 為程序卡片的一列. start_time 為 null 表示只出現於 GPU 程序列表, CPU 組顯示 "-".
// gpus 為空陣列表示未使用 GPU; gpu_util 與 gpu_mem 為各 GPU 的合計, 未使用 GPU 或任一張
// 取不到時為 null.
export interface Process {
  pid: number;
  start_time: number | null;
  user: string;
  cmd: string;
  cpu_util: number | null;
  cpu_mem: number | null;
  gpus: ProcessGPU[];
  gpu_util: number | null;
  gpu_mem: number | null;
}

export interface LiveGPU {
  id: number;
  util: number | null;
  mem_used: number | null;
  temp: number | null;
  power_w: number | null;
  clock_gpu: number | null;
  clock_mem: number | null;
  sm_util: number | null;
  sm_occupancy: number | null;
  tensor_util: number | null;
  fan: number | null;
  enc: number | null;
  dec: number | null;
  util_computed: boolean;
}

// Live 為一台主機的即時資料; time 為 Unix 微秒. has_sample 為假時 cpus, memory, load_avg,
// system 與 processes 皆為 null. load_avg 為 1, 5, 15 分鐘的平均負載, 三者皆取不到時為 null.
// system 於資料來源的協定版本為 1 時為 null; 協定版本 2 時一律為物件, 取不到的成員為 null.
export interface Live {
  host: string;
  devices: Devices | null;
  // conn_start 為本次連線第一筆取樣的時刻; 本次連線尚未收到取樣時為 0.
  conn_start: number;
  has_sample: boolean;
  time: number;
  interval_ms: number;
  gpus: LiveGPU[] | null;
  cpus: CPUReading[] | null;
  memory: MemoryReading | null;
  load_avg: (number | null)[] | null;
  system: SystemReading | null;
  processes: Process[] | null;
}

export interface DevicesEvent {
  host: string;
  devices: Devices;
}

export interface ConnectError {
  host: string;
  name: string;
  kind: ErrorKind;
  message: string;
}

export interface Prompt {
  id: string;
  host: string;
  name: string;
  kind: "password" | "passphrase";
  user: string;
  server: string;
  key_file: string;
  attempt: number;
}

export interface PromptClosed {
  id: string;
}

// HostKeyInfo 為一把主機金鑰: key_type 為金鑰種類 (例如 ssh-ed25519), fingerprint 為
// SHA256 指紋, 格式同 OpenSSH.
export interface HostKeyInfo {
  key_type: string;
  fingerprint: string;
}

// HostKeyPrompt 為等待使用者確認的主機金鑰. changed 為假表示未知的主機, old_keys 為空;
// 為真表示主機金鑰已變更, old_keys 為記錄中所有的舊金鑰.
export interface HostKeyPrompt {
  id: string;
  host: string;
  name: string;
  changed: boolean;
  key: HostKeyInfo;
  old_keys: HostKeyInfo[];
}

export interface HostKeyClosed {
  id: string;
}

// KeySetupPrompt 為以密碼登入後, 詢問是否設定免密碼登入.
export interface KeySetupPrompt {
  id: string;
  host: string;
  name: string;
}

export interface KeySetupClosed {
  id: string;
}

export type KeySetupChoice = "now" | "later" | "never";

export type KeySetupOutcome = "success" | "generate-failed" | "append-failed";

// KeySetupResult 為 "立即設定" 的結果, 只顯示, 不需回覆. key_file 為本機金鑰檔的路徑,
// generated 表示該金鑰檔是否為本次產生, reason 為失敗原因的英文原文 (成功時為空字串).
export interface KeySetupResult {
  host: string;
  name: string;
  outcome: KeySetupOutcome;
  key_file: string;
  generated: boolean;
  reason: string;
}

// UploadNotice 為上傳遠端程式之前的通知. update 為真表示更新, 為假表示首次上傳;
// remote_version 與 remote_hash 於首次上傳時為空字串; 兩個版本皆為不含內容雜湊值的
// 程式版號, remote_hash 於遠端沒有內容雜湊值時為 unknown. path 恆為 ~/.rsysmon/rsysmon.
export interface UploadNotice {
  id: string;
  host: string;
  name: string;
  path: string;
  update: boolean;
  remote_version: string;
  new_version: string;
  remote_hash: string;
  new_hash: string;
}

export interface UploadClosed {
  id: string;
}

// SeriesValues 為一條曲線的數值, 留空的位置為 null.
export type SeriesValues = (number | null)[];

// sum 與 count 只於以 stats 查詢且降採樣時提供, 為各像素範圍內有值的取樣的總和與筆數.
export interface SeriesData {
  avg: SeriesValues;
  min?: SeriesValues;
  max?: SeriesValues;
  sum?: SeriesValues;
  count?: number[];
}

export interface GPUCurves {
  id: number;
  fields: Partial<Record<Field, SeriesData | null>>;
}

export type GapReason = "unknown" | "not_connected" | "error" | "disconnect";

export interface Gap {
  start: number;
  end: number;
  reason: GapReason;
  message?: string;
}

// GPUFileMax 為單張 GPU 各欄位於整個記錄檔至目前為止的最大值; 沒有數值的欄位不含該鍵.
export interface GPUFileMax {
  id: number;
  fields: Partial<Record<Field, number>>;
}

// CPUCurves 為一顆實體 CPU 的曲線: UTIL (百分比), 封裝溫度 (攝氏度) 與時脈 (MHz). MemoryCurves 為
// 記憶體的 RAM 與 swap 佔比曲線 (百分比). SystemCurves 為系統小卡的曲線: 三項壓力 (百分比), 1 分鐘
// 平均負載的原值與程序與執行緒總數. 沒有數值的取樣為留空的點.
export interface CPUCurves {
  id: number;
  util: SeriesData | null;
  temp?: SeriesData | null;
  clock?: SeriesData | null;
}

export interface MemoryCurves {
  ram: SeriesData | null;
  swap?: SeriesData | null;
}

export interface SystemCurves {
  pressure_cpu: SeriesData | null;
  pressure_io: SeriesData | null;
  pressure_memory: SeriesData | null;
  load1?: SeriesData | null;
  tasks?: SeriesData | null;
}

// HostFileMax 為寫入中的記錄檔至目前為止, 實體 CPU 與系統的換算曲線的最大值; 沒有數值者為 null.
// load 為 1 分鐘平均負載的原值, tasks 為程序與執行緒總數.
export interface HostFileMax {
  cpus: { id: number; temp: number | null; clock: number | null }[] | null;
  system: { load: number | null; tasks: number | null } | null;
}

// ReadingSeries 為文字讀數用的序列, 只有平均值, 與 QueryResult.times 逐點對應, 留空的
// 點為 null. logical_cpus 以邏輯 CPU 的全域編號為鍵. 其餘只於有記憶體的資料時提供: 用量與
// 總量的單位為位元組, swap_percent 為 swap 佔比 (每筆取樣先取整再平均), mem_shared,
// mem_compressed, mem_buffers 與 mem_cache 為記憶體已使用量的分項, 算法同 mem_used, 舊記錄檔
// 沒有分項時為留空的點, load1, load5 與 load15 為平均負載的原值. pressure_cpu, pressure_io 與
// pressure_memory 為三項壓力 (百分比) 的平均, tasks 為程序與執行緒總數的平均, uptime 為開機
// 時間 (秒) 的平均, 舊記錄檔或該次連線沒有這些資料時為留空的點. 意義見 internal/history 的
// ReadingSeries.
export interface ReadingSeries {
  logical_cpus?: Record<string, SeriesValues | null | undefined> | null;
  mem_total?: SeriesValues | null;
  mem_used?: SeriesValues | null;
  mem_shared?: SeriesValues | null;
  mem_compressed?: SeriesValues | null;
  mem_buffers?: SeriesValues | null;
  mem_cache?: SeriesValues | null;
  swap_total?: SeriesValues | null;
  swap_used?: SeriesValues | null;
  swap_percent?: SeriesValues | null;
  load1?: SeriesValues | null;
  load5?: SeriesValues | null;
  load15?: SeriesValues | null;
  pressure_cpu?: SeriesValues | null;
  pressure_io?: SeriesValues | null;
  pressure_memory?: SeriesValues | null;
  tasks?: SeriesValues | null;
  uptime?: SeriesValues | null;
}

// QueryResult 為曲線查詢的結果, 意義見 internal/history 的 Result.
// last 為範圍內最後一筆取樣的時刻; counts 只於以 stats 查詢且降採樣時提供, 為各像素
// 範圍內的取樣筆數. file_max 只於監看畫面的查詢提供, 為寫入中的記錄檔 (含尚未存檔的
// 取樣) 至查詢當下的最大值, 只含 GPU; file_max_host 同樣只於監看畫面且有寫入中的記錄檔時
// 提供, 為實體 CPU 與系統的換算曲線的最大值. cpus, memory 與 system 一律回傳, memory 與 system 於
// 資料來源的協定版本為 1 時為 null; logical_cpus 以邏輯 CPU 的全域編號為鍵, 只含查詢所列且
// 存在者. readings 只於查詢要求讀數序列時提供, 即歷史畫面, 以及監看
// 畫面滑鼠位於曲線圖上時.
export interface QueryResult {
  from: number;
  to: number;
  width: number;
  binned: boolean;
  samples: number;
  last: number;
  counts?: number[] | null;
  times: number[];
  breaks: number[] | null;
  gpus: GPUCurves[] | null;
  cpus?: CPUCurves[] | null;
  logical_cpus?: Record<string, SeriesData | null | undefined> | null;
  memory?: MemoryCurves | null;
  system?: SystemCurves | null;
  readings?: ReadingSeries | null;
  gaps: Gap[] | null;
  file_max?: GPUFileMax[] | null;
  file_max_host?: HostFileMax | null;
}

// FieldMax 為單一數值於整個記錄檔的最大值. runs 為最大值的出現處, 依時刻遞增, 每個元素
// 為該處第一筆與最後一筆取樣的時刻 (Unix 微秒). total 只於記憶體與 swap 提供, 為該時刻的
// 總量.
export interface FieldMax {
  value: number;
  runs: [number, number][];
  total?: number | null;
}

// GPUMaxima 為單張 GPU 各欄位的最大值; 整個記錄檔沒有數值的欄位不含該鍵.
export interface GPUMaxima {
  id: number;
  fields: Partial<Record<Field, FieldMax>>;
}

// CPUMaxima 為一顆實體 CPU 的 UTIL, 封裝溫度 (攝氏度) 與時脈 (MHz) 的最大值; MemoryMaxima 為記憶體與 swap 的最大值;
// SystemMaxima 為系統的三項壓力 (百分比), 1 分鐘平均負載與程序與執行緒總數 (個) 的最大值.
// 整個記錄檔沒有數值者為 null. RecordingMaxima 的 memory 與 system 於協定版本 1 的記錄檔為
// null; 加入系統小卡之前的協定版本 2 記錄檔, system 照常提供, 只有 load 可能有值.
export interface CPUMaxima {
  id: number;
  util: FieldMax | null;
  temp: FieldMax | null;
  clock: FieldMax | null;
}

export interface MemoryMaxima {
  mem: FieldMax | null;
  swap: FieldMax | null;
}

export interface SystemMaxima {
  pressure_cpu: FieldMax | null;
  pressure_io: FieldMax | null;
  pressure_memory: FieldMax | null;
  load: FieldMax | null;
  tasks: FieldMax | null;
}

export interface RecordingMaxima {
  system: SystemMaxima | null;
  cpus: CPUMaxima[];
  memory: MemoryMaxima | null;
  gpus: GPUMaxima[];
}

// SampleGPU 為一筆取樣中單張 GPU 的數值, 無值的欄位為 null.
export interface SampleGPU {
  id: number;
  util: number | null;
  mem_used: number | null;
  temp: number | null;
  fan: number | null;
  power_w: number | null;
  clock_gpu: number | null;
  clock_mem: number | null;
  sm_util: number | null;
  sm_occupancy: number | null;
  tensor_util: number | null;
}

// RecordedSample 為記錄檔中的一筆取樣; time 為該筆的時刻 (Unix 微秒). system 的意義與 Live
// 相同, 其 uptime 由該次連線的開機時間錨點展開, 該次連線沒有錨點時為 null.
export interface RecordedSample {
  time: number;
  gpus: SampleGPU[];
  cpus: CPUReading[];
  memory: MemoryReading | null;
  load_avg: (number | null)[] | null;
  system: SystemReading | null;
}

// RecordingFile 為記錄檔清單中的一個檔案. start 與 end 為檔案內第一筆與最後一筆
// 記錄的時刻 (Unix 微秒); active 表示該檔案為連線中, 不可刪除.
export interface RecordingFile {
  path: string;
  name: string;
  start: number;
  end: number;
  has_data: boolean;
  size: number;
  num_gpus: number;
  active: boolean;
  // description 為記錄檔的描述, 沒有時為空字串.
  description: string;
}

export interface RecordingGroup {
  host: string;
  files: RecordingFile[];
  total_size: number;
}

// SkippedRecording 為無法開啟或格式不符的檔案, error 為英文原因.
export interface SkippedRecording {
  path: string;
  size: number;
  error: string;
}

export interface RecordingListing {
  hosts: RecordingGroup[];
  skipped: SkippedRecording[];
}

export interface DeleteResult {
  path: string;
  code: ErrorCode | "";
  error: string;
}

// RecordingInfo 為記錄檔說明區的內容與起訖時刻.
export interface RecordingInfo {
  path: string;
  host: string;
  devices: Devices;
  start: number;
  end: number;
  has_data: boolean;
  active: boolean;
  // description 為記錄檔的描述, 沒有時為空字串.
  description: string;
}

// TrimMode 為裁剪的方式: save_as 另存新檔, replace 取代原檔.
export type TrimMode = "save_as" | "replace";

// RecordedProcesses 為一筆程序記錄; time 為該筆的時刻 (Unix 微秒).
export interface RecordedProcesses {
  time: number;
  processes: Process[];
}

// ProcColumn 為程序卡片可排序的欄位, 依序為 PID, USER, DEVICE, CPU 組的 UTIL 與 MEM, GPU 組的
// UTIL 與 MEM, 以及 COMMAND.
export type ProcColumn = "pid" | "user" | "device" | "cpu_util" | "cpu_mem" | "gpu_util" | "gpu_mem" | "command";
export type SortOrder = "asc" | "desc";

export interface ProcSort {
  column: ProcColumn;
  order: SortOrder;
}

// ProcFilter 為程序卡片的過濾條件, 各項為空時表示未設定. gpus 由小到大且不重複; no_gpu
// 為 "No GPU" 是否勾選; gpus 為空且 no_gpu 為假表示沒有 GPU 條件. user 與 command 為部分
// 相符的文字, 不含前後空白.
export interface ProcFilter {
  gpus: number[] | null;
  no_gpu: boolean;
  user: string;
  command: string;
}

// HiddenDevices 為一台主機隱藏的裝置: 系統是否隱藏, 實體 CPU 編號, 記憶體是否隱藏與 GPU 編號.
export interface HiddenDevices {
  system: boolean;
  cpus: number[] | null;
  memory: boolean;
  gpus: number[] | null;
}

export interface WindowSettings {
  width: number;
  height: number;
  has_position: boolean;
  x: number;
  y: number;
}

// ExportImage 為匯出的圖片包含的內容: 圖片頂端標題列的四項, 以及裝置小卡的讀數.
export interface ExportImage {
  host: boolean;
  address: boolean;
  time_range: boolean;
  description: boolean;
  readouts: boolean;
}

export interface SettingsData {
  version: number;
  window: WindowSettings;
  appearance: Appearance;
  language: Language;
  // size_units 為記憶體與檔案大小的單位制, binary 為 1024 進位, decimal 為 1000 進位.
  size_units: SizeUnits;
  // cards_per_row 為裝置區每列的小卡張數, 1 至 6; 後端未附此成員或為 0 (舊版的自動) 時視為 6.
  cards_per_row: number;
  curves: Curve[] | null;
  // system_curves, cpu_curves 與 memory_curves 為系統, CPU 與記憶體小卡曲線圖所畫的曲線, 依勾選的
  // 先後. scale_curves 為各種小卡右側刻度所屬的曲線, 未曾指定的種類省略該成員.
  system_curves: SystemCurve[] | null;
  cpu_curves: CPUCurve[] | null;
  memory_curves: MemoryCurve[] | null;
  scale_curves: Partial<Record<ScaleKind, string>> | null;
  // charts_hidden 為裝置區是否為精簡狀態, 所有主機與歷史畫面共用.
  charts_hidden: boolean;
  // readout_bars 為裝置小卡有固定上限的讀數下方是否顯示細長條; 後端未附此成員時視為 true.
  readout_bars: boolean;
  // line_width 為裝置曲線圖的曲線線寬 (CSS 像素, 1.5 至 4, 間隔 0.5); 後端未附此成員時視為 1.5.
  line_width: number;
  // sidebar_collapsed 為側欄是否收合為窄條.
  sidebar_collapsed: boolean;
  // hidden_devices 與 logical_cpu_curves 以主機識別字串為鍵, 為隱藏的裝置與已加入曲線圖的
  // 邏輯 CPU (全域編號, 依加入的先後); 沒有內容的主機不存放.
  hidden_devices: Record<string, HiddenDevices | undefined> | null;
  logical_cpu_curves: Record<string, number[] | undefined> | null;
  // collapsed_procs 為程序卡片已收合的主機識別字串.
  collapsed_procs: string[] | null;
  // collapsed_maxima 為歷史畫面最大值卡片已收合的主機識別字串.
  collapsed_maxima: string[] | null;
  // proc_sorts 與 proc_filters 以主機識別字串為鍵, 為程序卡片的排序方式與過濾條件;
  // 預設排序方式與沒有任何條件的過濾條件不存放.
  proc_sorts: Record<string, ProcSort | undefined> | null;
  proc_filters: Record<string, ProcFilter | undefined> | null;
  // no_key_setup_prompt 為記為不再詢問免密碼登入的主機識別字串.
  no_key_setup_prompt: string[] | null;
  // recordings_host 為記錄檔畫面上次展開的主機卡片: 主機識別字串, "@skipped" 為 "無法開啟的檔案" 卡片,
  // 空字串為全部收合或沒有記憶.
  recordings_host: string;
  // export_image 為匯出的圖片包含的內容.
  export_image: ExportImage;
}

// min_span_ms 與 max_monitor_span_ms 為顯示範圍長度的下限與監看畫面的上限 (毫秒).
// system_curves, cpu_curves 與 memory_curves 為各小卡可選的曲線; scale_curves 為各種小卡
// 右側刻度可選的曲線.
export interface Choices {
  curves: Curve[];
  min_span_ms: number;
  max_monitor_span_ms: number;
  system_curves: SystemCurve[];
  cpu_curves: CPUCurve[];
  memory_curves: MemoryCurve[];
  scale_curves: Record<ScaleKind, string[]>;
}

// ServiceError 為服務方法失敗時的錯誤內容; message 為英文.
export interface ServiceError {
  code: ErrorCode;
  message: string;
}

// AboutInfo 為關於分頁所顯示的程式資訊. build_date 為 ISO 8601 格式或 unknown;
// os_build 與 webview2_version 只於 Windows 有值, WebView 本身的版本由前端自 user agent 取得.
export interface AboutInfo {
  name: string;
  version: string;
  build_date: string;
  go_version: string;
  os_name: string;
  os_version: string;
  os_build: string;
  platform: string;
  webview2_version: string;
}

// UISettings 為外觀與語言, 於設定變更後送給所有視窗.
export interface UISettings {
  appearance: Appearance;
  language: Language;
}

// QuitRequest 為結束確認視窗的要求, 沒有內容.
export type QuitRequest = Record<string, never>;

export interface ShowPage {
  page: "settings";
}

export type AboutTabName = "about" | "licenses";

export interface AboutTab {
  tab: AboutTabName;
}

export interface BackendEvents {
  "monitor:host": HostStatus;
  "monitor:sample": Live;
  "monitor:devices": DevicesEvent;
  "monitor:error": ConnectError;
  "monitor:prompt": Prompt;
  "monitor:prompt-closed": PromptClosed;
  "monitor:host-key": HostKeyPrompt;
  "monitor:host-key-closed": HostKeyClosed;
  "monitor:key-setup": KeySetupPrompt;
  "monitor:key-setup-closed": KeySetupClosed;
  "monitor:key-setup-result": KeySetupResult;
  "monitor:upload": UploadNotice;
  "monitor:upload-closed": UploadClosed;
  "app:ui-settings": UISettings;
  "app:quit-request": QuitRequest;
  "app:show-page": ShowPage;
  "app:about-tab": AboutTab;
}

// Backend 為前端呼叫後端的唯一介面. 正式版由 api/backend.ts 以 Wails bindings 實作,
// 預覽頁以假資料實作同一介面. 方法失敗時 promise 以 ServiceError 為 cause 的錯誤
// rejected, 以 api/errors.ts 的 serviceError 取出.
export interface Backend {
  hosts(): Promise<HostStatus[]>;
  addHost(conn: HostConn): Promise<HostStatus>;
  updateHost(id: string, conn: HostConn): Promise<HostStatus>;
  removeHost(id: string): Promise<void>;
  connect(id: string): Promise<void>;
  disconnect(id: string): Promise<void>;
  answerPrompt(promptID: string, secret: string): Promise<void>;
  cancelPrompt(promptID: string): Promise<void>;
  answerHostKey(promptID: string, accept: boolean): Promise<void>;
  answerKeySetup(promptID: string, choice: KeySetupChoice): Promise<void>;
  confirmUpload(noticeID: string): Promise<void>;
  liveAll(): Promise<Live[]>;
  live(id: string): Promise<Live>;
  // logical 為要回傳曲線的邏輯 CPU 全域編號. stats 為真時, 降採樣的結果另附 counts, sum 與
  // count, 見 QueryResult. readings 為真時另附 readings.
  query(id: string, from: number, to: number, width: number, fields: Field[], logical: number[], stats: boolean, readings: boolean): Promise<QueryResult | null>;
  chooseKeyFile(title: string): Promise<string>;
  // sshConfigDefaults 查詢 ~/.ssh/config 對該位址的設定, 供主機表單預填.
  sshConfigDefaults(addr: string): Promise<SSHConfigDefaults>;

  recordings(): Promise<RecordingListing>;
  deleteRecordings(paths: string[]): Promise<DeleteResult[]>;
  recordingInfo(path: string): Promise<RecordingInfo>;
  // setDescription 變更記錄檔的描述; 連線中的記錄檔亦可.
  setDescription(path: string, description: string): Promise<void>;
  // trimRecording 把記錄檔裁剪為 [from, to] (Unix 微秒), 回傳結果檔案的路徑. description 只於
  // save_as 使用. 錯誤的 code 為 invalid (範圍內沒有取樣), active (取代連線中的檔案) 或 failed.
  trimRecording(path: string, from: number, to: number, mode: TrimMode, description: string): Promise<string>;
  // saveImage 以系統的存檔視窗儲存 PNG 圖片 (base64, 可帶 data URL 前綴), 回傳寫入的路徑, 使用者
  // 取消時為空字串.
  saveImage(pngBase64: string, defaultName: string): Promise<string>;
  // releaseRecording 取消對 path 進行中的所有讀取並等候其結束, 供取代檔案之前使用.
  releaseRecording(path: string): Promise<void>;
  // readings 為真時另附 QueryResult.readings, 供文字讀數取像素的平均值.
  queryRecording(path: string, from: number, to: number, width: number, fields: Field[], logical: number[], readings: boolean): Promise<QueryResult | null>;
  processesAt(path: string, t: number): Promise<RecordedProcesses | null>;
  // maxima 回傳記錄檔中每個裝置每項數值於整個記錄檔的最大值與其出現處.
  maxima(path: string): Promise<RecordingMaxima>;
  // sampleAt 回傳記錄檔中時刻不晚於 t 的最近一筆取樣; 沒有, 距 t 超過取樣間隔的 2 倍,
  // 或其與 t 之間有斷線記錄時為 null.
  sampleAt(path: string, t: number): Promise<RecordedSample | null>;

  getSettings(): Promise<SettingsData>;
  choices(): Promise<Choices>;
  setAppearance(v: Appearance): Promise<void>;
  setLanguage(v: Language): Promise<void>;
  setSizeUnits(v: SizeUnits): Promise<void>;
  setCardsPerRow(n: number): Promise<void>;
  setCurves(curves: Curve[]): Promise<void>;
  setSystemCurves(curves: SystemCurve[]): Promise<void>;
  setCPUCurves(curves: CPUCurve[]): Promise<void>;
  setMemoryCurves(curves: MemoryCurve[]): Promise<void>;
  // setScaleCurve 指定一種小卡右側刻度所屬的曲線.
  setScaleCurve(kind: ScaleKind, curve: string): Promise<void>;
  setChartsHidden(hidden: boolean): Promise<void>;
  setReadoutBars(on: boolean): Promise<void>;
  setLineWidth(w: number): Promise<void>;
  setSidebarCollapsed(collapsed: boolean): Promise<void>;
  // setHiddenDevices 與 setLogicalCPUCurves 以整份內容取代該主機的記錄.
  setHiddenDevices(hostID: string, hidden: HiddenDevices): Promise<void>;
  setLogicalCPUCurves(hostID: string, ids: number[]): Promise<void>;
  setProcessesCollapsed(hostID: string, collapsed: boolean): Promise<void>;
  setMaximaCollapsed(hostID: string, collapsed: boolean): Promise<void>;
  setProcessSort(hostID: string, sort: ProcSort): Promise<void>;
  setProcessFilter(hostID: string, filter: ProcFilter): Promise<void>;
  setRecordingsHost(host: string): Promise<void>;
  setExportImage(v: ExportImage): Promise<void>;

  about(): Promise<AboutInfo>;
  // confirmQuit 於使用者在結束確認視窗按下 "結束" 後呼叫, 程式隨即結束.
  confirmQuit(): Promise<void>;
  // copyText 把文字複製到剪貼簿; openURL 以系統預設瀏覽器開啟網址.
  copyText(text: string): Promise<void>;
  openURL(url: string): Promise<void>;

  // on 註冊事件的處理函數, 回傳取消註冊的函數.
  on<K extends keyof BackendEvents>(name: K, cb: (data: BackendEvents[K]) => void): () => void;
}
