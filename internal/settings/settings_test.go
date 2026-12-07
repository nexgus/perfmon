package settings

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
)

func mustOpen(t *testing.T, dir string) *Store {
	t.Helper()
	s, err := Open(dir)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	return s
}

func TestDefaults(t *testing.T) {
	s := mustOpen(t, t.TempDir())
	d := s.Snapshot()
	if !reflect.DeepEqual(d, Default()) {
		t.Fatalf("snapshot differs from Default: %+v", d)
	}
	if d.Window.Width != 1280 || d.Window.Height != 800 || d.Window.HasPosition {
		t.Errorf("window = %+v", d.Window)
	}
	if d.Appearance != AppearanceSystem || d.Language != LanguageEnglish {
		t.Errorf("appearance/language = %v/%v", d.Appearance, d.Language)
	}
	if d.SizeUnits != SizeUnitsBinary {
		t.Errorf("size units = %v", d.SizeUnits)
	}
	if d.CardsPerRow != MaxCardsPerRow {
		t.Errorf("cards per row = %d", d.CardsPerRow)
	}
	if !reflect.DeepEqual(d.Curves, []Curve{CurveUtil, CurveTensorUtil, CurveMem}) {
		t.Errorf("curves = %v", d.Curves)
	}
	if len(AllCurves()) != 8 {
		t.Errorf("option counts wrong")
	}
	want := []Curve{"util", "sm_util", "sm_occupancy", "tensor_util", "mem", "temp", "fan", "power"}
	if !reflect.DeepEqual(AllCurves(), want) {
		t.Errorf("AllCurves = %v, want %v", AllCurves(), want)
	}
	if _, err := os.Stat(s.Path()); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("Open must not create the file: %v", err)
	}
}

func TestRoundTrip(t *testing.T) {
	dir := t.TempDir()
	s := mustOpen(t, dir)
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(s.AddHost(HostConn{Addr: "10.0.0.5", Port: 2222, User: "alice", KeyFile: "~/.ssh/k"}))
	must(s.AddHost(HostConn{Addr: "gpu02"}))
	must(s.SetWindow(Window{Width: 1000, Height: 700, HasPosition: true, X: -50, Y: 20}))
	must(s.SetAppearance(AppearanceDark))
	must(s.SetLanguage(LanguageTraditionalChinese))
	must(s.SetSizeUnits(SizeUnitsDecimal))
	must(s.SetCardsPerRow(MaxCardsPerRow))
	must(s.SetCurves([]Curve{CurveTemp, CurveUtil, CurvePower}))
	must(s.SetHiddenDevices("alice@10.0.0.5:2222", HiddenDevices{CPUs: []int{1, 0, 1}, Memory: true, GPUs: []int{1, 0}}))
	must(s.SetHiddenDevices("gpu02", HiddenDevices{GPUs: []int{0}}))
	must(s.SetHiddenDevices("gpu02", HiddenDevices{}))
	must(s.SetHiddenDevices("sys01", HiddenDevices{System: true}))
	must(s.SetLogicalCPUCurves("alice@10.0.0.5:2222", []int{17, 3, 17, 40}))
	must(s.SetLogicalCPUCurves("gpu02", []int{1}))
	must(s.SetLogicalCPUCurves("gpu02", nil))
	must(s.SetChartsHidden(true))
	must(s.SetSidebarCollapsed(true))
	must(s.SetProcsCollapsed("alice@10.0.0.5:2222", true))
	must(s.SetProcsCollapsed("gpu02", true))
	must(s.SetProcsCollapsed("gpu02", false))
	must(s.SetMaximaCollapsed("gpu02", true))
	must(s.SetMaximaCollapsed("alice@10.0.0.5:2222", true))
	must(s.SetMaximaCollapsed("alice@10.0.0.5:2222", false))

	s2 := mustOpen(t, dir)
	if !reflect.DeepEqual(s.Snapshot(), s2.Snapshot()) {
		t.Fatalf("mismatch:\n%+v\n%+v", s.Snapshot(), s2.Snapshot())
	}
	if got := s2.HiddenDevices("alice@10.0.0.5:2222"); !reflect.DeepEqual(got, HiddenDevices{CPUs: []int{0, 1}, Memory: true, GPUs: []int{0, 1}}) {
		t.Errorf("hidden devices = %+v", got)
	}
	if _, ok := s2.Snapshot().HiddenDevices["gpu02"]; ok {
		t.Errorf("empty hidden entry should be removed")
	}
	if got := s2.HiddenDevices("sys01"); !reflect.DeepEqual(got, HiddenDevices{System: true, CPUs: []int{}, GPUs: []int{}}) {
		t.Errorf("hidden system = %+v", got)
	}
	if got := s2.LogicalCPUCurves("alice@10.0.0.5:2222"); !reflect.DeepEqual(got, []int{17, 3, 40}) {
		t.Errorf("logical CPU curves = %v", got)
	}
	if _, ok := s2.Snapshot().LogicalCPUCurves["gpu02"]; ok || !s2.Snapshot().ChartsHidden {
		t.Errorf("logical CPU curves %v, charts hidden %v", s2.Snapshot().LogicalCPUCurves, s2.Snapshot().ChartsHidden)
	}
	if !s2.Snapshot().SidebarCollapsed {
		t.Errorf("sidebar collapsed = false")
	}
	if s2.Snapshot().SizeUnits != SizeUnitsDecimal {
		t.Errorf("size units = %v", s2.Snapshot().SizeUnits)
	}
	if s2.Snapshot().CardsPerRow != MaxCardsPerRow {
		t.Errorf("cards per row = %d", s2.Snapshot().CardsPerRow)
	}
	h, _ := s2.Host("alice@10.0.0.5:2222")
	if !s2.ProcsCollapsed("alice@10.0.0.5:2222") || s2.ProcsCollapsed("gpu02") {
		t.Errorf("procs %v", s2.Snapshot().CollapsedProcs)
	}
	if !s2.MaximaCollapsed("gpu02") || s2.MaximaCollapsed("alice@10.0.0.5:2222") {
		t.Errorf("maxima %v", s2.Snapshot().CollapsedMaxima)
	}
	if h.Port != 2222 || h.KeyFile != "~/.ssh/k" {
		t.Errorf("host = %+v", h)
	}
	entries, _ := os.ReadDir(dir)
	if len(entries) != 1 {
		t.Errorf("expected only the settings file, got %v", entries)
	}
}

