//go:build linux && arm64 && mango_qemu

package main

import (
	"fmt"
	"os"
	"strings"
	"testing"
	"time"
)

// The dedicated QEMU image has no NIC or disk. Never run on production hardware.
func TestVirtual(t *testing.T) {
	model, err := os.ReadFile("/proc/device-tree/model")
	if err != nil || strings.TrimRight(string(model), "\x00") != "linux,dummy-virt" || os.Getenv("MANGO_GUEST") != "disposable" {
		t.Fatal("Use tests/arm64_lab.py in a disposable QEMU guest")
	}
	s := schedule{
		Access:  &access{MAC: "02:00:00:00:00:31", WAN: "eth1", Begin: 16, End: 21},
		Route:   &route{Source: "192.168.1.55", Table: 1001, Work: period{32400, 36000}},
		Classes: &classes{Total: 100000, Laptop: "192.168.1.55", Server: "192.168.1.56", Day: 15000, Night: 80000, Begin: 22, End: 6, Meeting: &period{32400, 34200}},
	}
	if err = s.validate(); err != nil {
		t.Fatal(err)
	}
	command := func(bin string, args ...string) string {
		v, e := run(bin, "", args...)
		if e != nil {
			t.Fatal(bin, args, e)
		}
		return v
	}
	contains := func(v, key string, want bool) {
		if strings.Contains(v, key) != want {
			t.Fatalf("%q expected %t in %q", key, want, v)
		}
	}
	command(ip, "route", "add", "default", "dev", "wwan0", "table", "1001")
	defer command(ip, "route", "del", "default", "dev", "wwan0", "table", "1001")
	e := &engine{cfg: s, exec: func(bin, in string, a ...string) (string, error) {
		out, err := run(bin, in, a...)
		if err != nil {
			return "", fmt.Errorf("%s %v: %w", bin, a, err)
		}
		return out, nil
	}}
	step := func(now int64, rate, ceil string, route, allowed bool) {
		if err := e.step(now, 33600, nil); err != nil {
			t.Fatal(err)
		}
		fields := command(tc, "class", "show", "dev", "br-lan")
		t.Log(fields)
		contains(fields, "rate "+rate+" ceil 100Mbit", true)
		contains(fields, "rate 10Mbit ceil "+ceil, true)
		contains(command(ip, "-4", "rule", "show"), "19017:", route)
		contains(command(nft, "list", "set", "inet", "mango_work_hours", "available"), "02:00:00:00:00:31", allowed)
	}
	step(32400, "50Mbit", "15Mbit", true, true)
	step(33600, "50Mbit", "15Mbit", true, false)
	step(34200, "20Mbit", "15Mbit", true, false)
	step(36000, "20Mbit", "15Mbit", false, false)
	step(82800, "20Mbit", "80Mbit", false, false)
	step(118800, "20Mbit", "15Mbit", false, false)
	if err = e.close(nil); err != nil {
		t.Fatal(err)
	}
	contains(command(nft, "list", "tables"), "mango_work_hours", false)
	contains(command(tc, "qdisc", "show", "dev", "br-lan"), "noqueue", true)
	command(ip, "rule", "add", "priority", "19017", "from", "192.168.1.56", "lookup", "1001")
	e = &engine{cfg: s, exec: run}
	if err = e.step(32400, 32401, nil); err == nil {
		t.Fatal("priority conflict ignored")
	}
	time.Sleep(1500 * time.Millisecond)
	contains(command(nft, "list", "set", "inet", "mango_work_hours", "available"), "02:00:00:00:00:31", false)
	if err = e.close(nil); err != nil {
		t.Fatal(err)
	}
	contains(command(ip, "-4", "rule", "show"), "19017:", true)
	command(ip, "rule", "del", "priority", "19017", "from", "192.168.1.56", "lookup", "1001")
}
