// Package protocol 定義遠端程式與本機 GUI 之間 JSON Lines 協定的共用內容.
//
// 本套件只含型別, 常數與純資料的處理函數, 不引用任何只能在 Linux 編譯的程式,
// 遠端程式 (linux) 與 GUI (darwin, windows) 皆引用本套件.
//
// 遠端程式送往本機的每一行為一則訊息, 以 type 欄位區分種類; 本機送往遠端的
// 每一行為一則指令, 以 cmd 欄位區分種類. 兩端皆忽略不認得的欄位.
package protocol

import (
	"encoding/json"
	"fmt"
	"math"
	"strconv"
	"time"
)

// Version 為協定版本, 以十進位整數表示, 協定有不相容變更時遞增. 版本 2 新增
// CPU 與記憶體的資料, 並把 GPU 程序列表由 procs 改名為 gpu_procs.
const Version = 2

// 遠端送往本機的訊息種類, 即訊息的 type 欄位.
const (
	TypeDevices = "devices"
	TypeSample  = "sample"
	TypeAck     = "ack"
	TypeError   = "error"
	TypePong    = "pong"
)

// 本機送往遠端的指令種類, 即指令的 cmd 欄位.
const (
	CmdSetInterval = "set_interval"
	CmdSampleNow   = "sample_now"
	CmdSetFields   = "set_fields"
	CmdPing        = "ping"
)

// 取樣間隔的範圍與預設值, 單位為毫秒; set_interval 與 --interval 共用.
const (
	MinIntervalMs     = 200
	MaxIntervalMs     = 10000
	DefaultIntervalMs = 1000
)

// HeartbeatInterval 為本機送出 ping 的間隔.
const HeartbeatInterval = 5 * time.Second

// WatchdogTimeout 為遠端看門狗的逾時, 即連續 3 次心跳未到; 本機判定斷線亦用
// 同一時間.
const WatchdogTimeout = 15 * time.Second

// sample 訊息內可由 set_fields 選取的欄位名稱. 前段為每張 GPU 的欄位, 後八者
// 為主機整體的成員, 以整個成員為單位選取. 邏輯 CPU 的時脈隨 logical_cpus 一起選取.
const (
	FieldUtil        = "util"
	FieldSMUtil      = "sm_util"
	FieldSMOccupancy = "sm_occupancy"
	FieldTensorUtil  = "tensor_util"
	FieldMemUsed     = "mem_used"
	FieldTemp        = "temp"
	FieldPowerW      = "power_w"
	FieldClockGPU    = "clock_gpu"
	FieldClockMem    = "clock_mem"
	FieldFan         = "fan"
	FieldEnc         = "enc"
	FieldDec         = "dec"
	FieldGPUProcs    = "gpu_procs"
	FieldLogicalCPUs = "logical_cpus"
	FieldCPUTemps    = "cpu_temps"
	FieldMemory      = "memory"
	FieldLoadAvg     = "load_avg"
	FieldTasks       = "tasks"
	FieldPressure    = "pressure"
	FieldUptime      = "uptime"
	FieldCPUProcs    = "cpu_procs"
)

// SampleFields 依協定所列順序列出所有可選取的欄位名稱. id 恆會輸出, 不在此列.
var SampleFields = []string{
	FieldUtil, FieldSMUtil, FieldSMOccupancy, FieldTensorUtil, FieldMemUsed,
	FieldTemp, FieldPowerW, FieldClockGPU, FieldClockMem, FieldFan, FieldEnc,
	FieldDec, FieldGPUProcs, FieldLogicalCPUs, FieldCPUTemps, FieldMemory,
	FieldLoadAvg, FieldTasks, FieldPressure, FieldUptime, FieldCPUProcs,
}

// IsSampleField 回報 name 是否為可由 set_fields 選取的欄位名稱.
func IsSampleField(name string) bool {
	for _, f := range SampleFields {
		if f == name {
			return true
		}
	}
	return false
}

