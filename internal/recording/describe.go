package recording

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
)

// descriptionMember 為說明區中描述的成員名稱.
const descriptionMember = "description"

// NormalizeDescription 回傳儲存用的描述, 換行 (CR LF, CR 或 LF) 與 tab 各換成一個空白, 再去除
// 前後空白.
func NormalizeDescription(s string) string {
	s = strings.NewReplacer("\r\n", " ", "\r", " ", "\n", " ", "\t", " ").Replace(s)
	return strings.TrimSpace(s)
}

// encodeJSONString 以 JSON 編碼字串, 不跳脫 HTML 字元.
func encodeJSONString(s string) json.RawMessage {
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	// 字串的編碼不會失敗.
	_ = enc.Encode(s)
	return json.RawMessage(bytes.TrimRight(b.Bytes(), "\n"))
}

// replaceDescriptionMember 回傳把說明區的 description 成員設為 desc 之後的內容, 其他成員原樣保留;
// desc 為空字串時移除該成員.
func replaceDescriptionMember(meta []byte, desc string) ([]byte, error) {
	var members map[string]json.RawMessage
	if err := json.Unmarshal(meta, &members); err != nil {
		return nil, err
	}
	if desc == "" {
		delete(members, descriptionMember)
	} else {
		members[descriptionMember] = encodeJSONString(desc)
	}
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(members); err != nil {
		return nil, err
	}
	return bytes.TrimRight(b.Bytes(), "\n"), nil
}

// SetDescription 把記錄檔的描述改為 desc (先依 NormalizeDescription 正規化), 做法為以新的說明區另寫一份
// 暫存檔, 記錄區原樣複製, 再更名取代原檔. 說明區的其他成員原樣保留. 失敗時原檔不變, 暫存檔刪除.
// 呼叫端須確保該檔案不在寫入中; 寫入中的檔案改用 Writer.SetDescription.
func SetDescription(path, desc string) error {
	_, err := rewriteDescription(path, -1, NormalizeDescription(desc))
	return err
}

// rewriteDescription 以描述為 desc 的說明區改寫 path, 回傳新的記錄區起點. area 為要複製的記錄區
// 長度, 為負數時複製至檔尾. 暫存檔寫於同一目錄, 完成後更名取代原檔; 更名前已關閉原檔, 使
// Windows 亦可取代.
func rewriteDescription(path string, area int64, desc string) (int64, error) {
	f, err := os.Open(path)
	if err != nil {
		return 0, err
	}
	defer f.Close()
	rf, err := openFile(f)
	if err != nil {
		return 0, fmt.Errorf("%s: %w", path, err)
	}
	meta := make([]byte, rf.base-fixedSize)
	if _, err := f.ReadAt(meta, fixedSize); err != nil {
		return 0, fmt.Errorf("%s: %w", path, err)
	}
	newMeta, err := replaceDescriptionMember(meta, desc)
	if err != nil {
		return 0, fmt.Errorf("%s: %w", path, err)
	}
	fixed := make([]byte, fixedSize)
	if _, err := f.ReadAt(fixed, 0); err != nil {
		return 0, fmt.Errorf("%s: %w", path, err)
	}
	le.PutUint32(fixed[12:], uint32(len(newMeta)))
	if area < 0 {
		area = 1 << 62
	}

	tmp, err := os.CreateTemp(filepath.Dir(path), ".describe-*.tmp")
	if err != nil {
		return 0, err
	}
	tmpName := tmp.Name()
	fail := func(err error) (int64, error) {
		tmp.Close()
		os.Remove(tmpName)
		return 0, fmt.Errorf("%s: %w", path, err)
	}
	if _, err := tmp.Write(fixed); err != nil {
		return fail(err)
	}
	if _, err := tmp.Write(newMeta); err != nil {
		return fail(err)
	}
	if _, err := io.Copy(tmp, io.NewSectionReader(f, rf.base, area)); err != nil {
		return fail(err)
	}
	if err := tmp.Sync(); err != nil {
		return fail(err)
	}
	if err := tmp.Close(); err != nil {
		os.Remove(tmpName)
		return 0, fmt.Errorf("%s: %w", path, err)
	}
	if err := os.Chmod(tmpName, 0o644); err != nil {
		os.Remove(tmpName)
		return 0, fmt.Errorf("%s: %w", path, err)
	}
	f.Close()
	if err := os.Rename(tmpName, path); err != nil {
		os.Remove(tmpName)
		return 0, fmt.Errorf("%s: %w", path, err)
	}
	return fixedSize + int64(len(newMeta)), nil
}

// Description 回傳寫入中記錄檔的描述.
func (w *Writer) Description() string {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.desc
}

// SetDescription 改寫寫入中記錄檔的描述 (先依 NormalizeDescription 正規化). 先把緩衝中的記錄存檔,
// 關閉檔案, 以新的說明區改寫 (見 SetDescription), 再以附加方式重新開啟並更新記錄區起點與檔案長度;
// 記錄區內的位移以記錄區起點起算, 不受說明區長度影響. 存檔失敗時不改寫, 緩衝保留. 改寫失敗時
// 重新開啟原檔繼續附加, 並回傳錯誤. 期間其他 goroutine 加入的記錄等待鎖釋放後加入緩衝, 不會遺失.
func (w *Writer) SetDescription(desc string) error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if err := w.flushLocked(); err != nil {
		return err
	}
	desc = NormalizeDescription(desc)
	area := w.size - w.base
	if err := w.f.Close(); err != nil {
		w.f = nil
		return errors.Join(err, w.reopenLocked())
	}
	w.f = nil
	base, err := rewriteDescription(w.path, area, desc)
	if err == nil {
		w.base, w.size = base, base+area
		w.desc = desc
	}
	return errors.Join(err, w.reopenLocked())
}

// reopenLocked 以附加方式重新開啟記錄檔. 失敗時 w.f 維持 nil, 由下次存檔重試.
func (w *Writer) reopenLocked() error {
	f, err := os.OpenFile(w.path, os.O_WRONLY|os.O_APPEND, 0)
	if err != nil {
		return err
	}
	w.f = f
	return nil
}
