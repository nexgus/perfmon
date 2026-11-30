package host

import (
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"

	"perfmon/internal/protocol"
)

// readCPUs 依 /proc/stat 所列的邏輯 CPU 組出實體 CPU 列表. 邏輯 CPU 所屬的
// 實體 CPU 取自 physical_package_id; 該檔讀不到或值為負數時歸入編號 0.
func readCPUs(procRoot, sysRoot string) []protocol.CPU {
	b, err := os.ReadFile(filepath.Join(procRoot, "stat"))
	if err != nil {
		return nil
	}
	logical := parseStat(b)
	if len(logical) == 0 {
		return nil
	}
	names := cpuinfoNames(procRoot)
	pcores, ecores, hybrid := coreTypes(sysRoot)

	groups := map[int][]int{}
	for _, l := range logical {
		pkg := 0
		p := filepath.Join(sysRoot, "devices", "system", "cpu", "cpu"+strconv.Itoa(l.ID), "topology", "physical_package_id")
		if s, err := os.ReadFile(p); err == nil {
			if v, err := strconv.Atoi(strings.TrimSpace(string(s))); err == nil && v >= 0 {
				pkg = v
			}
		}
		groups[pkg] = append(groups[pkg], l.ID)
	}
	ids := make([]int, 0, len(groups))
	for id := range groups {
		ids = append(ids, id)
	}
	sort.Ints(ids)

	cpus := make([]protocol.CPU, 0, len(ids))
	for _, id := range ids {
		members := groups[id]
		sort.Ints(members)
		c := protocol.CPU{ID: id, Name: names[id], LogicalCPUs: members}
		if hybrid {
			c.PCores = intersect(members, pcores)
			c.ECores = intersect(members, ecores)
		}
		cpus = append(cpus, c)
	}
	return cpus
}

// cpuinfoNames 回傳 /proc/cpuinfo 中 physical id 對應的 model name. 沒有
// physical id 的段落不列入.
func cpuinfoNames(procRoot string) map[int]string {
	names := map[int]string{}
	b, err := os.ReadFile(filepath.Join(procRoot, "cpuinfo"))
	if err != nil {
		return names
	}
	for _, block := range strings.Split(string(b), "\n\n") {
		var name string
		phys := -1
		for _, line := range strings.Split(block, "\n") {
			key, val, ok := strings.Cut(line, ":")
			if !ok {
				continue
			}
			switch strings.TrimSpace(key) {
			case "model name":
				name = strings.TrimSpace(val)
			case "physical id":
				if v, err := strconv.Atoi(strings.TrimSpace(val)); err == nil {
					phys = v
				}
			}
		}
		if phys >= 0 && name != "" {
			if _, dup := names[phys]; !dup {
				names[phys] = name
			}
		}
	}
	return names
}

// coreTypes 讀取效能核心與節能核心的邏輯 CPU 編號. 兩個檔案都不存在或都無法
// 解析時 hybrid 為 false, 表示沒有核心類型的資訊.
func coreTypes(sysRoot string) (p, e []int, hybrid bool) {
	read := func(name string) ([]int, bool) {
		b, err := os.ReadFile(filepath.Join(sysRoot, "devices", name, "cpus"))
		if err != nil {
			return nil, false
		}
		return parseList(string(b))
	}
	p, okP := read("cpu_core")
	e, okE := read("cpu_atom")
	return p, e, okP || okE
}

// intersect 回傳 a 與 b 的交集, 皆為遞增序列; 交集為空時回傳 nil.
func intersect(a, b []int) []int {
	in := make(map[int]bool, len(b))
	for _, v := range b {
		in[v] = true
	}
	var out []int
	for _, v := range a {
		if in[v] {
			out = append(out, v)
		}
	}
	return out
}
