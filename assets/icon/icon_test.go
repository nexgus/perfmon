package icon

import (
	"bytes"
	"encoding/binary"
	"image/png"
	"testing"
)

func TestMacAnimFrames(t *testing.T) {
	for i, b := range MacAnimFrames {
		cfg, err := png.DecodeConfig(bytes.NewReader(b))
		if err != nil {
			t.Fatalf("frame %d: %v", i, err)
		}
		if cfg.Width != 512 || cfg.Height != 512 {
			t.Errorf("frame %d: %dx%d, want 512x512", i, cfg.Width, cfg.Height)
		}
	}
}

func TestWinAnimFrames(t *testing.T) {
	want := []int{16, 20, 24, 32, 40, 48, 64}
	for i, b := range WinAnimFrames {
		if len(b) < 6 || binary.LittleEndian.Uint16(b[2:]) != 1 {
			t.Fatalf("frame %d: not an .ico file", i)
		}
		n := int(binary.LittleEndian.Uint16(b[4:]))
		if n != len(want) {
			t.Fatalf("frame %d: %d images, want %d", i, n, len(want))
		}
		for j := 0; j < n; j++ {
			e := b[6+16*j:]
			if w, bpp := int(e[0]), binary.LittleEndian.Uint16(e[6:]); w != want[j] || bpp != 32 {
				t.Errorf("frame %d image %d: width %d, %d bpp; want %d, 32 bpp", i, j, w, bpp, want[j])
			}
		}
	}
}

func TestStaticIcons(t *testing.T) {
	if len(App) == 0 || len(WinApp) == 0 {
		t.Fatal("static application icon is empty")
	}
}
