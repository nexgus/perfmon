package shell

import (
	"bytes"
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"math"

	"golang.org/x/image/vector"
)

// 本檔繪製 Windows 主選單項目左側的圖示, 造型與 macOS 選單所用的 SF Symbols 同概念
// (齒輪, 圓角方框內的 x, 折角文件, 圓圈內的 i), 為單一顏色, 線條粗細一致的線條圖示.
// SF Symbols 的授權只允許用於 Apple 平台, 故 Windows 的圖示自行繪製. 繪製函數與平台無關,
// 可於任何平台產生圖片.

// menuIconKind 為選單圖示的種類.
type menuIconKind int

const (
	menuIconSettings menuIconKind = iota
	menuIconExit
	menuIconLicenses
	menuIconAbout
)

// 圖示顏色隨選單的深淺色切換, 皆接近選單文字的顏色, 使圖示與文字的視覺重量相當.
// 淺色選單的文字為黑色系, 深色選單的文字為 RGB 222 (Wails 的深色選單文字色).
var (
	menuIconLightColor = color.RGBA{0x33, 0x33, 0x33, 0xff}
	menuIconDarkColor  = color.RGBA{0xd0, 0xd0, 0xd0, 0xff}
)

// menuIconColorFor 回傳淺色 (dark 為 false) 或深色選單所用的圖示顏色.
func menuIconColorFor(dark bool) color.RGBA {
	if dark {
		return menuIconDarkColor
	}
	return menuIconLightColor
}

// smallIconLimit 為小尺寸圖示的上限: 邊長小於此值的圖示改用對齊像素格的造型, 其餘維持
// 一般造型.
const smallIconLimit = 20

// strokeWidth 回傳邊長為 size 的圖示的線寬, 各圖示共用, 使線條粗細一致. 小尺寸為恰好
// 1 像素, 線條中心落在半像素上時邊緣與像素格重合, 不會因反鋸齒而變淡.
func strokeWidth(size int) float32 {
	if size < smallIconLimit {
		return 1
	}
	return float32(size) / 12
}

// menuIconPNG 回傳邊長為 size 的 kind 圖示的 PNG 位元組, 背景透明, dark 為 true 時使用
// 深色選單的顏色.
func menuIconPNG(kind menuIconKind, size int, dark bool) []byte {
	var buf bytes.Buffer
	if err := png.Encode(&buf, drawMenuIcon(kind, size, dark)); err != nil {
		return nil
	}
	return buf.Bytes()
}

// drawMenuIcon 繪製邊長為 size 像素的 kind 圖示, 反鋸齒, 背景透明, 顏色依 dark 選擇.
func drawMenuIcon(kind menuIconKind, size int, dark bool) *image.RGBA {
	img := image.NewRGBA(image.Rect(0, 0, size, size))
	if size <= 0 {
		return img
	}
	p := &pen{z: vector.NewRasterizer(size, size), w: strokeWidth(size), small: size < smallIconLimit, even: size%2 == 0}
	n := float32(size)
	switch kind {
	case menuIconSettings:
		p.gear(n)
	case menuIconExit:
		p.exit(n)
	case menuIconLicenses:
		p.document(n)
	case menuIconAbout:
		p.about(n)
	}
	p.z.DrawOp = draw.Over
	p.z.Draw(img, img.Bounds(), image.NewUniform(menuIconColorFor(dark)), image.Point{})
	return img
}

// pen 把線條轉為填色的多邊形加入光柵化器. 所有多邊形皆正向繞行, 重疊處以非零繞數
// 規則合併為一整塊.
type pen struct {
	z *vector.Rasterizer
	w float32
	// small 為小尺寸造型, even 表示邊長為偶數 (圖示中線落在像素格的交界).
	small, even bool
}

// snap 於小尺寸造型把座標移至像素中心 (x.5), 使 1 像素寬的線恰好占滿一排像素; 一般
// 造型不調整.
func (p *pen) snap(v float32) float32 {
	if !p.small {
		return v
	}
	return float32(math.Floor(float64(v))) + 0.5
}

type pt struct{ x, y float32 }

// poly 加入一個多邊形, ccw 為 false 時反向繞行, 用於挖空環的內圈.
func (p *pen) poly(pts []pt, ccw bool) {
	var area float32
	for i, a := range pts {
		b := pts[(i+1)%len(pts)]
		area += a.x*b.y - b.x*a.y
	}
	if (area > 0) != ccw {
		for i, j := 0, len(pts)-1; i < j; i, j = i+1, j-1 {
			pts[i], pts[j] = pts[j], pts[i]
		}
	}
	p.z.MoveTo(pts[0].x, pts[0].y)
	for _, q := range pts[1:] {
		p.z.LineTo(q.x, q.y)
	}
	p.z.ClosePath()
}