func TestHostLifecycleAndOrder(t *testing.T) {
	s := mustOpen(t, t.TempDir())
	for _, a := range []string{"a", "b", "c", "d"} {
		if err := s.AddHost(HostConn{Addr: a, User: "u"}); err != nil {
			t.Fatal(err)
		}
	}
	ids := func() string {
		var out []string
		for _, h := range s.Hosts() {
			out = append(out, h.ID())
		}
		return strings.Join(out, ",")
	}
	if got := ids(); got != "u@a,u@b,u@c,u@d" {
		t.Fatalf("order = %s", got)
	}
	s.SetHiddenDevices("u@b", HiddenDevices{GPUs: []int{3}})
	s.SetLogicalCPUCurves("u@b", []int{5})
	s.SetProcsCollapsed("u@b", true)
	s.SetProcsCollapsed("u@c", true)
	s.SetMaximaCollapsed("u@b", true)
	s.SetMaximaCollapsed("u@c", true)
	s.SetNoKeySetupPrompt("u@b")
	s.SetNoKeySetupPrompt("u@c")
	s.SetNoKeySetupPrompt("u@d")
	if err := s.UpdateHost("u@b", HostConn{Addr: "bb", User: "v", Port: 22}); err != nil {
		t.Fatal(err)
	}
	if got := ids(); got != "u@a,v@bb,u@c,u@d" {
		t.Fatalf("order after edit = %s", got)
	}
	h, ok := s.Host("v@bb")
	if !ok || h.Port != 22 {
		t.Errorf("host not updated: %+v", h)
	}
	if !s.ProcsCollapsed("v@bb") || s.ProcsCollapsed("u@b") || !s.ProcsCollapsed("u@c") {
		t.Errorf("procs collapse state not migrated on rename: %v", s.Snapshot().CollapsedProcs)
	}
	if !s.MaximaCollapsed("v@bb") || s.MaximaCollapsed("u@b") || !s.MaximaCollapsed("u@c") {
		t.Errorf("maxima collapse state not migrated on rename: %v", s.Snapshot().CollapsedMaxima)
	}
	if d := s.Snapshot(); !reflect.DeepEqual(d.HiddenDevices, map[string]HiddenDevices{"v@bb": {CPUs: []int{}, GPUs: []int{3}}}) ||
		!reflect.DeepEqual(d.LogicalCPUCurves, map[string][]int{"v@bb": {5}}) {
		t.Errorf("hidden devices and logical CPU curves not migrated on rename: %+v %v", d.HiddenDevices, d.LogicalCPUCurves)
	}
	// 免密碼登入的不再詢問不轉移而清除; 識別不變的編輯保留.
	if s.NoKeySetupPrompt("v@bb") || s.NoKeySetupPrompt("u@b") || !s.NoKeySetupPrompt("u@c") {
		t.Errorf("no key setup prompt on rename: %v", s.Snapshot().NoKeySetupPrompt)
	}
	if err := s.UpdateHost("u@d", HostConn{Addr: "d", User: "u", Port: 22, KeyFile: "/k"}); err != nil {
		t.Fatal(err)
	}
	if !s.NoKeySetupPrompt("u@d") {
		t.Errorf("no key setup prompt dropped by an edit keeping the identity")
	}
	if err := s.UpdateHost("v@bb", HostConn{Addr: "c", User: "u"}); !errors.Is(err, ErrDuplicateHost) {
		t.Errorf("edit to duplicate: %v", err)
	}
	if err := s.UpdateHost("nope", HostConn{Addr: "x"}); !errors.Is(err, ErrHostNotFound) {
		t.Errorf("edit missing: %v", err)
	}
	if err := s.RemoveHost("u@a"); err != nil {
		t.Fatal(err)
	}
	if got := ids(); got != "v@bb,u@c,u@d" {
		t.Fatalf("order after remove = %s", got)
	}
	if err := s.RemoveHost("u@a"); !errors.Is(err, ErrHostNotFound) {
		t.Errorf("remove missing: %v", err)
	}
	s.SetNoKeySetupPrompt("v@bb")
	s.RemoveHost("v@bb")
	if s.NoKeySetupPrompt("v@bb") || !s.NoKeySetupPrompt("u@c") {
		t.Errorf("no key setup prompt not removed with host: %v", s.Snapshot().NoKeySetupPrompt)
	}
	if len(s.Snapshot().HiddenDevices) != 0 || len(s.Snapshot().LogicalCPUCurves) != 0 || s.ProcsCollapsed("v@bb") || !s.ProcsCollapsed("u@c") ||
		s.MaximaCollapsed("v@bb") || !s.MaximaCollapsed("u@c") {
		t.Errorf("collapse state not removed with host")
	}
	if err := s.AddHost(HostConn{Addr: "a", User: "u"}); err != nil {
		t.Fatal(err)
	}
	if got := ids(); got != "u@c,u@d,u@a" {
		t.Fatalf("re-added host should go last: %s", got)
	}
}

func TestDuplicateHosts(t *testing.T) {
	s := mustOpen(t, t.TempDir())
	if err := s.AddHost(HostConn{Addr: "Host1", User: "alice"}); err != nil {
		t.Fatal(err)
	}
	if err := s.AddHost(HostConn{Addr: "host1", User: "alice", Port: 22}); !errors.Is(err, ErrDuplicateHost) {
		t.Errorf("same user/addr, port 0 and 22: %v", err)
	}
	if err := s.AddHost(HostConn{Addr: "host1", User: "alice", Port: 99}); err != nil {
		t.Errorf("different port must be a different host: %v", err)
	}
	if err := s.AddHost(HostConn{Addr: "HOST1", User: "alice", Port: 99}); !errors.Is(err, ErrDuplicateHost) {
		t.Errorf("same user/addr/port: %v", err)
	}
	if err := s.AddHost(HostConn{Addr: "Host1", User: "bob"}); err != nil {
		t.Errorf("different user must be a different host: %v", err)
	}
	if err := s.AddHost(HostConn{Addr: "Host1", User: "Alice"}); err != nil {
		t.Errorf("user names are case sensitive: %v", err)
	}
	if err := s.AddHost(HostConn{Addr: "host1"}); err != nil {
		t.Fatal(err)
	}
	if err := s.AddHost(HostConn{Addr: "HOST1"}); !errors.Is(err, ErrDuplicateHost) {
		t.Errorf("empty user duplicate: %v", err)
	}
	if n := len(s.Hosts()); n != 5 {
		t.Errorf("hosts = %d", n)
	}
}

func TestHostValidation(t *testing.T) {
	s := mustOpen(t, t.TempDir())
	bad := []HostConn{
		{},
		{Addr: "  "},
		{Addr: "a b"},
		{Addr: "a@b"},
		{Addr: "a", User: "x@y"},
		{Addr: "a", Port: 70000},
		{Addr: "a", Port: -1},
	}
	for _, c := range bad {
		if err := s.AddHost(c); !errors.Is(err, ErrInvalidValue) {
			t.Errorf("AddHost(%+v) = %v", c, err)
		}
	}
	if err := s.AddHost(HostConn{Addr: " a ", User: " u "}); err != nil {
		t.Fatal(err)
	}
	if _, ok := s.Host("u@a"); !ok {
		t.Errorf("fields should be trimmed")
	}
}

