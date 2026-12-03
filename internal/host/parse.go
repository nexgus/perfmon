package host

import (
	"bytes"
	"encoding/binary"
	"math"
	"strconv"
	"strings"

	"perfmon/internal/protocol"
)

// atClkTck 為 auxv 中 AT_CLKTCK 的類型編號.
const atClkTck = 17

// parseClockTick 自 /proc/self/auxv 的內容取出 AT_CLKTCK. auxv 為一連串以
// 本機字組大小編碼的 (類型, 值) 配對, 以 AT_NULL (0) 結尾.
func parseClockTick(b []byte) (uint64, bool) {
	word := strconv.IntSize / 8
	for len(b) >= 2*word {
		typ, val := readWord(b[:word]), readWord(b[word:2*word])
		b = b[2*word:]
		if typ == 0 {
			return 0, false
		}
		if typ == atClkTck {
			return val, val > 0
		}
	}
	return 0, false
}

func readWord(b []byte) uint64 {
	if len(b) == 4 {
		return uint64(binary.NativeEndian.Uint32(b))
	}
	return binary.NativeEndian.Uint64(b)
}

// parseStat 解析 /proc/stat 的 cpu<N> 各列, 不含總計的 cpu 列. 欄位不足八欄時
// 缺的欄位以 0 計; guest 與 guest_nice 已計入 user 與 nice, 不重複加入.
func parseStat(b []byte) []protocol.LogicalCPU {
	var out []protocol.LogicalCPU
	for _, line := range strings.Split(string(b), "\n") {
		fields := strings.Fields(line)
		if len(fields) == 0 || !strings.HasPrefix(fields[0], "cpu") {
			continue
		}
		id, err := strconv.Atoi(fields[0][len("cpu"):])
		if err != nil || id < 0 {
			continue
		}
		var v [8]uint64
		bad := false
		for i := 0; i < 8 && i+1 < len(fields); i++ {
			if v[i], err = strconv.ParseUint(fields[i+1], 10, 64); err != nil {
				bad = true
				break
			}
		}
		if bad {
			continue
		}
		var total uint64
		for _, x := range v {
			total += x
		}
		// 第 4, 5 欄為 idle 與 iowait.
		out = append(out, protocol.LogicalCPU{ID: id, Busy: total - v[3] - v[4], Total: total})
	}
	return out
}

// parseMeminfo 解析 /proc/meminfo, 記憶體的分項算法與 htop 相同. 缺少 MemTotal 或 MemFree
// 時回傳 nil, 其餘各列缺少時以 0 計. 所有減法皆以 sub 防止無號整數下溢, 不足時取 0: cache
// 為 Cached 加 SReclaimable 減 Shmem, 核心的數值異常使 Shmem 較大時取 0; 純 used 為
// MemTotal 減 MemFree, Buffers, Cached, SReclaimable 之和, 該和大於 MemTotal 時改減
// MemFree, 再減 compressed 且不小於 0. 已使用量為純 used, shared 與 compressed 之和,
// 不採用 htop 對 ZFS ARC 的調整.
func parseMeminfo(b []byte) *protocol.Memory {
	vals := map[string]uint64{}
	for _, line := range strings.Split(string(b), "\n") {
		key, rest, ok := strings.Cut(line, ":")
		if !ok {
			continue
		}
		f := strings.Fields(rest)
		if len(f) == 0 {
			continue
		}
		n, err := strconv.ParseUint(f[0], 10, 64)
		if err != nil {
			continue
		}
		if len(f) > 1 && f[1] == "kB" {
			n *= 1024
		}
		vals[key] = n
	}
	total, ok1 := vals["MemTotal"]
	free, ok2 := vals["MemFree"]
	if !ok1 || !ok2 {
		return nil
	}
	buffers, cached, reclaimable := vals["Buffers"], vals["Cached"], vals["SReclaimable"]
	shared, compressed := vals["Shmem"], vals["Zswap"]
	cache := sub(cached+reclaimable, shared)
	var used uint64
	if sum := free + buffers + cached + reclaimable; sum <= total {
		used = total - sum
	} else {
		used = sub(total, free)
	}
	used = sub(used, compressed)
	return &protocol.Memory{
		Total:      total,
		Used:       used + shared + compressed,
		Shared:     &shared,
		Compressed: &compressed,
		Buffers:    &buffers,
		Cache:      &cache,
		SwapTotal:  vals["SwapTotal"],
		SwapUsed:   sub(vals["SwapTotal"], vals["SwapFree"]),
	}
}

