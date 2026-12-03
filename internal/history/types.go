// Package history 提供歷史畫面所需的查詢功能, 建立在 internal/recording 之上, 包括記錄檔清單與刪除,
// 曲線資料的降採樣查詢, 以及指定時刻的程序列表. 本套件不含畫面, 連線與記錄檔的寫入.
package history

import (
	"encoding/json"
	"fmt"
	"math"
	"strconv"
)

// Field 為取樣記錄中的數值欄位, 名稱與通訊協定 sample 訊息的欄位名稱相同.
type Field string

const (
	FieldUtil        Field = "util"
	FieldSMUtil      Field = "sm_util"
	FieldSMOccupancy Field = "sm_occupancy"
	FieldTensorUtil  Field = "tensor_util"
	FieldMemUsed     Field = "mem_used"
	FieldTemp        Field = "temp"
	FieldPowerW      Field = "power_w"
	FieldClockGPU    Field = "clock_gpu"
	FieldClockMem    Field = "clock_mem"
	FieldFan         Field = "fan"
	FieldEnc         Field = "enc"
	FieldDec         Field = "dec"
)

// AllFields 為所有數值欄位, 查詢未指定欄位時採用.
var AllFields = []Field{
	FieldUtil, FieldSMUtil, FieldSMOccupancy, FieldTensorUtil, FieldMemUsed,
	FieldTemp, FieldPowerW, FieldClockGPU, FieldClockMem, FieldFan, FieldEnc,
	FieldDec,
}

// Values 為緊湊的數值陣列. 留空的位置在記憶體中為 NaN, 編碼為 JSON 時輸出 null, 可與數值 0 區分.
type Values []float64

// MarshalJSON 將 NaN 與無限大輸出為 null.
func (v Values) MarshalJSON() ([]byte, error) {
	b := make([]byte, 0, len(v)*6+2)
	b = append(b, '[')
	for i, x := range v {
		if i > 0 {
			b = append(b, ',')
		}
		if math.IsNaN(x) || math.IsInf(x, 0) {
			b = append(b, "null"...)
		} else {
			b = strconv.AppendFloat(b, x, 'f', -1, 64)
		}
	}
	return append(b, ']'), nil
}

// UnmarshalJSON 將 null 還原為 NaN.
func (v *Values) UnmarshalJSON(data []byte) error {
	var p []*float64
	if err := json.Unmarshal(data, &p); err != nil {
		return err
	}
	out := make(Values, len(p))
	for i, x := range p {
		if x == nil {
			out[i] = math.NaN()
		} else {
			out[i] = *x
		}
	}
	*v = out
	return nil
}

// Curve 為單張 GPU 單一欄位的曲線. 降採樣時 Avg, Min, Max 皆有值且長度等於點數;
// 回傳原始取樣點時只有 Avg, Min 與 Max 為空. 查詢條件的 Stats 為真且降採樣時, Sum 與
// Count 為各像素範圍內該欄位有值的取樣的總和與筆數, Avg 即為 Sum 除以 Count.
type Curve struct {
	Avg   Values   `json:"avg"`
	Min   Values   `json:"min,omitempty"`
	Max   Values   `json:"max,omitempty"`
	Sum   Values   `json:"sum,omitempty"`
	Count []uint32 `json:"count,omitempty"`
}

// GPUCurves 為單張 GPU 的各欄位曲線, 鍵為欄位名稱.
type GPUCurves struct {
	ID     int              `json:"id"`
	Fields map[Field]*Curve `json:"fields"`
}

// CPUCurves 為一顆實體 CPU 的曲線. Util 為 UTIL (見 CPUUtil) 的曲線, 單位為百分比. Temp 為封裝
// 溫度的曲線, 單位為攝氏度; Clock 為時脈 (見 CPUClock) 的曲線, 單位為 MHz. 沒有溫度或時脈的取樣
// (含加入溫度與時脈之前的記錄檔) 為留空的點; 沒有溫度來源的實體 CPU 的 Temp 全為留空的點.
type CPUCurves struct {
	ID    int    `json:"id"`
	Util  *Curve `json:"util"`
	Temp  *Curve `json:"temp"`
	Clock *Curve `json:"clock"`
}

