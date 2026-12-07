// Package procfs 提供讀取 /proc/<pid> 下程序資訊的共用函數, 供 GPU 與 CPU 的
// 程序列表使用. 本套件只讀檔案, 不含只能在 Linux 編譯的程式.
package procfs

import (
	"bufio"
	"bytes"
	"os"
	"os/user"
	"strconv"
	"strings"
	"sync"
)

// MaxCmdLen 為程序指令列輸出的最大位元組數, 超過者截斷, 避免極長的指令列
// (例如帶完整 classpath 的 java) 使每筆 sample 過大.
const MaxCmdLen = 512

// Status 為 /proc/<pid>/status 中本套件取用的欄位.
type Status struct {
	// UID 為 Uid 列的第一個值, 即實際 UID; HasUID 為 false 時無意義.
	UID    int
	HasUID bool
	// RSSKB 為 VmRSS 列的值, 單位為 kB; 核心執行緒沒有此列, HasRSS 為 false.
	RSSKB  uint64
	HasRSS bool
}

// ReadStatus 讀取 /proc/<pid>/status 檔案 path. 檔案無法開啟時回傳錯誤.
func ReadStatus(path string) (Status, error) {
	f, err := os.Open(path)
	if err != nil {
		return Status{}, err
	}
	defer f.Close()
	var s Status
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		line := sc.Text()
		switch {
		case strings.HasPrefix(line, "Uid:"):
			fields := strings.Fields(line[len("Uid:"):])
			if len(fields) > 0 {
				if uid, err := strconv.Atoi(fields[0]); err == nil {
					s.UID, s.HasUID = uid, true
				}
			}
		case strings.HasPrefix(line, "VmRSS:"):
			fields := strings.Fields(line[len("VmRSS:"):])
			if len(fields) > 0 {
				if kb, err := strconv.ParseUint(fields[0], 10, 64); err == nil {
					s.RSSKB, s.HasRSS = kb, true
				}
			}
		}
	}
	if err := sc.Err(); err != nil {
		return Status{}, err
	}
	return s, nil
}

// FormatCmdline 將以 NUL 分隔的 /proc/<pid>/cmdline 內容轉為以空白分隔的字串,
// 並截斷至 MaxCmdLen.
func FormatCmdline(b []byte) string {
	b = bytes.TrimRight(b, "\x00")
	s := strings.TrimSpace(string(bytes.ReplaceAll(b, []byte{0}, []byte{' '})))
	if len(s) > MaxCmdLen {
		s = strings.ToValidUTF8(s[:MaxCmdLen], "")
	}
	return s
}

// Users 快取 UID 對應的使用者名稱, 可由多個 goroutine 同時使用.
type Users struct {
	mu    sync.Mutex
	names map[int]string
}

// NewUsers 建立空的快取.
func NewUsers() *Users {
	return &Users{names: map[int]string{}}
}

// Name 回傳 uid 的使用者名稱; 名稱查不到時回傳 uid 的十進位字串.
func (u *Users) Name(uid int) string {
	u.mu.Lock()
	defer u.mu.Unlock()
	if name, ok := u.names[uid]; ok {
		return name
	}
	name := strconv.Itoa(uid)
	// CGO_ENABLED=0 時 os/user 只讀 /etc/passwd, 由 LDAP 等管理的帳號查不到,
	// 此時以 UID 代替.
	if usr, err := user.LookupId(name); err == nil {
		name = usr.Username
	}
	u.names[uid] = name
	return name
}