func TestSetterRanges(t *testing.T) {
	s := mustOpen(t, t.TempDir())
	s.AddHost(HostConn{Addr: "a", User: "u"})
	if err := s.SetAppearance("blue"); err == nil {
		t.Error("bad appearance accepted")
	}
	if err := s.SetLanguage("fr"); err == nil {
		t.Error("bad language accepted")
	}
	if err := s.SetSizeUnits("si"); err == nil {
		t.Error("bad size units accepted")
	}
	for _, n := range []int{-1, 0, MaxCardsPerRow + 1} {
		if err := s.SetCardsPerRow(n); err == nil {
			t.Errorf("bad cards per row %d accepted", n)
		}
	}
	if err := s.SetCardsPerRow(1); err != nil {
		t.Errorf("cards per row 1 rejected: %v", err)
	}
	if err := s.SetCurves([]Curve{CurveUtil, CurveUtil}); err == nil {
		t.Error("duplicate curve accepted")
	}
	if err := s.SetCurves([]Curve{"bogus"}); err == nil {
		t.Error("unknown curve accepted")
	}
	if err := s.SetCurves([]Curve{CurveSMOcc}); err != nil {
		t.Errorf("sm_occupancy rejected: %v", err)
	}
	if err := s.SetCurves([]Curve{"clock_mem"}); err == nil {
		t.Error("clock_mem accepted")
	}
	if err := s.SetCurves([]Curve{"clock_gpu"}); err == nil {
		t.Error("clock_gpu accepted")
	}
	if err := s.SetCurves(AllCurves()); err != nil {
		t.Errorf("all curves rejected: %v", err)
	}
	if err := s.SetCurves([]Curve{CurveTemp, CurveUtil, CurveFan, CurveMem}); err != nil ||
		!reflect.DeepEqual(s.Snapshot().Curves, []Curve{CurveTemp, CurveUtil, CurveFan, CurveMem}) {
		t.Errorf("insertion order not kept: %v, %v", err, s.Snapshot().Curves)
	}
	if err := s.SetCurves([]Curve{CurveTensorUtil, CurveSMUtil, CurvePower}); err != nil ||
		!reflect.DeepEqual(s.Snapshot().Curves, []Curve{CurveTensorUtil, CurveSMUtil, CurvePower}) {
		t.Errorf("GPM curves: %v, %v", err, s.Snapshot().Curves)
	}
	if err := s.SetCurves(nil); err != nil || len(s.Snapshot().Curves) != 0 {
		t.Errorf("empty curves: %v", err)
	}
	if err := s.SetWindow(Window{Width: 10, Height: 800}); err == nil {
		t.Error("tiny window accepted")
	}
	if err := s.SetHiddenDevices("u@a", HiddenDevices{GPUs: []int{-1}}); !errors.Is(err, ErrInvalidValue) {
		t.Error("negative gpu id accepted")
	}
	if err := s.SetHiddenDevices("u@a", HiddenDevices{CPUs: []int{-1}}); !errors.Is(err, ErrInvalidValue) {
		t.Error("negative cpu id accepted")
	}
	if err := s.SetLogicalCPUCurves("u@a", []int{-1}); !errors.Is(err, ErrInvalidValue) {
		t.Error("negative logical CPU accepted")
	}
	if err := s.SetHiddenDevices("", HiddenDevices{Memory: true}); err == nil {
		t.Error("empty host id accepted for hidden devices")
	}
	if err := s.SetProcsCollapsed("", true); err == nil {
		t.Error("empty host id accepted")
	}
	if err := s.SetMaximaCollapsed("", true); err == nil {
		t.Error("empty host id accepted for maxima")
	}
	if d := s.Snapshot(); len(d.Curves) != 0 {
		t.Errorf("failed setters must not change state: %+v", d)
	}
}

func writeFile(t *testing.T, dir, content string) string {
	t.Helper()
	p := filepath.Join(dir, FileName)
	if err := os.WriteFile(p, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestLoadOutOfRangeAndInvalid(t *testing.T) {
	dir := t.TempDir()
	writeFile(t, dir, `{
	  "version": 1,
	  "window": {"width": -3, "height": 99999999, "has_position": true, "x": 5000000, "y": 1},
	  "appearance": "neon", "language": "xx", "size_units": "si", "cards_per_row": 13,
	  "monitor_range": "all", "history_range": "7m",
	  "curves": ["util", "bogus", "util", "power"],
	  "hosts": [
	    {"addr": "a", "user": "u", "port": 99999, "interval_ms": 50},
	    {"addr": "b", "user": "u", "interval_ms": 99999},
	    {"addr": "A", "user": "u"},
	    {"addr": "", "user": "u"},
	    {"addr": "c d"},
	    {"addr": "e"}
	  ],
	  "collapsed_gpus": {"u@a": [2, 1, 2, -4], "u@b": [], "x": [-1], "u@c": [5]},
	  "hidden_devices": {"u@c": {"cpus": [3, -1, 0, 3], "memory": false, "gpus": [1]}, "u@d": {"cpus": [], "gpus": [-2]}, "": {"memory": true}, "u@e": {"system": true}, "u@f": {"system": false}},
	  "logical_cpu_curves": {"u@a": [9, -1, 2, 9], "u@b": [-3], "": [1]},
	  "collapsed_procs": ["u@a", "", "u@b", "u@a"],
	  "collapsed_maxima": ["u@b", "", "u@b", "u@a"],
	  "no_key_setup_prompt": ["u@a", "", "u@a", "u@b"]
	}`)
	s := mustOpen(t, dir)
	d := s.Snapshot()
	if d.Window.Width != DefaultWindowWidth || d.Window.Height != DefaultWindowHeight {
		t.Errorf("window = %+v", d.Window)
	}
	if d.Window.HasPosition {
		t.Errorf("out-of-range position should be dropped: %+v", d.Window)
	}
	if d.Appearance != AppearanceSystem || d.Language != LanguageEnglish || d.SizeUnits != SizeUnitsBinary {
		t.Errorf("enums not defaulted: %v %v %v", d.Appearance, d.Language, d.SizeUnits)
	}
	if d.CardsPerRow != MaxCardsPerRow {
		t.Errorf("out-of-range cards per row not defaulted: %d", d.CardsPerRow)
	}
	if !reflect.DeepEqual(d.Curves, []Curve{CurveUtil, CurvePower}) {
		t.Errorf("curves = %v", d.Curves)
	}
	if len(d.Hosts) != 3 {
		t.Fatalf("hosts = %+v", d.Hosts)
	}
	a, e := d.Hosts[0], d.Hosts[2]
	if a.Port != 0 {
		t.Errorf("a = %+v", a)
	}
	if e.ID() != "e" {
		t.Errorf("e = %+v", e)
	}
	if !reflect.DeepEqual(d.CollapsedProcs, []string{"u@a", "u@b"}) {
		t.Errorf("collapsed procs = %v", d.CollapsedProcs)
	}
	if !reflect.DeepEqual(d.NoKeySetupPrompt, []string{"u@a", "u@b"}) {
		t.Errorf("no key setup prompt = %v", d.NoKeySetupPrompt)
	}
	if !reflect.DeepEqual(d.CollapsedMaxima, []string{"u@b", "u@a"}) {
		t.Errorf("collapsed maxima = %v", d.CollapsedMaxima)
	}
	// 舊版的 collapsed_gpus 併入隱藏的 GPU. 只隱藏系統的主機照常存放, 全部為預設值的主機不存放.
	if !reflect.DeepEqual(d.HiddenDevices, map[string]HiddenDevices{
		"u@a": {CPUs: []int{}, GPUs: []int{1, 2}}, "u@c": {CPUs: []int{0, 3}, GPUs: []int{1, 5}},
		"u@e": {System: true, CPUs: []int{}, GPUs: []int{}}}) {
		t.Errorf("hidden devices = %+v", d.HiddenDevices)
	}
	if !reflect.DeepEqual(d.LogicalCPUCurves, map[string][]int{"u@a": {9, 2}}) {
		t.Errorf("logical CPU curves = %v", d.LogicalCPUCurves)
	}

	writeFile(t, dir, `{"window":{"width":1,"height":50}}`)
	d = mustOpen(t, dir).Snapshot()
	if d.Window.Width != 200 || d.Window.Height != 200 {
		t.Errorf("small window should clamp: %+v", d.Window)
	}
}

// 顯示範圍不存於設定檔, 舊版的相關成員讀取時略過, 寫入後不再出現.
func TestLoadIgnoresSpanMembers(t *testing.T) {
	dir := t.TempDir()
	writeFile(t, dir, `{
	  "version": 1,
	  "monitor_span_ms": 120000, "monitor_range": "15m", "shared_range": "3h",
	  "history_span_ms": 180000, "history_all": true, "history_range": "60m"
	}`)
	s := mustOpen(t, dir)
	if err := s.SetCardsPerRow(2); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(s.Path())
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"monitor_span_ms", "monitor_range", "shared_range", "history_span_ms", "history_all", "history_range"} {
		if strings.Contains(string(raw), key) {
			t.Errorf("rewritten file still has %s: %s", key, raw)
		}
	}
}

// 舊設定檔含顯示範圍與時脈曲線時, 主機與其他設定完整讀入, 時脈曲線與其刻度被捨棄.
func TestLoadLegacyClockCurvesAndSpan(t *testing.T) {
	dir := t.TempDir()
	writeFile(t, dir, `{
	  "version": 1,
	  "language": "zh-TW", "appearance": "dark", "cards_per_row": 3,
	  "monitor_span_ms": 900000,
	  "cpu_curves": ["util", "clock"],
	  "curves": ["util", "mem", "clock_gpu"],
	  "scale_curves": {"cpu": "clock", "gpu": "clock_gpu"},
	  "hosts": [{"addr": "10.0.0.5", "port": 2222, "user": "alice"}, {"addr": "gpu02", "user": "bob"}]
	}`)
	s := mustOpen(t, dir)
	d := s.Snapshot()
	if len(d.Hosts) != 2 || d.Hosts[0].ID() != "alice@10.0.0.5:2222" || d.Hosts[1].ID() != "bob@gpu02" {
		t.Errorf("hosts = %+v", d.Hosts)
	}
	if d.Language != LanguageTraditionalChinese || d.Appearance != AppearanceDark || d.CardsPerRow != 3 {
		t.Errorf("other settings lost: %+v", d)
	}
	if want := []CPUCurve{CPUCurveUtil}; !reflect.DeepEqual(d.CPUCurves, want) {
		t.Errorf("cpu curves = %v, want %v", d.CPUCurves, want)
	}
	if want := []Curve{CurveUtil, CurveMem}; !reflect.DeepEqual(d.Curves, want) {
		t.Errorf("curves = %v, want %v", d.Curves, want)
	}
	if d.ScaleCurves != (ScaleCurves{}) {
		t.Errorf("scale curves = %+v, want empty", d.ScaleCurves)
	}
}

func TestLoadDropsRemovedCurves(t *testing.T) {
	dir := t.TempDir()
	writeFile(t, dir, `{"curves":["temp","util","sm_occupancy","power","sm_util","mem","fan","clock_mem","tensor_util","clock_gpu","util"]}`)
	s := mustOpen(t, dir)
	want := []Curve{CurveTemp, CurveUtil, CurveSMOcc, CurvePower, CurveSMUtil, CurveMem, CurveFan, CurveTensorUtil}
	if got := s.Snapshot().Curves; !reflect.DeepEqual(got, want) {
		t.Errorf("curves = %v, want %v", got, want)
	}
}

func TestLoadPartialAndWrongTypes(t *testing.T) {
	dir := t.TempDir()
	writeFile(t, dir, `{"language":"zh-TW","appearance":5,"size_units":3,"cards_per_row":"4","hosts":"nope","curves":[]}`)
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	d := s.Snapshot()
	if d.Language != LanguageTraditionalChinese {
		t.Errorf("valid member lost: %v", d.Language)
	}
	if d.Appearance != AppearanceSystem || d.SizeUnits != SizeUnitsBinary || len(d.Hosts) != 0 || d.CardsPerRow != MaxCardsPerRow {
		t.Errorf("wrong-typed members should fall back: %+v", d)
	}
	if d.Curves == nil || len(d.Curves) != 0 {
		t.Errorf("explicit empty curves should be kept: %#v", d.Curves)
	}
	matches, _ := filepath.Glob(filepath.Join(dir, "*corrupt*"))
	if len(matches) != 0 {
		t.Errorf("wrong types must not quarantine the file")
	}
}

func TestUnknownMembersIgnored(t *testing.T) {
	dir := t.TempDir()
	writeFile(t, dir, `{"version":1,"future_thing":{"a":1},"language":"zh-TW",
	  "hosts":[{"addr":"a","user":"u","color":"red","interval_ms":400}]}`)
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	d := s.Snapshot()
	if d.Language != LanguageTraditionalChinese || len(d.Hosts) != 1 {
		t.Errorf("data = %+v", d)
	}
}

func TestCorruptFileIsPreserved(t *testing.T) {
	for name, content := range map[string]string{
		"garbage":   "\x00\x01 not json",
		"truncated": `{"version":1,"hosts":[{"addr":"a"`,
		"empty":     "",
		"array":     `[1,2,3]`,
	} {
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			p := writeFile(t, dir, content)
			s, err := Open(dir)
			if err == nil || !strings.Contains(err.Error(), "moved to") {
				t.Fatalf("expected a notice, got %v", err)
			}
			if !reflect.DeepEqual(s.Snapshot(), Default()) {
				t.Error("corrupt file should yield defaults")
			}
			matches, _ := filepath.Glob(p + ".corrupt-*")
			if len(matches) != 1 {
				t.Fatalf("backup files = %v", matches)
			}
			got, _ := os.ReadFile(matches[0])
			if string(got) != content {
				t.Error("backup content differs from the original")
			}
			if _, err := os.Stat(p); !errors.Is(err, os.ErrNotExist) {
				t.Error("corrupt original should be moved away")
			}
			if err := s.SetLanguage(LanguageTraditionalChinese); err != nil {
				t.Fatal(err)
			}
			if err := s.SetAppearance(AppearanceDark); err != nil {
				t.Fatal(err)
			}
			if _, err := Open(dir); err != nil {
				t.Errorf("reopen after recovery: %v", err)
			}
		})
	}
}