// GPU 廠牌, 即 devices 訊息內 vendor 欄位的值.
const (
	VendorNVIDIA = "nvidia"
	VendorAMD    = "amd"
	VendorIntel  = "intel"
)

// Timestamp 為遠端打上的時間戳記, 以 Unix 秒數表示, 編碼為帶 3 位小數的
// JSON 數字, 例如 1730700000.123.
type Timestamp float64

// NewTimestamp 將 t 換算為精確到毫秒的 Timestamp.
func NewTimestamp(t time.Time) Timestamp {
	return Timestamp(float64(t.UnixMilli()) / 1000)
}

// MarshalJSON 以固定 3 位小數輸出, 避免浮點數的最短表示法產生多餘位數.
func (t Timestamp) MarshalJSON() ([]byte, error) {
	f := float64(t)
	if math.IsNaN(f) || math.IsInf(f, 0) {
		return nil, fmt.Errorf("protocol: invalid timestamp %v", f)
	}
	return []byte(fmt.Sprintf("%.3f", f)), nil
}

// Time 將 Timestamp 換回 time.Time.
func (t Timestamp) Time() time.Time {
	return time.UnixMilli(int64(math.Round(float64(t) * 1000)))
}

// Devices 為遠端程式啟動後輸出的第一行訊息, 列出所有偵測到的實體 CPU 與 GPU.
type Devices struct {
	Type     string `json:"type"`
	Protocol int    `json:"protocol"`
	// Version 為遠端程式的程式版號, 不含 commit 與 dirty 字樣.
	Version  string `json:"version"`
	Hostname string `json:"hostname"`
	// CPUs 為實體 CPU 列表, 依編號遞增. 讀不到 /proc/stat 時為 nil, 自訊息中省略.
	CPUs []CPU `json:"cpus,omitzero"`
	// GPUs 於找不到任何 GPU 時為空陣列, 編碼為 [] 而非 null.
	GPUs []Device `json:"gpus"`
}

// CPU 為 devices 訊息內一顆實體 CPU 的靜態資訊.
type CPU struct {
	ID int `json:"id"`
	// Name 為型號名稱, 取不到時省略.
	Name string `json:"name,omitempty"`
	// LogicalCPUs 為所含邏輯 CPU 的全域編號, 遞增.
	LogicalCPUs []int `json:"logical_cpus"`
	// PCores 與 ECores 為所含效能核心與節能核心的邏輯 CPU 編號; 沒有核心類型
	// 的資訊時皆省略.
	PCores []int `json:"p_cores,omitempty"`
	ECores []int `json:"e_cores,omitempty"`
	// Temp 為遠端程式啟動時是否找到此實體 CPU 的溫度來源; 沒有時省略, 讀取端視為沒有.
	Temp bool `json:"temp,omitempty"`
}

// Device 為 devices 訊息內一張 GPU 的靜態資訊. 指標欄位取不到時為 nil, 自
// 物件中省略.
type Device struct {
	ID       int     `json:"id"`
	Vendor   string  `json:"vendor"`
	Name     string  `json:"name"`
	MemTotal *uint64 `json:"mem_total,omitempty"`
	UUID     string  `json:"uuid,omitempty"`
	// PowerMaxW 為功耗上限, 單位為瓦.
	PowerMaxW *int `json:"power_max_w,omitempty"`
	// ClockGPUMax 與 ClockMemMax 為時脈上限, 單位為 MHz.
	ClockGPUMax *int `json:"clock_gpu_max,omitempty"`
	ClockMemMax *int `json:"clock_mem_max,omitempty"`
	// GPM 為此 GPU 是否支援 GPM, 只有支援 GPM 的 NVIDIA GPU 為 true; 不支援時省略.
	GPM bool `json:"gpm,omitempty"`
	// 以下四者為 PCI 代碼, 4 位小寫十六進位數字, 不含 0x 前綴; 讀不到時為
	// 空字串, 不省略.
	PCIVendor       string `json:"pci_vendor"`
	PCIDevice       string `json:"pci_device"`
	PCISubsysVendor string `json:"pci_subsys_vendor"`
	PCISubsysDevice string `json:"pci_subsys_device"`
}