// MemoryCurves 為記憶體裝置的曲線. RAM 與 Swap 為記憶體與 swap 的佔比 (見 RAMPercent), 單位為
// 百分比, 每筆取樣先四捨五入為整數再降採樣; swap 總量為 0 的取樣為 Swap 留空的點.
type MemoryCurves struct {
	RAM  *Curve `json:"ram"`
	Swap *Curve `json:"swap"`
}

// SystemCurves 為系統小卡的曲線. PressureCPU, PressureIO 與 PressureMemory 為 CPU, I/O 與記憶體的
// 壓力, 單位為百分比; Load1 為 1 分鐘平均負載的原值 (兩位小數); Tasks 為程序與執行緒總數. 沒有
// 數值的取樣 (壓力為每次連線的第一筆, 以及加入系統小卡之前的記錄檔) 為留空的點.
type SystemCurves struct {
	PressureCPU    *Curve `json:"pressure_cpu"`
	PressureIO     *Curve `json:"pressure_io"`
	PressureMemory *Curve `json:"pressure_memory"`
	Load1          *Curve `json:"load1"`
	Tasks          *Curve `json:"tasks"`
}

// ReadingSeries 為歷史畫面文字讀數用的序列, 只有平均值, 長度與點的對應方式與 Result.Times 相同,
// 留空的點無值. 查詢條件的 Readings 為真時才回傳.
//
// LogicalCPUs 為與範圍重疊的檔案所列的全部邏輯 CPU 的使用率 (整數, 單位為百分比), 以全域編號為
// 鍵. 其餘為記憶體與主機整體的數值, 只於有記憶體的資料時提供: 用量與總量的單位為位元組, 各自
// 平均; SwapPercent 為 swap 的佔比, 每筆取樣先四捨五入為整數再平均, 算法與 MemoryCurves.RAM
// 相同; MemShared, MemCompressed, MemBuffers 與 MemCache 為記憶體已使用量分項的平均, 單位為位元組, 舊記錄檔沒有分項時皆為留空的點; Load1, Load5 與 Load15 為平均負載的原值 (兩位小數). RAM 的佔比讀數取 Memory.RAM 的平均.
// PressureCPU, PressureIO 與 PressureMemory 為三項壓力的平均, 單位為百分比; Tasks 為程序與執行緒
// 總數的平均; Uptime 為開機時間的平均, 單位為秒, 由區塊內的開機時間錨點展開 (見
// recording.ExpandUptime). 舊記錄檔沒有這些數值時皆為留空的點.
type ReadingSeries struct {
	LogicalCPUs    map[int]Values `json:"logical_cpus"`
	MemTotal       Values         `json:"mem_total,omitempty"`
	MemUsed        Values         `json:"mem_used,omitempty"`
	SwapTotal      Values         `json:"swap_total,omitempty"`
	SwapUsed       Values         `json:"swap_used,omitempty"`
	SwapPercent    Values         `json:"swap_percent,omitempty"`
	MemShared      Values         `json:"mem_shared,omitempty"`
	MemCompressed  Values         `json:"mem_compressed,omitempty"`
	MemBuffers     Values         `json:"mem_buffers,omitempty"`
	MemCache       Values         `json:"mem_cache,omitempty"`
	Load1          Values         `json:"load1,omitempty"`
	Load5          Values         `json:"load5,omitempty"`
	Load15         Values         `json:"load15,omitempty"`
	PressureCPU    Values         `json:"pressure_cpu,omitempty"`
	PressureIO     Values         `json:"pressure_io,omitempty"`
	PressureMemory Values         `json:"pressure_memory,omitempty"`
	Tasks          Values         `json:"tasks,omitempty"`
	Uptime         Values         `json:"uptime,omitempty"`
}

// GapReason 為無資料時段的原因種類, 供畫面依語言設定顯示.
type GapReason string

