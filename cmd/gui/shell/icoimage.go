package shell

import "encoding/binary"

// icoImage 自 .ico 檔挑出最適合以 size x size 顯示的影像, 回傳該影像的資料 (BMP 或 PNG,
// 不含 .ico 的目錄), 可直接交給 Windows 的 CreateIconFromResourceEx. 優先取寬度等於 size
// 者, 其次取比 size 大的最小者, 都沒有時取最大者. 檔案格式不符時回傳 nil.
func icoImage(ico []byte, size int) []byte {
	const dirSize, entrySize = 6, 16
	if len(ico) < dirSize || binary.LittleEndian.Uint16(ico[2:]) != 1 {
		return nil
	}
	count := int(binary.LittleEndian.Uint16(ico[4:]))
	var best []byte
	bestWidth := 0
	for i := 0; i < count; i++ {
		e := ico[min(len(ico), dirSize+i*entrySize):]
		if len(e) < entrySize {
			return nil
		}
		width := int(e[0])
		if width == 0 {
			width = 256
		}
		n := int(binary.LittleEndian.Uint32(e[8:]))
		off := int(binary.LittleEndian.Uint32(e[12:]))
		if n <= 0 || off < 0 || off > len(ico) || n > len(ico)-off {
			return nil
		}
		if best == nil || better(width, bestWidth, size) {
			best, bestWidth = ico[off:off+n], width
		}
	}
	return best
}

// better 回報以 size 顯示時, 寬度 w 的影像是否比寬度 cur 的影像合適.
func better(w, cur, size int) bool {
	switch {
	case cur == size:
		return false
	case w == size:
		return true
	case w > size && cur > size:
		return w < cur
	case w > size || cur > size:
		return w > size
	default:
		return w > cur
	}
}