// Sample 為每個取樣週期輸出一行的訊息.
//
// 主機整體的八個成員取不到或未被 set_fields 選取時為 nil, 自訊息中省略.
type Sample struct {
	Type string    `json:"type"`
	TS   Timestamp `json:"ts"`
	// LogicalCPUs 為各邏輯 CPU 的累計值, 由本機相減算出使用率.
	LogicalCPUs []LogicalCPU `json:"logical_cpus,omitzero"`
	// CPUTemps 為取得溫度的實體 CPU 的封裝溫度, 依編號遞增; 全部取不到時為 nil.
	CPUTemps []CPUTemp `json:"cpu_temps,omitzero"`
	Memory   *Memory   `json:"memory,omitempty"`
	LoadAvg  *LoadAvg  `json:"load_avg,omitempty"`
	// Tasks 為程序與執行緒總數, 即 /proc/loadavg 第四欄斜線之後的數字.
	Tasks *uint64 `json:"tasks,omitempty"`
	// Pressure 為 CPU, I/O 與記憶體壓力的累計停滯時間, 由本機相減算出百分比.
	Pressure *Pressure `json:"pressure,omitempty"`
	// Uptime 為開機至今的秒數, 即 /proc/uptime 的第一欄.
	Uptime *Uptime `json:"uptime,omitempty"`
	// CPUProcs 為主機上所有程序; 取得但沒有程序時為非 nil 的空 slice.
	CPUProcs []CPUProcess `json:"cpu_procs,omitzero"`
	GPUs     []GPUSample  `json:"gpus"`
}

// LogicalCPU 為一個邏輯 CPU 的累計時間, 單位為 /proc/stat 的原值 (USER_HZ
// 的 tick). Total 為前八欄之和, Busy 為 Total 減去 idle 與 iowait.
type LogicalCPU struct {
	ID    int    `json:"id"`
	Busy  uint64 `json:"busy"`
	Total uint64 `json:"total"`
	// MHz 為該邏輯 CPU 目前的時脈, 單位為 MHz; 取不到時為 nil, 自物件中省略.
	MHz *int `json:"mhz,omitempty"`
}

// CPUTemp 為一顆實體 CPU 的封裝溫度, 單位為攝氏度.
type CPUTemp struct {
	ID   int `json:"id"`
	Temp int `json:"temp"`
}

// Memory 為記憶體與 swap 的用量, 單位為位元組. Used 為記憶體的已使用量, 含 Shared 與
// Compressed; Shared, Compressed, Buffers 與 Cache 為其分項, 算法與 htop 相同: Shared 為 /proc/meminfo 的
// Shmem, Compressed 為 Zswap, Buffers 為 Buffers, Cache 為 Cached 加 SReclaimable 減 Shmem;
// 純 used 不另外傳送, 為 Used 減 Shared 與 Compressed. 四個分項為指標, 使缺少分項的 sample
// 訊息 (舊版遠端程式) 可與數值 0 區別.
type Memory struct {
	Total      uint64  `json:"total"`
	Used       uint64  `json:"used"`
	Shared     *uint64 `json:"shared,omitempty"`
	Compressed *uint64 `json:"compressed,omitempty"`
	Buffers    *uint64 `json:"buffers,omitempty"`
	Cache      *uint64 `json:"cache,omitempty"`
	SwapTotal  uint64  `json:"swap_total"`
	SwapUsed   uint64  `json:"swap_used"`
}

// LoadAvg 為 1, 5, 15 分鐘的平均負載.
type LoadAvg [3]float64

