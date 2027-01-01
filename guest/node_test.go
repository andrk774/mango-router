package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestVitals(t *testing.T) {
	root := t.TempDir()
	for k, v := range map[string]string{
		"sys/class/thermal/thermal_zone3/type": "cpu", "sys/class/thermal/thermal_zone3/temp": "72000",
		"sys/class/thermal/thermal_zone3/trip_point_0_temp": "90000",
		"sys/class/thermal/thermal_zone4/temp":              "42500",
		"sys/class/ubi/ubi0/reserved_for_bad":               "8",
		"proc/sys/net/netfilter/nf_conntrack_count":         "900", "proc/sys/net/netfilter/nf_conntrack_max": "1000",
		"proc/mounts": "overlay / overlay ro,relatime 0 0",
	} {
		path := filepath.Join(root, k)
		os.MkdirAll(filepath.Dir(path), 0700)
		os.WriteFile(path, []byte(v), 0600)
	}
	status := readVitals(root)
	if !status.ReadOnly || len(status.Zones) != 2 || status.Zones[1].Temp != 42.5 || status.Zones[0].Trip[0]-status.Zones[0].Temp != 18 || *status.UBI[0].Spare != 8 || *status.Limit-*status.Used != 100 {
		t.Fatal(status)
	}
}
func TestWake(t *testing.T) {
	sent := 0
	send := func(target string, packet []byte) error {
		if target != "br-lan" || len(packet) != 102 || packet[0] != 255 || packet[101] != 3 {
			t.Fatal("bad payload")
		}
		sent++
		return nil
	}
	reg := []computer{{"pc", "02:00:00:00:00:03"}}
	dir := t.TempDir()
	for range 5 {
		wake(dir, reg, "pc", "02:00:00:00:00:03", send)
	}
	if sent != 1 {
		t.Fatal(sent)
	}
	if wake(t.TempDir(), reg, "pc", "02:00:00:00:00:04", send).Problem == "" || sent != 1 {
		t.Fatal("wrong binding")
	}
	if _, _, ok := bindDesk("desk_a_wake", request{}); ok {
		t.Fatal("guest")
	}
}
