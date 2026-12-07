//go:build !windows

package gpu

import (
	"os"
	"path/filepath"
	"strconv"

	"rsm/internal/procfs"
)

// procInfo 自 /proc 讀取程序的使用者與指令列, 並快取 UID 對應的使用者名稱.
type procInfo struct {
	root  string
	users *procfs.Users
}

func newProcInfo(root string) *procInfo {
	return &procInfo{root: root, users: procfs.NewUsers()}
}

// user 回傳程序的使用者名稱; 名稱查不到時回傳 UID 的十進位字串, 程序不存在
// 時回傳空字串.
func (p *procInfo) user(pid int) string {
	st, err := procfs.ReadStatus(filepath.Join(p.root, strconv.Itoa(pid), "status"))
	if err != nil || !st.HasUID {
		return ""
	}
	return p.users.Name(st.UID)
}

// cmd 回傳程序的指令列, 參數間以空白分隔. 指令列為空 (例如 zombie 程序) 時
// 改用 comm 並加上方括號; 皆讀不到時回傳空字串.
func (p *procInfo) cmd(pid int) string {
	dir := filepath.Join(p.root, strconv.Itoa(pid))
	if b, err := os.ReadFile(filepath.Join(dir, "cmdline")); err == nil {
		if s := procfs.FormatCmdline(b); s != "" {
			return s
		}
	}
	if s, err := readTrim(filepath.Join(dir, "comm")); err == nil && s != "" {
		return "[" + s + "]"
	}
	return ""
}