// arc 回傳以 (cx, cy) 為圓心, r 為半徑, 自 a0 至 a1 (弧度) 的折線取樣點.
func arc(cx, cy, r, a0, a1 float32) []pt {
	steps := int(math.Ceil(float64(r)*math.Abs(float64(a1-a0)))) + 6
	pts := make([]pt, 0, steps+1)
	for i := 0; i <= steps; i++ {
		a := float64(a0) + float64(a1-a0)*float64(i)/float64(steps)
		pts = append(pts, pt{cx + r*float32(math.Cos(a)), cy + r*float32(math.Sin(a))})
	}
	return pts
}

// disc 加入圓心 (cx, cy), 半徑 r 的實心圓.
func (p *pen) disc(cx, cy, r float32) {
	pts := arc(cx, cy, r, 0, 2*math.Pi)
	p.poly(pts[:len(pts)-1], true)
}

// ring 加入圓心 (cx, cy), 中心線半徑 r 的圓環, 線寬為 p.w.
func (p *pen) ring(cx, cy, r float32) {
	o := arc(cx, cy, r+p.w/2, 0, 2*math.Pi)
	i := arc(cx, cy, r-p.w/2, 0, 2*math.Pi)
	p.poly(o[:len(o)-1], true)
	p.poly(i[:len(i)-1], false)
}

// line 加入自 a 至 b 的線段, 兩端為圓頭.
func (p *pen) line(a, b pt) {
	dx, dy := float64(b.x-a.x), float64(b.y-a.y)
	l := math.Hypot(dx, dy)
	if l > 0 {
		nx, ny := float32(-dy/l)*p.w/2, float32(dx/l)*p.w/2
		p.poly([]pt{{a.x + nx, a.y + ny}, {b.x + nx, b.y + ny}, {b.x - nx, b.y - ny}, {a.x - nx, a.y - ny}}, true)
	}
	p.disc(a.x, a.y, p.w/2)
	p.disc(b.x, b.y, p.w/2)
}

// path 加入依序連接 pts 的折線, closed 為 true 時首尾相連.
func (p *pen) path(pts []pt, closed bool) {
	for i := 0; i+1 < len(pts); i++ {
		p.line(pts[i], pts[i+1])
	}
	if closed {
		p.line(pts[len(pts)-1], pts[0])
	}
}

// roundRect 加入以中心線為準的圓角方框. 外緣與內緣各為一個圓角方形, 內緣反向繞行而挖
// 空, 圓角處的線寬因此處處一致, 不會因逐段描線而在弧線與直邊接合處出現缺口.
func (p *pen) roundRect(x0, y0, x1, y1, r float32) {
	h := p.w / 2
	p.poly(roundRectPoints(x0-h, y0-h, x1+h, y1+h, r+h), true)
	p.poly(roundRectPoints(x0+h, y0+h, x1-h, y1-h, r-h), false)
}

// roundRectPoints 回傳圓角方形的輪廓取樣點.
func roundRectPoints(x0, y0, x1, y1, r float32) []pt {
	q := float32(math.Pi / 2)
	var pts []pt
	pts = append(pts, arc(x1-r, y0+r, r, -q, 0)...)
	pts = append(pts, arc(x1-r, y1-r, r, 0, q)...)
	pts = append(pts, arc(x0+r, y1-r, r, q, 2*q)...)
	pts = append(pts, arc(x0+r, y0+r, r, 2*q, 3*q)...)
	return pts
}

// lineW 以線寬 w 加入線段, 之後恢復原線寬.
func (p *pen) lineW(a, b pt, w float32) {
	old := p.w
	p.w = w
	p.line(a, b)
	p.w = old
}

// gear 為 Settings: 八齒齒輪. 邊長小於 20 像素為實心齒輪, 中心挖一個圓孔; 20 像素以上
// 沿同一輪廓描線, 中心另畫一個圓圈. 幾何以 16 像素為準, 其他邊長等比.
func (p *pen) gear(n float32) {
	c := n / 2
	k := float64(n) / 16
	pts := gearOutline(c, k)
	if p.small {
		p.poly(pts, true)
		hole := arc(c, c, float32(2.3*k), 0, 2*math.Pi)
		p.poly(hole[:len(hole)-1], false)
		return
	}
	p.path(pts, true)
	p.ring(c, c, float32(2.2*k))
}