func TestNewerVersionIsPreserved(t *testing.T) {
	dir := t.TempDir()
	p := writeFile(t, dir, `{"version":99,"language":"zh-TW"}`)
	s, err := Open(dir)
	if err == nil {
		t.Fatal("expected a notice for newer version")
	}
	if s.Snapshot().Language != LanguageTraditionalChinese || s.Snapshot().Version != CurrentVersion {
		t.Errorf("data = %+v", s.Snapshot())
	}
	if m, _ := filepath.Glob(p + ".v99-*"); len(m) != 1 {
		t.Errorf("backup = %v", m)
	}
}

func TestVersionWritten(t *testing.T) {
	dir := t.TempDir()
	s := mustOpen(t, dir)
	s.SetLanguage(LanguageEnglish)
	raw, _ := os.ReadFile(s.Path())
	var m map[string]any
	if err := json.Unmarshal(raw, &m); err != nil {
		t.Fatal(err)
	}
	if m["version"] != float64(CurrentVersion) {
		t.Errorf("version = %v", m["version"])
	}
	t.Logf("%s", raw)
}

func TestSaveFailureKeepsMemory(t *testing.T) {
	dir := t.TempDir()
	blocker := filepath.Join(dir, "file")
	os.WriteFile(blocker, nil, 0o600)
	s, _ := Open(filepath.Join(blocker, "sub"))
	if err := s.SetLanguage(LanguageTraditionalChinese); err == nil {
		t.Fatal("expected save error")
	}
	if s.Snapshot().Language != LanguageEnglish {
		t.Error("memory changed despite failed save")
	}
}

func TestAtomicWriteLeavesNoTemp(t *testing.T) {
	dir := t.TempDir()
	s := mustOpen(t, dir)
	for i := 0; i < 20; i++ {
		if err := s.AddHost(HostConn{Addr: fmt.Sprintf("h%d", i)}); err != nil {
			t.Fatal(err)
		}
	}
	entries, _ := os.ReadDir(dir)
	if len(entries) != 1 || entries[0].Name() != FileName {
		t.Errorf("entries = %v", entries)
	}
	raw, _ := os.ReadFile(s.Path())
	if !json.Valid(raw) {
		t.Error("file is not valid JSON")
	}
}

