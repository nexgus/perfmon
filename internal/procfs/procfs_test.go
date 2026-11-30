package procfs

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestFormatCmdline(t *testing.T) {
	if got := FormatCmdline([]byte("python\x00train.py\x00--lr\x000.1\x00")); got != "python train.py --lr 0.1" {
		t.Errorf("got %q", got)
	}
	long := strings.Repeat("a", MaxCmdLen+100)
	if got := FormatCmdline([]byte(long)); len(got) != MaxCmdLen {
		t.Errorf("len = %d, want %d", len(got), MaxCmdLen)
	}
}

func TestReadStatus(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "status")
	body := "Name:\tx\nUid:\t1000\t1000\t1000\t1000\nVmRSS:\t   2048 kB\n"
	if err := os.WriteFile(path, []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
	st, err := ReadStatus(path)
	if err != nil || !st.HasUID || st.UID != 1000 || !st.HasRSS || st.RSSKB != 2048 {
		t.Errorf("status = %+v, %v", st, err)
	}
	if err := os.WriteFile(path, []byte("Name:\tkthreadd\nUid:\t0\t0\t0\t0\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	st, _ = ReadStatus(path)
	if !st.HasUID || st.HasRSS {
		t.Errorf("kernel thread status = %+v", st)
	}
	if _, err := ReadStatus(filepath.Join(dir, "none")); err == nil {
		t.Error("missing file accepted")
	}
}