// sub 回傳 a 減 b, 不足時為 0.
func sub(a, b uint64) uint64 {
	if b > a {
		return 0
	}
	return a - b
}

// parseLoadAvg 解析 /proc/loadavg 的前三個數字.
func parseLoadAvg(b []byte) *protocol.LoadAvg {
	f := strings.Fields(string(b))
	if len(f) < 3 {
		return nil
	}
	var l protocol.LoadAvg
	for i := range l {
		v, err := strconv.ParseFloat(f[i], 64)
		if err != nil {
			return nil
		}
		l[i] = v
	}
	return &l
}

// parseTasks 解析 /proc/loadavg 第四欄斜線之後的數字, 即程序與執行緒總數, 例如 "3/4609"
// 中的 4609. 該欄不存在或無法解析時回傳 nil.
func parseTasks(b []byte) *uint64 {
	f := strings.Fields(string(b))
	if len(f) < 4 {
		return nil
	}
	_, after, ok := strings.Cut(f[3], "/")
	if !ok {
		return nil
	}
	v, err := strconv.ParseUint(after, 10, 64)
	if err != nil {
		return nil
	}
	return &v
}

// parsePressure 解析 /proc/pressure/<資源> 的 some 行, 回傳其 total, 單位為微秒. 該行格式為
// "some avg10=0.00 avg60=0.00 avg300=0.00 total=12345". 沒有 some 行或其中沒有可解析的 total
// 時 ok 為假.
func parsePressure(b []byte) (v uint64, ok bool) {
	for _, line := range strings.Split(string(b), "\n") {
		f := strings.Fields(line)
		if len(f) == 0 || f[0] != "some" {
			continue
		}
		for _, kv := range f[1:] {
			if val, found := strings.CutPrefix(kv, "total="); found {
				n, err := strconv.ParseUint(val, 10, 64)
				return n, err == nil
			}
		}
		return 0, false
	}
	return 0, false
}

// parseUptime 解析 /proc/uptime 的第一欄, 即開機至今的秒數. 無法解析或為負值時回傳 nil.
func parseUptime(b []byte) *protocol.Uptime {
	f := strings.Fields(string(b))
	if len(f) == 0 {
		return nil
	}
	v, err := strconv.ParseFloat(f[0], 64)
	if err != nil || v < 0 || math.IsInf(v, 0) || math.IsNaN(v) {
		return nil
	}
	u := protocol.Uptime(v)
	return &u
}

// procStat 為 /proc/<pid>/stat 中取用的欄位.
type procStat struct {
	comm       string
	startTime  uint64
	ppid       int
	hasPPID    bool
	cpuTicks   uint64
	hasCPUTime bool
}

// parseProcStat 解析 /proc/<pid>/stat. comm 可含空白與括號, 因此以第一個 '('
// 與最後一個 ')' 界定; 其後的欄位自第 3 欄 (state) 起以空白分隔. starttime
// (第 22 欄) 解析失敗時 ok 為 false, ppid 與 CPU 時間解析失敗時只標示為沒有.
func parseProcStat(b []byte) (st procStat, ok bool) {
	open := bytes.IndexByte(b, '(')
	end := bytes.LastIndexByte(b, ')')
	if open < 0 || end < open {
		return st, false
	}
	st.comm = string(b[open+1 : end])
	f := strings.Fields(string(b[end+1:]))
	// f[0] 為第 3 欄, 故第 N 欄為 f[N-3].
	if len(f) < 22-3+1 {
		return st, false
	}
	start, err := strconv.ParseUint(f[22-3], 10, 64)
	if err != nil {
		return st, false
	}
	st.startTime = start
	if v, err := strconv.Atoi(f[4-3]); err == nil {
		st.ppid, st.hasPPID = v, true
	}
	ut, err1 := strconv.ParseUint(f[14-3], 10, 64)
	stm, err2 := strconv.ParseUint(f[15-3], 10, 64)
	if err1 == nil && err2 == nil {
		st.cpuTicks, st.hasCPUTime = ut+stm, true
	}
	return st, true
}

// parseMilliCelsius 解析 hwmon temp<k>_input 的內容, 其單位為千分之一攝氏度, 回傳四捨五入後
// 的整數攝氏度.
func parseMilliCelsius(b []byte) (v int, ok bool) {
	m, err := strconv.ParseInt(strings.TrimSpace(string(b)), 10, 64)
	if err != nil {
		return 0, false
	}
	return int(math.Round(float64(m) / 1000)), true
}