func TestSnapshotIsACopy(t *testing.T) {
	s := mustOpen(t, t.TempDir())
	s.AddHost(HostConn{Addr: "a"})
	s.SetHiddenDevices("a", HiddenDevices{CPUs: []int{0}, GPUs: []int{0}})
	s.SetLogicalCPUCurves("a", []int{0})
	s.SetProcsCollapsed("a", true)
	s.SetMaximaCollapsed("a", true)
	d := s.Snapshot()
	d.Hosts[0].Addr = "zzz"
	d.Curves[0] = CurveFan
	d.HiddenDevices["a"].CPUs[0] = 9
	d.HiddenDevices["a"].GPUs[0] = 9
	d.LogicalCPUCurves["a"][0] = 9
	d.CollapsedProcs[0] = "zzz"
	d.CollapsedMaxima[0] = "zzz"
	d2 := s.Snapshot()
	if d2.Hosts[0].Addr != "a" || d2.Curves[0] != CurveUtil || d2.HiddenDevices["a"].CPUs[0] != 0 || d2.HiddenDevices["a"].GPUs[0] != 0 ||
		d2.LogicalCPUCurves["a"][0] != 0 || d2.CollapsedProcs[0] != "a" ||
		d2.CollapsedMaxima[0] != "a" {
		t.Error("snapshot aliases internal state")
	}
	hosts := s.Hosts()
	hosts[0].Addr = "q"
	if s.Hosts()[0].Addr != "a" {
		t.Error("Hosts aliases internal state")
	}
}

func TestConcurrentAccess(t *testing.T) {
	dir := t.TempDir()
	s := mustOpen(t, dir)
	var wg sync.WaitGroup
	for g := 0; g < 8; g++ {
		wg.Add(1)
		go func(g int) {
			defer wg.Done()
			for i := 0; i < 15; i++ {
				id := fmt.Sprintf("h%d-%d", g, i)
				if err := s.AddHost(HostConn{Addr: id, User: "u"}); err != nil {
					t.Error(err)
				}
				s.SetCardsPerRow(1 + i%MaxCardsPerRow)
				s.SetProcsCollapsed("u@"+id, true)
				s.SetHiddenDevices("u@"+id, HiddenDevices{GPUs: []int{g}})
				s.SetLanguage(LanguageTraditionalChinese)
				s.Snapshot()
				s.Hosts()
				s.HiddenDevices("u@" + id)
			}
		}(g)
	}
	wg.Wait()
	if n := len(s.Hosts()); n != 8*15 {
		t.Errorf("hosts = %d", n)
	}
	s2 := mustOpen(t, dir)
	if !reflect.DeepEqual(s.Snapshot(), s2.Snapshot()) {
		t.Error("on-disk state differs from memory")
	}
}

var forbidden = []string{"password", "passwd", "passphrase", "pwd", "secret", "token", "credential"}

func checkNoSecretKeys(t *testing.T, where string, v any) {
	t.Helper()
	switch x := v.(type) {
	case map[string]any:
		for k, child := range x {
			for _, f := range forbidden {
				if strings.Contains(strings.ToLower(k), f) {
					t.Errorf("%s has forbidden key %q", where, k)
				}
			}
			checkNoSecretKeys(t, where+"."+k, child)
		}
	case []any:
		for _, child := range x {
			checkNoSecretKeys(t, where+"[]", child)
		}
	}
}

func checkNoSecretFields(t *testing.T, typ reflect.Type, seen map[reflect.Type]bool) {
	t.Helper()
	for typ.Kind() == reflect.Slice || typ.Kind() == reflect.Map || typ.Kind() == reflect.Pointer {
		typ = typ.Elem()
	}
	if typ.Kind() != reflect.Struct || seen[typ] {
		return
	}
	seen[typ] = true
	for i := 0; i < typ.NumField(); i++ {
		f := typ.Field(i)
		for _, w := range forbidden {
			if strings.Contains(strings.ToLower(f.Name), w) {
				t.Errorf("%s has forbidden field %s", typ, f.Name)
			}
		}
		checkNoSecretFields(t, f.Type, seen)
	}
}

func TestNoCredentialFields(t *testing.T) {
	checkNoSecretFields(t, reflect.TypeOf(Data{}), map[reflect.Type]bool{})

	dir := t.TempDir()
	s := mustOpen(t, dir)
	s.AddHost(HostConn{Addr: "a", User: "u", KeyFile: "/k"})
	s.SetHiddenDevices("u@a", HiddenDevices{GPUs: []int{0}})
	raw, _ := os.ReadFile(s.Path())
	var m any
	if err := json.Unmarshal(raw, &m); err != nil {
		t.Fatal(err)
	}
	checkNoSecretKeys(t, "root", m)
}

func TestDefaultDir(t *testing.T) {
	d, err := DefaultDir()
	if err != nil {
		t.Skip(err)
	}
	if filepath.Base(d) != "Remote System Monitor" || !filepath.IsAbs(d) {
		t.Errorf("DefaultDir = %s", d)
	}
	if got := HistoryDir("/x"); got != filepath.Join("/x", "history") {
		t.Errorf("HistoryDir = %s", got)
	}
}

func TestProcSortAndFilter(t *testing.T) {
	dir := t.TempDir()
	s := mustOpen(t, dir)
	for _, a := range []string{"a", "b"} {
		if err := s.AddHost(HostConn{Addr: a, User: "u"}); err != nil {
			t.Fatal(err)
		}
	}
	if got := s.ProcSort("u@a"); got != DefaultProcSort() {
		t.Errorf("default sort = %+v", got)
	}
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(s.SetProcSort("u@a", ProcSort{Column: ProcColumnGPUUtil, Order: SortDesc}))
	must(s.SetProcSort("u@b", ProcSort{Column: ProcColumnUser, Order: SortAsc}))
	must(s.SetProcSort("u@b", DefaultProcSort()))
	must(s.SetProcFilter("u@a", ProcFilter{GPUs: []int{2, 0, 2}, NoGPU: true, User: "  mlin ", Command: "python"}))
	must(s.SetProcFilter("u@b", ProcFilter{User: "x"}))
	must(s.SetProcFilter("u@b", ProcFilter{GPUs: []int{}, User: "   "}))

	s2 := mustOpen(t, dir)
	d := s2.Snapshot()
	if !reflect.DeepEqual(d.ProcSorts, map[string]ProcSort{"u@a": {Column: ProcColumnGPUUtil, Order: SortDesc}}) {
		t.Errorf("sorts = %+v", d.ProcSorts)
	}
	want := ProcFilter{GPUs: []int{0, 2}, NoGPU: true, User: "mlin", Command: "python"}
	if !reflect.DeepEqual(d.ProcFilters, map[string]ProcFilter{"u@a": want}) {
		t.Errorf("filters = %+v", d.ProcFilters)
	}
	if got := s2.ProcFilter("u@b"); len(got.GPUs) != 0 || got.User != "" || got.Command != "" {
		t.Errorf("cleared filter = %+v", got)
	}

	for _, bad := range []ProcSort{{Column: "bogus", Order: SortAsc}, {Column: ProcColumnPID, Order: "up"}} {
		if err := s2.SetProcSort("u@a", bad); !errors.Is(err, ErrInvalidValue) {
			t.Errorf("sort %+v accepted: %v", bad, err)
		}
	}
	if err := s2.SetProcSort("", DefaultProcSort()); err == nil {
		t.Error("empty host id accepted for sort")
	}
	if err := s2.SetProcFilter("u@a", ProcFilter{GPUs: []int{-1}}); !errors.Is(err, ErrInvalidValue) {
		t.Errorf("negative gpu accepted: %v", err)
	}
	if err := s2.SetProcFilter("", ProcFilter{User: "x"}); err == nil {
		t.Error("empty host id accepted for filter")
	}
	if got := s2.ProcFilter("u@a"); !reflect.DeepEqual(got, want) {
		t.Errorf("failed setters must not change state: %+v", got)
	}

	if err := s2.UpdateHost("u@a", HostConn{Addr: "aa", User: "v"}); err != nil {
		t.Fatal(err)
	}
	if got := s2.ProcSort("v@aa"); got != (ProcSort{Column: ProcColumnGPUUtil, Order: SortDesc}) {
		t.Errorf("sort not migrated on rename: %+v", got)
	}
	if got := s2.ProcFilter("v@aa"); !reflect.DeepEqual(got, want) {
		t.Errorf("filter not migrated on rename: %+v", got)
	}
	d = s2.Snapshot()
	if _, ok := d.ProcSorts["u@a"]; ok {
		t.Errorf("old sort key kept: %+v", d.ProcSorts)
	}
	if _, ok := d.ProcFilters["u@a"]; ok {
		t.Errorf("old filter key kept: %+v", d.ProcFilters)
	}

	d.ProcFilters["v@aa"].GPUs[0] = 9
	if s2.ProcFilter("v@aa").GPUs[0] != 0 {
		t.Error("snapshot aliases filter gpus")
	}

	if err := s2.RemoveHost("v@aa"); err != nil {
		t.Fatal(err)
	}
	if d := s2.Snapshot(); len(d.ProcSorts) != 0 || len(d.ProcFilters) != 0 {
		t.Errorf("sort and filter not removed with host: %+v %+v", d.ProcSorts, d.ProcFilters)
	}
}