// MarshalJSON 以固定 2 位小數輸出, 與 /proc/loadavg 的寫法一致.
func (l LoadAvg) MarshalJSON() ([]byte, error) {
	b := []byte{'['}
	for i, v := range l {
		if math.IsNaN(v) || math.IsInf(v, 0) {
			return nil, fmt.Errorf("protocol: invalid load average %v", v)
		}
		if i > 0 {
			b = append(b, ',')
		}
		b = strconv.AppendFloat(b, v, 'f', 2, 64)
	}
	return append(b, ']'), nil
}

// Pressure 為 /proc/pressure 下各檔案 some 行的 total, 即開機以來至少有一個程序因等待該資源
// 而停滯的累計時間, 單位為微秒. 讀不到的資源為 nil, 自物件中省略.
type Pressure struct {
	CPU    *uint64 `json:"cpu,omitempty"`
	IO     *uint64 `json:"io,omitempty"`
	Memory *uint64 `json:"memory,omitempty"`
}

// Uptime 為開機至今的時間, 單位為秒.
type Uptime float64

// MarshalJSON 以固定 2 位小數輸出, 與 /proc/uptime 的寫法一致.
func (u Uptime) MarshalJSON() ([]byte, error) {
	f := float64(u)
	if math.IsNaN(f) || math.IsInf(f, 0) {
		return nil, fmt.Errorf("protocol: invalid uptime %v", f)
	}
	return strconv.AppendFloat(nil, f, 'f', 2, 64), nil
}

// CPUProcess 為主機上的一個程序. PID 與 StartTime 一律提供, 其餘取不到的成員
// 省略.
type CPUProcess struct {
	PID int `json:"pid"`
	// StartTime 為 /proc/<pid>/stat 的 starttime 原值, 與 PID 一起識別程序.
	StartTime uint64 `json:"start_time"`
	PPID      *int   `json:"ppid,omitempty"`
	User      string `json:"user,omitempty"`
	Cmd       string `json:"cmd,omitempty"`
	// CPUTimeMs 為 utime 與 stime 之和, 單位為毫秒.
	CPUTimeMs *uint64 `json:"cpu_time_ms,omitempty"`
	// Mem 為常駐記憶體, 單位為位元組.
	Mem *uint64 `json:"mem,omitempty"`
}

// GPUSample 為一張 GPU 的一筆取樣. 數值欄位取不到, 或未被 set_fields 選取時
// 為 nil, 自物件中省略.
type GPUSample struct {
	ID   int  `json:"id"`
	Util *int `json:"util,omitempty"`
	// SMUtil, SMOccupancy 與 TensorUtil 依序為 GPM 的 SM 使用率, SM 佔用率與 tensor
	// 使用率, 只有支援 GPM 的 NVIDIA GPU 提供.
	SMUtil      *int    `json:"sm_util,omitempty"`
	SMOccupancy *int    `json:"sm_occupancy,omitempty"`
	TensorUtil  *int    `json:"tensor_util,omitempty"`
	MemUsed     *uint64 `json:"mem_used,omitempty"`
	Temp        *int    `json:"temp,omitempty"`
	PowerW      *int    `json:"power_w,omitempty"`
	ClockGPU    *int    `json:"clock_gpu,omitempty"`
	ClockMem    *int    `json:"clock_mem,omitempty"`
	// Fan 為 NVIDIA 驅動設定的目標轉速百分比時可能超過 100, 照原值回傳.
	Fan *int `json:"fan,omitempty"`
	Enc *int `json:"enc,omitempty"`
	Dec *int `json:"dec,omitempty"`
	// GPUProcs 為程序列表. nil 表示取不到或未被選取, 自物件中省略; 取得但沒有
	// 程序時為非 nil 的空 slice, 編碼為 [].
	GPUProcs []Process `json:"gpu_procs,omitzero"`
}

