package shell

import (
	"bytes"
	"image/color"
	"image/png"
	"testing"
)

var allMenuIconKinds = []menuIconKind{menuIconSettings, menuIconExit, menuIconLicenses, menuIconAbout}

func TestMenuIconSizeAndContent(t *testing.T) {
	for _, dark := range []bool{false, true} {
		want := menuIconColorFor(dark)
		for _, kind := range allMenuIconKinds {
			for _, size := range []int{13, 15, 16, 19, 20, 24, 32, 48} {
				img := drawMenuIcon(kind, size, dark)
				if b := img.Bounds(); b.Dx() != size || b.Dy() != size {
					t.Fatalf("kind %d size %d: 尺寸為 %v", kind, size, b)
				}
				visible, full := 0, 0
				for i := 0; i < len(img.Pix); i += 4 {
					if img.Pix[i+3] > 0 {
						visible++
					}
					if img.Pix[i+3] == 255 {
						full++
						if got := (color.RGBA{img.Pix[i], img.Pix[i+1], img.Pix[i+2], 255}); got != want {
							t.Fatalf("kind %d size %d dark %v: 不透明像素為 %v, 應為 %v", kind, size, dark, got, want)
						}
					}
				}
				if visible == 0 {
					t.Errorf("kind %d size %d dark %v: 全透明", kind, size, dark)
				}
				if full == 0 {
					t.Errorf("kind %d size %d dark %v: 沒有完整覆蓋的像素, 線條過淡", kind, size, dark)
				}
				if img.RGBAAt(0, 0).A != 0 {
					t.Errorf("kind %d size %d dark %v: 角落不透明, 背景應為透明", kind, size, dark)
				}
				if visible > size*size*3/4 {
					t.Errorf("kind %d size %d dark %v: 覆蓋 %d 個像素, 不像線條圖示", kind, size, dark, visible)
				}
			}
		}
	}
}

func TestMenuIconColors(t *testing.T) {
	if menuIconColorFor(false) == menuIconColorFor(true) {
		t.Error("淺色與深色選單的圖示顏色應不同")
	}
	if menuIconColorFor(false).R >= 0x80 || menuIconColorFor(true).R <= 0x80 {
		t.Error("淺色選單應用深灰, 深色選單應用淺灰")
	}
}

func TestMenuIconPNG(t *testing.T) {
	for _, dark := range []bool{false, true} {
		for _, kind := range allMenuIconKinds {
			img, err := png.Decode(bytes.NewReader(menuIconPNG(kind, 16, dark)))
			if err != nil {
				t.Fatalf("kind %d dark %v: 無法解碼 PNG: %v", kind, dark, err)
			}
			if b := img.Bounds(); b.Dx() != 16 || b.Dy() != 16 {
				t.Errorf("kind %d dark %v: PNG 尺寸為 %v", kind, dark, b)
			}
		}
	}
}

func TestMenuIconDegenerateSize(t *testing.T) {
	if img := drawMenuIcon(menuIconAbout, 0, false); img.Bounds().Dx() != 0 {
		t.Errorf("邊長 0 應得空圖片")
	}
}

func TestGearShape(t *testing.T) {
	for _, size := range []int{13, 16} {
		img := drawMenuIcon(menuIconSettings, size, false)
		if a := img.RGBAAt(size/2, size/2).A; a != 0 {
			t.Errorf("size %d: 實心齒輪的中心孔應為透明, alpha 為 %d", size, a)
		}
		if a := img.RGBAAt(size/2, size/2-size*3/8).A; a == 0 {
			t.Errorf("size %d: 頂端的齒應不透明", size)
		}
	}
	for _, size := range []int{20, 24, 32} {
		img := drawMenuIcon(menuIconSettings, size, false)
		top := false
		for y := 0; y < size*3/16; y++ {
			if img.RGBAAt(size/2, y).A > 0 {
				top = true
			}
		}
		if !top {
			t.Errorf("size %d: 頂端的齒應有線條", size)
		}
	}
}

func TestDocumentLineCount(t *testing.T) {
	for _, size := range []float32{20, 24, 32} {
		w := strokeWidth(int(size))
		last := documentRows[len(documentRows)-1]*size + w/2
		inner := 0.9*size - w
		if inner-last < w {
			t.Errorf("size %v: 最下一條橫線與文件下緣的空隙 %.2f 小於線寬 %.2f", size, inner-last, w)
		}
	}
}