func TestLoadProcSortAndFilter(t *testing.T) {
	dir := t.TempDir()
	writeFile(t, dir, `{
	  "version": 1,
	  "proc_sorts": {
	    "u@a": {"column": "command", "order": "desc"},
	    "u@b": {"column": "bogus", "order": "desc"},
	    "u@c": {"column": "pid", "order": "sideways"},
	    "u@d": {"column": "bogus", "order": "bogus"},
	    "u@e": {"column": "gpu", "order": "asc"},
	    "u@f": {"column": "util", "order": "asc"},
	    "u@g": {"column": "mem", "order": "desc"},
	    "u@h": {"column": "cpu_mem", "order": "asc"},
	    "u@i": {"column": "gpu_device", "order": "desc"},
	    "": {"column": "pid", "order": "desc"}
	  },
	  "proc_filters": {
	    "u@a": {"gpus": [3, 1, 3, -2], "user": " bob ", "command": ""},
	    "u@b": {"gpus": [], "user": "  ", "command": ""},
	    "u@c": {"gpus": null, "command": "train"},
	    "u@d": {},
	    "u@e": {"gpus": [1], "no_gpu": false},
	    "u@f": {"gpus": [], "no_gpu": true},
	    "u@g": {"gpus": [-1]}
	  }
	}`)
	d := mustOpen(t, dir).Snapshot()
	wantSorts := map[string]ProcSort{
		"u@a": {Column: ProcColumnCommand, Order: SortDesc},
		"u@b": {Column: ProcColumnPID, Order: SortDesc},
		"u@e": {Column: ProcColumnDevice, Order: SortAsc},
		"u@f": {Column: ProcColumnGPUUtil, Order: SortAsc},
		"u@g": {Column: ProcColumnGPUMem, Order: SortDesc},
		"u@h": {Column: ProcColumnCPUMem, Order: SortAsc},
		"u@i": {Column: ProcColumnDevice, Order: SortDesc},
	}
	if !reflect.DeepEqual(d.ProcSorts, wantSorts) {
		t.Errorf("sorts = %+v", d.ProcSorts)
	}
	// 舊版沒有 no_gpu 的條件, GPU 編號不為空者視為勾選 "No GPU".
	wantFilters := map[string]ProcFilter{
		"u@a": {GPUs: []int{1, 3}, NoGPU: true, User: "bob"},
		"u@c": {GPUs: []int{}, Command: "train"},
		"u@e": {GPUs: []int{1}},
		"u@f": {GPUs: []int{}, NoGPU: true},
	}
	if !reflect.DeepEqual(d.ProcFilters, wantFilters) {
		t.Errorf("filters = %+v", d.ProcFilters)
	}

	// 舊設定檔沒有這兩個成員時為預設值, 亦即兩者皆為空.
	dir = t.TempDir()
	writeFile(t, dir, `{"version": 1, "collapsed_procs": ["u@a"]}`)
	s := mustOpen(t, dir)
	if d := s.Snapshot(); d.ProcSorts == nil || len(d.ProcSorts) != 0 || d.ProcFilters == nil || len(d.ProcFilters) != 0 {
		t.Errorf("legacy file: %+v %+v", d.ProcSorts, d.ProcFilters)
	}
	if s.ProcSort("u@a") != DefaultProcSort() {
		t.Errorf("legacy sort = %+v", s.ProcSort("u@a"))
	}
	if d := s.Snapshot(); d.CollapsedMaxima == nil || len(d.CollapsedMaxima) != 0 {
		t.Errorf("legacy maxima = %+v", d.CollapsedMaxima)
	}
}

// TestLegacyCollapsedGPUsDropped 確認舊版的 collapsed_gpus 併入隱藏的 GPU 後, 下次寫入不再保留.
func TestLegacyCollapsedGPUsDropped(t *testing.T) {
	dir := t.TempDir()
	writeFile(t, dir, `{"version": 1, "collapsed_gpus": {"u@a": [1]}, "hidden_devices": {"u@a": {"cpus": [0], "memory": true, "gpus": [2]}}}`)
	s := mustOpen(t, dir)
	if got := s.HiddenDevices("u@a"); !reflect.DeepEqual(got, HiddenDevices{CPUs: []int{0}, Memory: true, GPUs: []int{1, 2}}) {
		t.Fatalf("hidden = %+v", got)
	}
	if err := s.SetChartsHidden(true); err != nil {
		t.Fatal(err)
	}
	raw, _ := os.ReadFile(s.Path())
	var top map[string]json.RawMessage
	if err := json.Unmarshal(raw, &top); err != nil {
		t.Fatal(err)
	}
	if _, ok := top["collapsed_gpus"]; ok {
		t.Fatalf("collapsed_gpus kept: %s", raw)
	}
	if string(top["charts_hidden"]) != "true" {
		t.Fatalf("charts_hidden = %s", top["charts_hidden"])
	}
	if string(top["sidebar_collapsed"]) != "false" {
		t.Fatalf("sidebar_collapsed = %s", top["sidebar_collapsed"])
	}
}

func TestCardCurvesDefaultsWhenMissing(t *testing.T) {
	s := mustOpen(t, t.TempDir())
	d := s.Snapshot()
	if !reflect.DeepEqual(d.SystemCurves, DefaultSystemCurves()) ||
		!reflect.DeepEqual(d.CPUCurves, []CPUCurve{CPUCurveUtil}) ||
		!reflect.DeepEqual(d.MemoryCurves, []MemoryCurve{MemoryCurveRAM}) {
		t.Errorf("defaults wrong: %+v %+v %+v", d.SystemCurves, d.CPUCurves, d.MemoryCurves)
	}
	if want := []SystemCurve{SystemCurvePressureCPU, SystemCurvePressureIO, SystemCurvePressureMemory}; !reflect.DeepEqual(d.SystemCurves, want) {
		t.Errorf("system default = %v", d.SystemCurves)
	}
	if d.ScaleCurves != (ScaleCurves{}) {
		t.Errorf("scale curves should be empty: %+v", d.ScaleCurves)
	}

	dir := t.TempDir()
	writeFile(t, dir, `{"language":"zh-TW"}`)
	d = mustOpen(t, dir).Snapshot()
	if !reflect.DeepEqual(d.CPUCurves, DefaultCPUCurves()) || !reflect.DeepEqual(d.MemoryCurves, DefaultMemoryCurves()) ||
		!reflect.DeepEqual(d.SystemCurves, DefaultSystemCurves()) {
		t.Errorf("missing members should use defaults: %+v", d)
	}
}