// UnmarshalJSON 解碼 GPU 的取樣. 協定版本 1 的程序列表名稱為 procs, 物件沒有
// gpu_procs 而有 procs 時, 以 procs 作為程序列表.
func (g *GPUSample) UnmarshalJSON(b []byte) error {
	type plain GPUSample
	aux := struct {
		*plain
		LegacyProcs []Process `json:"procs"`
	}{plain: (*plain)(g)}
	if err := json.Unmarshal(b, &aux); err != nil {
		return err
	}
	if g.GPUProcs == nil && aux.LegacyProcs != nil {
		g.GPUProcs = aux.LegacyProcs
	}
	return nil
}

// Process 為使用某張 GPU 的一個程序. 取不到的欄位自物件中省略.
//
// AMD 與 Intel 沒有遠端可直接讀取的程序使用率, 改以各引擎的原始累計值回傳,
// 由本機保留上一筆自行相減; 遠端不保留前一筆.
type Process struct {
	PID  int     `json:"pid"`
	User string  `json:"user,omitempty"`
	Mem  *uint64 `json:"mem,omitempty"`
	// Util 為程序的 GPU 使用率百分比, 只有 NVIDIA 提供.
	Util *int   `json:"util,omitempty"`
	Cmd  string `json:"cmd,omitempty"`
	// Engines 為 fdinfo 的 drm-engine-<引擎> 累計忙碌時間, 單位為奈秒, 以引擎
	// 名稱為鍵. i915 與 amdgpu 提供.
	Engines map[string]uint64 `json:"engines,omitempty"`
	// EngineCapacity 為 fdinfo 的 drm-engine-capacity-<引擎>, 即該類引擎的數量,
	// 換算使用率時作為分母的倍數; fdinfo 未列出時省略, 意為 1.
	EngineCapacity map[string]uint64 `json:"engine_capacity,omitempty"`
	// Cycles 與 TotalCycles 為 xe 驅動 fdinfo 的 drm-cycles-<引擎> 與
	// drm-total-cycles-<引擎>, 兩者各自的差值相除即為使用率.
	Cycles      map[string]uint64 `json:"cycles,omitempty"`
	TotalCycles map[string]uint64 `json:"total_cycles,omitempty"`
}

// Ack 為遠端對設定類指令的確認回應, 帶有實際套用的值.
type Ack struct {
	Type string `json:"type"`
	Cmd  string `json:"cmd"`
	// Ms 為 set_interval 實際套用的間隔.
	Ms *int `json:"ms,omitempty"`
	// Fields 為 set_fields 實際套用的欄位, 依 SampleFields 的順序排列.
	Fields []string `json:"fields,omitzero"`
}

// Error 為遠端回報錯誤的訊息.
type Error struct {
	Type string    `json:"type"`
	TS   Timestamp `json:"ts"`
	Msg  string    `json:"msg"`
}

// Pong 為遠端對 ping 的回應.
type Pong struct {
	Type string `json:"type"`
}

// Command 為本機送往遠端的指令.
type Command struct {
	Cmd string `json:"cmd"`
	// Ms 只用於 set_interval, nil 表示省略, 等同 DefaultIntervalMs.
	Ms *int `json:"ms,omitempty"`
	// Fields 只用於 set_fields, nil 表示省略, 等同全部欄位; 非 nil 的空
	// slice 表示不輸出任何可選取的欄位.
	Fields []string `json:"fields,omitzero"`
}

// Envelope 只取出訊息的 type 欄位, 供本機判斷訊息種類後再解碼為對應型別.
type Envelope struct {
	Type string `json:"type"`
}

// MessageType 回傳一行訊息的 type 欄位.
func MessageType(line []byte) (string, error) {
	var e Envelope
	if err := json.Unmarshal(line, &e); err != nil {
		return "", err
	}
	return e.Type, nil
}

// ValidInterval 回報 ms 是否在 MinIntervalMs 至 MaxIntervalMs 的範圍內.
func ValidInterval(ms int) bool {
	return ms >= MinIntervalMs && ms <= MaxIntervalMs
}