const (
	// GapUnknown 表示原因不明.
	GapUnknown GapReason = "unknown"
	// GapNotConnected 表示時段位於兩個記錄檔之間, 即未連線.
	GapNotConnected GapReason = "not_connected"
	// GapError 表示時段內有遠端送出的 error 訊息, Message 為其英文原文.
	GapError GapReason = "error"
	// GapDisconnect 表示時段內有斷線記錄, Message 為其斷線原因.
	GapDisconnect GapReason = "disconnect"
)

// Gap 為一段無資料時段, Start 與 End 為前一筆與後一筆取樣的時刻 (微秒), 可能超出查詢範圍, 畫面繪製時自行裁切.
// Message 只在 GapError 與 GapDisconnect 時有值.
type Gap struct {
	Start   int64     `json:"start"`
	End     int64     `json:"end"`
	Reason  GapReason `json:"reason"`
	Message string    `json:"message,omitempty"`
}

// Result 為曲線查詢的結果.
//
// Binned 為假時, Times 為範圍內每筆取樣的時刻, 各曲線的點與之逐一對應.
// Binned 為真時, 範圍被均分為 Width 個像素範圍, Times[i] 為第 i 個像素範圍的起點,
// 各曲線的第 i 點為該像素範圍的統計, 沒有任何取樣的像素範圍為留空.
//
// Breaks 的每個元素 i 表示第 i 點與第 i+1 點之間為無資料時段, 曲線須在此斷開;
// 兩點之間若有留空的點, 曲線本來就會斷開, 不列入 Breaks.
//
// Last 為範圍內最後一筆取樣的時刻, Samples 為 0 時為 0. 查詢條件的 Stats 為真且降採樣時,
// Counts 為各像素範圍內的取樣筆數.
//
// FileMax 只於監看畫面的查詢提供, 為寫入中的記錄檔 (含尚未存檔的取樣) 每張 GPU 每個欄位
// 至查詢當下的最大值, 不受查詢範圍與欄位限制; 其餘查詢為 nil. FileMaxHost 同樣只於監看畫面的
// 查詢提供, 為同一範圍內實體 CPU 與系統的換算曲線的最大值, 見 HostFileMax.
//
// CPUs 為與範圍重疊的檔案所列的各實體 CPU, 依編號遞增. LogicalCPUs 以邏輯 CPU 的全域編號為鍵,
// 只含查詢條件 LogicalCPUs 所列且存在於這些檔案者. Memory 與 System 於這些檔案皆沒有記憶體的
// 資料 (協定版本 1) 時為 nil. 四者的點與 Times 的對應方式與 GPUs 相同. Readings 只於查詢條件的 Readings 為真時提供.
type Result struct {
	From        int64          `json:"from"`
	To          int64          `json:"to"`
	Width       int            `json:"width"`
	Binned      bool           `json:"binned"`
	Samples     int            `json:"samples"`
	Last        int64          `json:"last"`
	Counts      []uint32       `json:"counts,omitempty"`
	Times       []int64        `json:"times"`
	Breaks      []int          `json:"breaks"`
	GPUs        []GPUCurves    `json:"gpus"`
	CPUs        []CPUCurves    `json:"cpus"`
	LogicalCPUs map[int]*Curve `json:"logical_cpus"`
	Memory      *MemoryCurves  `json:"memory"`
	System      *SystemCurves  `json:"system"`
	Readings    *ReadingSeries `json:"readings,omitempty"`
	Gaps        []Gap          `json:"gaps"`
	FileMax     []GPUFileMax   `json:"file_max,omitempty"`
	FileMaxHost *HostFileMax   `json:"file_max_host,omitempty"`
}

func validateFields(fields []Field) ([]Field, error) {
	if len(fields) == 0 {
		return AllFields, nil
	}
	seen := make(map[Field]bool, len(fields))
	out := make([]Field, 0, len(fields))
	for _, f := range fields {
		known := false
		for _, a := range AllFields {
			if a == f {
				known = true
				break
			}
		}
		if !known {
			return nil, fmt.Errorf("history: unknown field %q", f)
		}
		if !seen[f] {
			seen[f] = true
			out = append(out, f)
		}
	}
	return out, nil
}