func TestCardCurvesEmptyArrayKept(t *testing.T) {
	dir := t.TempDir()
	writeFile(t, dir, `{"system_curves":[],"cpu_curves":[],"memory_curves":[]}`)
	s := mustOpen(t, dir)
	d := s.Snapshot()
	if d.SystemCurves == nil || len(d.SystemCurves) != 0 || d.CPUCurves == nil || len(d.CPUCurves) != 0 ||
		d.MemoryCurves == nil || len(d.MemoryCurves) != 0 {
		t.Fatalf("empty arrays should be kept: %#v %#v %#v", d.SystemCurves, d.CPUCurves, d.MemoryCurves)
	}
	if err := s.SetCPUCurves(nil); err != nil {
		t.Fatal(err)
	}
	d = mustOpen(t, dir).Snapshot()
	if d.SystemCurves == nil || len(d.SystemCurves) != 0 || d.CPUCurves == nil || len(d.CPUCurves) != 0 ||
		d.MemoryCurves == nil || len(d.MemoryCurves) != 0 {
		t.Errorf("empty arrays lost after save: %#v %#v %#v", d.SystemCurves, d.CPUCurves, d.MemoryCurves)
	}
}

func TestCardCurvesLoadDropsInvalidAndDuplicate(t *testing.T) {
	dir := t.TempDir()
	writeFile(t, dir, `{"system_curves":["tasks","bogus","tasks","pressure_io","util"],`+
		`"cpu_curves":["clock","clock","temp","ram"],"memory_curves":["swap","swap","x","ram"]}`)
	d := mustOpen(t, dir).Snapshot()
	if want := []SystemCurve{SystemCurveTasks, SystemCurvePressureIO}; !reflect.DeepEqual(d.SystemCurves, want) {
		t.Errorf("system = %v, want %v", d.SystemCurves, want)
	}
	if want := []CPUCurve{CPUCurveTemp}; !reflect.DeepEqual(d.CPUCurves, want) {
		t.Errorf("cpu = %v, want %v", d.CPUCurves, want)
	}
	if want := []MemoryCurve{MemoryCurveSwap, MemoryCurveRAM}; !reflect.DeepEqual(d.MemoryCurves, want) {
		t.Errorf("memory = %v, want %v", d.MemoryCurves, want)
	}
}

func TestSetCardCurvesRoundTrip(t *testing.T) {
	dir := t.TempDir()
	s := mustOpen(t, dir)
	if err := s.SetSystemCurves([]SystemCurve{SystemCurveLoad, SystemCurvePressureCPU}); err != nil {
		t.Fatal(err)
	}
	if err := s.SetCPUCurves([]CPUCurve{CPUCurveTemp, CPUCurveUtil}); err != nil {
		t.Fatal(err)
	}
	if err := s.SetMemoryCurves([]MemoryCurve{MemoryCurveSwap}); err != nil {
		t.Fatal(err)
	}
	d := mustOpen(t, dir).Snapshot()
	if !reflect.DeepEqual(d.SystemCurves, []SystemCurve{SystemCurveLoad, SystemCurvePressureCPU}) ||
		!reflect.DeepEqual(d.CPUCurves, []CPUCurve{CPUCurveTemp, CPUCurveUtil}) ||
		!reflect.DeepEqual(d.MemoryCurves, []MemoryCurve{MemoryCurveSwap}) {
		t.Errorf("round trip wrong: %+v", d)
	}
}

func TestSetCardCurvesRejectsInvalid(t *testing.T) {
	s := mustOpen(t, t.TempDir())
	if err := s.SetSystemCurves([]SystemCurve{"bogus"}); !errors.Is(err, ErrInvalidValue) {
		t.Errorf("invalid system curve: %v", err)
	}
	if err := s.SetSystemCurves([]SystemCurve{SystemCurveLoad, SystemCurveLoad}); !errors.Is(err, ErrInvalidValue) {
		t.Errorf("duplicate system curve: %v", err)
	}
	if err := s.SetCPUCurves([]CPUCurve{"ram"}); !errors.Is(err, ErrInvalidValue) {
		t.Errorf("invalid cpu curve: %v", err)
	}
	if err := s.SetMemoryCurves([]MemoryCurve{MemoryCurveRAM, MemoryCurveRAM}); !errors.Is(err, ErrInvalidValue) {
		t.Errorf("duplicate memory curve: %v", err)
	}
	if got := s.Snapshot().MemoryCurves; !reflect.DeepEqual(got, DefaultMemoryCurves()) {
		t.Errorf("rejected call changed data: %v", got)
	}
}

func TestScaleCurvesLoadAndSave(t *testing.T) {
	dir := t.TempDir()
	writeFile(t, dir, `{"scale_curves":{"system":"util","cpu":"clock","gpu":"fan"}}`)
	s := mustOpen(t, dir)
	if got, want := s.Snapshot().ScaleCurves, (ScaleCurves{GPU: CurveFan}); got != want {
		t.Errorf("scale curves = %+v, want %+v", got, want)
	}

	if err := s.SetScaleCurve(ScaleKindSystem, "tasks"); err != nil {
		t.Fatal(err)
	}
	if err := s.SetScaleCurve(ScaleKindCPU, "temp"); err != nil {
		t.Fatal(err)
	}
	if err := s.SetScaleCurve(ScaleKindGPU, "power"); err != nil {
		t.Fatal(err)
	}
	want := ScaleCurves{System: SystemCurveTasks, CPU: CPUCurveTemp, GPU: CurvePower}
	if got := mustOpen(t, dir).Snapshot().ScaleCurves; got != want {
		t.Errorf("after reload = %+v, want %+v", got, want)
	}

	for _, c := range []struct {
		kind  ScaleKind
		curve string
	}{{ScaleKindSystem, "temp"}, {ScaleKindCPU, "util"}, {ScaleKindGPU, "util"}, {ScaleKindGPU, "clock_mem"}, {ScaleKindGPU, "clock_gpu"}, {ScaleKindCPU, "clock"}, {"memory", "ram"}, {ScaleKindCPU, ""}} {
		if err := s.SetScaleCurve(c.kind, c.curve); !errors.Is(err, ErrInvalidValue) {
			t.Errorf("SetScaleCurve(%q, %q) = %v, want invalid", c.kind, c.curve, err)
		}
	}
}

func TestScaleCurvesOmitUnsetMembers(t *testing.T) {
	dir := t.TempDir()
	s := mustOpen(t, dir)
	if err := s.SetScaleCurve(ScaleKindCPU, "temp"); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(filepath.Join(dir, FileName))
	if err != nil {
		t.Fatal(err)
	}
	var top struct {
		ScaleCurves map[string]string `json:"scale_curves"`
	}
	if err := json.Unmarshal(raw, &top); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(top.ScaleCurves, map[string]string{"cpu": "temp"}) {
		t.Errorf("scale_curves = %v", top.ScaleCurves)
	}
}