// gearOutline 回傳齒輪輪廓的取樣點: 8 齒, 齒頂半徑 7.5, 齒根半徑 5.6, 齒寬 22 度, 齒側
// 向齒根各外擴 6 度, 半徑皆乘以 k.
func gearOutline(c float32, k float64) []pt {
	const teeth, tip, root, width, flank = 8, 7.5, 5.6, 22.0, 6.0
	rad := func(d float64) float32 { return float32(d * math.Pi / 180) }
	at := func(r float64, deg float64) pt {
		a := float64(rad(deg))
		return pt{c + float32(r*k*math.Cos(a)), c + float32(r*k*math.Sin(a))}
	}
	var pts []pt
	for i := 0; i < teeth; i++ {
		mid := -90 + float64(i)*360/teeth
		lo, hi := mid-width/2, mid+width/2
		pts = append(pts, at(root, lo-flank), at(tip, lo))
		pts = append(pts, arc(c, c, float32(tip*k), rad(lo), rad(hi))...)
		pts = append(pts, at(root, hi+flank))
		next := mid + 360/teeth - width/2 - flank
		pts = append(pts, arc(c, c, float32(root*k), rad(hi+flank), rad(next))...)
	}
	return pts
}

// exit 為 Exit: 圓角方框內一個 x. 小尺寸的方框邊緣落在像素格上, x 縮小至與方框之間
// 留有空隙.
func (p *pen) exit(n float32) {
	if p.small {
		m := float32(1.5)
		p.roundRect(m, m, n-m, n-m, 0.17*n)
		a := p.snap(0.26 * n)
		b := n - a
		p.line(pt{a, a}, pt{b, b})
		p.line(pt{b, a}, pt{a, b})
		return
	}
	m := 0.14*n + p.w/2
	p.roundRect(m, m, n-m, n-m, 0.2*n)
	a, b := 0.37*n, 0.63*n
	p.line(pt{a, a}, pt{b, b})
	p.line(pt{b, a}, pt{a, b})
}

// document 為 Third-Party Licenses: 右上角折角的文件, 內有兩條橫線. 最下一條橫線與文件
// 下緣之間留有空隙, 否則兩者連成一塊粗線, 看起來像磁碟片; 邊長小於 20 像素另使邊與
// 橫線落在像素格上.
func (p *pen) document(n float32) {
	if p.small {
		x0 := p.snap(0.22 * n)
		x1 := n - x0
		y0, y1 := float32(1.5), n-1.5
		f := float32(math.Round(float64(0.25 * n)))
		p.path([]pt{{x0, y0}, {x1 - f, y0}, {x1, y0 + f}, {x1, y1}, {x0, y1}}, true)
		p.path([]pt{{x1 - f, y0}, {x1 - f, y0 + f}, {x1, y0 + f}}, false)
		for _, y := range []float32{0.55, 0.74} {
			p.line(pt{x0 + 2, p.snap(y * n)}, pt{x1 - 2, p.snap(y * n)})
		}
		return
	}
	x0, x1 := 0.18*n+p.w/2, 0.82*n-p.w/2
	y0, y1 := 0.1*n+p.w/2, 0.9*n-p.w/2
	f := 0.24 * n
	p.path([]pt{{x0, y0}, {x1 - f, y0}, {x1, y0 + f}, {x1, y1}, {x0, y1}}, true)
	p.path([]pt{{x1 - f, y0}, {x1 - f, y0 + f}, {x1, y0 + f}}, false)
	// 橫線的圓頭與文件左右兩側之間各留一個線寬的空隙.
	lx0, lx1 := x0+2*p.w, x1-2*p.w
	for _, y := range documentRows {
		p.line(pt{lx0, y * n}, pt{lx1, y * n})
	}
}

// documentRows 為一般造型文件圖示內橫線的垂直位置, 以占邊長的比例表示.
var documentRows = []float32{0.52, 0.68}

// about 為 About: 圓圈內一個 i. 小尺寸時 i 的線寬於偶數邊長為 2 像素, 使其中線落在像素
// 格的交界上而仍然銳利.
func (p *pen) about(n float32) {
	c := n / 2
	if p.small {
		w, r := float32(1), float32(0.65)
		if p.even {
			w, r = 2, 1.1
		}
		var rr float64
		if p.even {
			rr = math.Ceil(float64(0.4*n)-1) + 0.5
		} else {
			rr = math.Round(float64(0.4*n) - 0.5)
		}
		p.ring(c, c, float32(rr))
		p.disc(c, p.snap(0.3*n), r)
		p.lineW(pt{c, p.snap(0.45 * n)}, pt{c, p.snap(0.69 * n)}, w)
		return
	}
	p.ring(c, c, 0.4*n-p.w/2)
	p.disc(c, 0.31*n, p.w*0.62)
	p.line(pt{c, 0.45 * n}, pt{c, 0.69 * n})
}
