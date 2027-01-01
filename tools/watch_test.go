package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestRecorder(t *testing.T) {
	dir := t.TempDir()
	mk := func(name, value string) {
		path := filepath.Join(dir, name)
		if os.MkdirAll(filepath.Dir(path), 0700) != nil || os.WriteFile(path, []byte(value), 0600) != nil {
			t.Fatal("write")
		}
	}
	mk("proc/sys/kernel/random/boot_id", "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa")
	mk("proc/net/route", "eth1 00000000 12345678 0003 0 0 100 00000000\nusb0 00000000 00000000 0001 0 0 20 00000000\n")
	mk("sys/class/net/eth1/ifindex", "3")
	mk("proc/meminfo", "MemAvailable:    3025 kB")
	for _, name := range []string{"rx_bytes", "tx_bytes"} {
		mk("sys/class/net/eth1/statistics/"+name, "720")
	}
	s, _, e := collect(dir, "eth1", "usb0", 100, "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb")
	if e != nil || !bootMarker.MatchString(s.Boot) || !s.Restart || s.Free != 3025 || s.Path != "reserve" || s.RX != 720 {
		t.Fatal(s, e)
	}
	if _, _, e = collect(dir, "../../etc", "usb0", 1, ""); e == nil {
		t.Fatal("invalid")
	}
	mk("proc/sys/kernel/random/boot_id", strings.Repeat("-", 36))
	if _, _, e = collect(dir, "eth1", "usb0", 2, ""); e == nil {
		t.Fatal("invalid boot identifier")
	}
	mk("a", "same")
	mk("b", "same")
	check := func(want bool) {
		if got, err := compare(dir+"/a", dir+"/b"); err != nil || got != want {
			t.Fatal(got, err)
		}
	}
	check(true)
	mk("a", "different")
	check(false)
}
func TestWeekMemoryAndFlow(t *testing.T) {
	rows := []sample{}
	for i := 0; i <= 7*1440; i++ {
		if i == 5 {
			continue
		}
		rows = append(rows, sample{Time: 100 + int64(i)*60, Free: uint64(20000 - i), Restart: i == 90, RX: uint64(i), TX: uint64(i * 2), Path: "main"})
	}
	r, e := analyze(rows, 604800, 60)
	if e != nil || r.MissingSeconds != 60 || r.Restarts != 1 || r.MinimumKiB != 9920 {
		t.Fatal(r, e)
	}
	day, _ := analyze(rows, 86400, 60)
	if day.MinimumKiB != 18560 {
		t.Fatal(day)
	}
	if _, err := transferred(rows); err == nil {
		t.Fatal("reset")
	}
	if n, e := transferred(rows[:3]); e != nil || n != 6 {
		t.Fatal(n, e)
	}
}
func TestTenSwitches(t *testing.T) {
	list := []sample{}
	for i := 0; i < 31; i++ {
		list = append(list, sample{Time: 1 + int64(i), Free: 1000, Path: []string{"main", "reserve", "none"}[i%3]})
	}
	r, e := analyze(list, 30, 1)
	if e != nil || r.Returns != 10 || r.Changes != 10 || r.WorstSeconds != 2 {
		t.Fatal(r, e)
	}
	list[5].Path = "unknown"
	r, _ = analyze(list, 30, 1)
	if r.Returns != 9 || r.LostCycles != 1 {
		t.Fatal(r)
	}
}

func TestRouteWithdrawal(t *testing.T) {
	var rows []sample
	for i, path := range []string{"main", "none", "reserve", "reserve", "none", "main"} {
		rows = append(rows, sample{Time: int64(120 + i), Path: path, Free: 1024})
	}
	data, e := analyze(rows, 5, 1)
	if e != nil || data.Changes != 1 || data.Returns != 1 || data.WorstSeconds != 3 {
		t.Fatal(data, e)
	}
	rows = append(rows[:3], rows[4:]...)
	data, e = analyze(rows, 5, 1)
	if e != nil || data.MissingSeconds != 1 || data.Returns != 0 || data.LostCycles != 1 {
		t.Fatal(data, e)
	}
}

func TestRestartAcrossLogs(t *testing.T) {
	a, b := strings.Repeat("a", 32), strings.Repeat("b", 32)
	rows := []sample{
		{Time: 100, Boot: a, Free: 4000, Path: "main", RX: 2},
		{Time: 103, Boot: a, Free: 3900, Path: "main", RX: 3},
		{Time: 104, Boot: a, Free: 3800, Path: "reserve", RX: 4},
		{Time: 105, Boot: b, Free: 3900, Path: "main", RX: 5},
	}
	r, err := analyze(rows, 5, 1)
	if err != nil || r.Restarts != 1 || r.MissingSeconds != 2 || r.Returns != 0 || r.LostCycles != 1 {
		t.Fatal(r, err)
	}
	if _, err = transferred(rows); err == nil {
		t.Fatal("accepted counters across reboot")
	}
	rows[3].Restart = true
	if r, err = analyze(rows, 5, 1); err != nil || r.Restarts != 1 {
		t.Fatal("duplicate restart", r, err)
	}
	for _, bad := range []string{"", "not-a-boot-marker"} {
		rows[3].Boot = bad
		if _, err = analyze(rows, 5, 1); err == nil {
			t.Fatal("accepted incompatible record")
		}
	}
}