func TestReadoutBars(t *testing.T) {
	if !mustOpen(t, t.TempDir()).Snapshot().ReadoutBars {
		t.Errorf("readout bars should default to true")
	}

	dir := t.TempDir()
	writeFile(t, dir, `{"version": 1, "language": "zh-TW"}`)
	if !mustOpen(t, dir).Snapshot().ReadoutBars {
		t.Errorf("missing key should read as true")
	}

	dir = t.TempDir()
	writeFile(t, dir, `{"version": 1, "readout_bars": false}`)
	s := mustOpen(t, dir)
	if s.Snapshot().ReadoutBars {
		t.Fatalf("readout bars not read")
	}
	if err := s.SetChartsHidden(true); err != nil {
		t.Fatal(err)
	}
	if mustOpen(t, dir).Snapshot().ReadoutBars {
		t.Errorf("readout bars lost after save")
	}

	dir = t.TempDir()
	s = mustOpen(t, dir)
	if err := s.SetReadoutBars(true); err != nil {
		t.Fatal(err)
	}
	if !mustOpen(t, dir).Snapshot().ReadoutBars {
		t.Errorf("readout bars not persisted by setter")
	}
	if err := s.SetReadoutBars(false); err != nil {
		t.Fatal(err)
	}
	if mustOpen(t, dir).Snapshot().ReadoutBars {
		t.Errorf("readout bars not cleared by setter")
	}
	dir = t.TempDir()
	s = mustOpen(t, dir)
	if err := s.SetReadoutBars(true); err != nil {
		t.Fatal(err)
	}
	raw, _ := os.ReadFile(s.Path())
	var top map[string]json.RawMessage
	if err := json.Unmarshal(raw, &top); err != nil {
		t.Fatal(err)
	}
	if string(top["readout_bars"]) != "true" {
		t.Errorf("readout_bars = %s", top["readout_bars"])
	}
}

func TestLineWidth(t *testing.T) {
	if got := mustOpen(t, t.TempDir()).Snapshot().LineWidth; got != 1.5 {
		t.Errorf("default line width = %v", got)
	}

	dir := t.TempDir()
	writeFile(t, dir, `{"version": 1, "language": "zh-TW"}`)
	if got := mustOpen(t, dir).Snapshot().LineWidth; got != 1.5 {
		t.Errorf("missing key read as %v", got)
	}

	for _, bad := range []string{"0", "1", "1.7", "4.5", "-2", "2.25"} {
		dir = t.TempDir()
		writeFile(t, dir, `{"version": 1, "line_width": `+bad+`}`)
		if got := mustOpen(t, dir).Snapshot().LineWidth; got != 1.5 {
			t.Errorf("line_width %s read as %v", bad, got)
		}
	}

	dir = t.TempDir()
	writeFile(t, dir, `{"version": 1, "line_width": 3.5}`)
	s := mustOpen(t, dir)
	if got := s.Snapshot().LineWidth; got != 3.5 {
		t.Fatalf("line width not read: %v", got)
	}
	if err := s.SetChartsHidden(true); err != nil {
		t.Fatal(err)
	}
	if got := mustOpen(t, dir).Snapshot().LineWidth; got != 3.5 {
		t.Errorf("line width lost after save: %v", got)
	}

	dir = t.TempDir()
	s = mustOpen(t, dir)
	for _, w := range []float64{1.5, 2, 2.5, 3, 3.5, 4} {
		if err := s.SetLineWidth(w); err != nil {
			t.Fatalf("SetLineWidth(%v): %v", w, err)
		}
		if got := mustOpen(t, dir).Snapshot().LineWidth; got != w {
			t.Errorf("line width %v persisted as %v", w, got)
		}
	}
	raw, _ := os.ReadFile(s.Path())
	var top map[string]json.RawMessage
	if err := json.Unmarshal(raw, &top); err != nil {
		t.Fatal(err)
	}
	if string(top["line_width"]) != "4" {
		t.Errorf("line_width = %s", top["line_width"])
	}
	for _, bad := range []float64{0, 1, 1.25, 1.7, 4.5, 5, -2} {
		if err := s.SetLineWidth(bad); err == nil {
			t.Errorf("bad line width %v accepted", bad)
		}
	}
	if got := mustOpen(t, dir).Snapshot().LineWidth; got != 4 {
		t.Errorf("line width changed by rejected values: %v", got)
	}
}

// TestRecordingsHostAndExportImage 確認記錄檔畫面展開的主機與匯出圖片內容的預設值, 讀寫,
// 不合法值的處理, 以及主機識別改變時的轉移.
func TestRecordingsHostAndExportImage(t *testing.T) {
	dir := t.TempDir()
	s := mustOpen(t, dir)
	d := s.Snapshot()
	if d.RecordingsHost != "" || d.ExportImage != (ExportImage{true, true, true, true, true}) {
		t.Fatalf("defaults %q %+v", d.RecordingsHost, d.ExportImage)
	}
	if err := s.AddHost(HostConn{Addr: "h1", User: "u"}); err != nil {
		t.Fatal(err)
	}
	if err := s.AddHost(HostConn{Addr: "h2", User: "u"}); err != nil {
		t.Fatal(err)
	}
	if err := s.SetRecordingsHost("u@h1"); err != nil {
		t.Fatal(err)
	}
	ei := ExportImage{Host: true, Address: false, TimeRange: true, Description: false, Readouts: false}
	if err := s.SetExportImage(ei); err != nil {
		t.Fatal(err)
	}
	d = mustOpen(t, dir).Snapshot()
	if d.RecordingsHost != "u@h1" || d.ExportImage != ei {
		t.Fatalf("reloaded %q %+v", d.RecordingsHost, d.ExportImage)
	}

	// 編輯主機不搬移記錄檔, 因此識別改變時不轉移; 刪除主機亦不影響.
	if err := s.UpdateHost("u@h2", HostConn{Addr: "h3", User: "u"}); err != nil {
		t.Fatal(err)
	}
	if got := s.Snapshot().RecordingsHost; got != "u@h1" {
		t.Fatalf("after editing another host %q", got)
	}
	if err := s.UpdateHost("u@h1", HostConn{Addr: "h1", User: "u", Port: 2222}); err != nil {
		t.Fatal(err)
	}
	if got := s.Snapshot().RecordingsHost; got != "u@h1" {
		t.Fatalf("after rename %q", got)
	}
	if err := s.RemoveHost("u@h1:2222"); err != nil {
		t.Fatal(err)
	}
	if got := s.Snapshot().RecordingsHost; got != "u@h1" {
		t.Fatalf("after removal %q", got)
	}
	if err := s.SetRecordingsHost(RecordingsHostSkipped); err != nil {
		t.Fatal(err)
	}
	if got := mustOpen(t, dir).Snapshot().RecordingsHost; got != RecordingsHostSkipped {
		t.Fatalf("skipped card %q", got)
	}
	if err := s.SetRecordingsHost(""); err != nil || s.Snapshot().RecordingsHost != "" {
		t.Fatalf("collapse all %v", err)
	}

	// 缺少的成員為 true, 型別不符者為預設值.
	for content, want := range map[string]ExportImage{
		`{"export_image":{"address":false}}`:                             {true, false, true, true, true},
		`{"export_image":{"host":"no","readouts":false,"time_range":0}}`: {true, true, true, true, false},
		`{"export_image":[false],"recordings_host":5}`:                   {true, true, true, true, true},
		`{"export_image":null,"recordings_host":null}`:                   {true, true, true, true, true},
		`{"export_image":{"host":false,"address":false,"time_range":false,"description":false,"readouts":false},"recordings_host":"x@y"}`: {},
	} {
		dir := t.TempDir()
		writeFile(t, dir, content)
		s, err := Open(dir)
		if err != nil {
			t.Fatalf("%s: %v", content, err)
		}
		d := s.Snapshot()
		if d.ExportImage != want {
			t.Errorf("%s: export image %+v, want %+v", content, d.ExportImage, want)
		}
		wantHost := ""
		if strings.Contains(content, `"x@y"`) {
			wantHost = "x@y"
		}
		if d.RecordingsHost != wantHost {
			t.Errorf("%s: recordings host %q", content, d.RecordingsHost)
		}
	}
}
