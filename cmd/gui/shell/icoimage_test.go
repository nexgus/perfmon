package shell

import (
	"bytes"
	"encoding/binary"
	"image/png"
	"testing"

	"rsm/assets/icon"
)

// icoImageWidth 回傳 icoImage 挑出的影像寬度, 影像可能是 BMP (BITMAPINFOHEADER) 或 PNG.
func icoImageWidth(t *testing.T, img []byte) int {
	t.Helper()
	if bytes.HasPrefix(img, []byte("\x89PNG")) {
		cfg, err := png.DecodeConfig(bytes.NewReader(img))
		if err != nil {
			t.Fatal(err)
		}
		return cfg.Width
	}
	if len(img) < 40 || binary.LittleEndian.Uint32(img) != 40 {
		t.Fatalf("image is neither PNG nor a BITMAPINFOHEADER bitmap")
	}
	return int(int32(binary.LittleEndian.Uint32(img[4:])))
}

func TestIcoImage(t *testing.T) {
	tests := []struct {
		name string
		ico  []byte
		size int
		want int
	}{
		{"animation frame, exact 16", icon.WinAnimFrames[0], 16, 16},
		{"animation frame, exact 20", icon.WinAnimFrames[3], 20, 20},
		{"animation frame, exact 40", icon.WinAnimFrames[7], 40, 40},
		{"animation frame, exact 64", icon.WinAnimFrames[19], 64, 64},
		{"animation frame, between sizes", icon.WinAnimFrames[5], 56, 64},
		{"animation frame, larger than all", icon.WinAnimFrames[5], 96, 64},
		{"application icon, exact 32", icon.WinApp, 32, 32},
		{"application icon, 20 uses 24", icon.WinApp, 20, 24},
		{"application icon, 40 uses 48", icon.WinApp, 40, 48},
		{"application icon, 256", icon.WinApp, 256, 256},
		{"application icon, larger than all", icon.WinApp, 512, 256},
	}
	for _, tc := range tests {
		img := icoImage(tc.ico, tc.size)
		if img == nil {
			t.Errorf("%s: no image", tc.name)
			continue
		}
		if got := icoImageWidth(t, img); got != tc.want {
			t.Errorf("%s: width = %d, want %d", tc.name, got, tc.want)
		}
	}
}

func TestIcoImageRejectsMalformed(t *testing.T) {
	for _, b := range [][]byte{nil, []byte("PNG"), {0, 0, 1, 0, 1, 0}, {0, 0, 2, 0, 0, 0}} {
		if img := icoImage(b, 16); img != nil {
			t.Errorf("icoImage(%v) = %d bytes, want nil", b, len(img))
		}
	}
	bad := append([]byte(nil), icon.WinAnimFrames[0]...)
	binary.LittleEndian.PutUint32(bad[6+12:], uint32(len(bad)))
	if img := icoImage(bad, 16); img != nil {
		t.Errorf("entry past the end of file: got %d bytes, want nil", len(img))
	}
}
