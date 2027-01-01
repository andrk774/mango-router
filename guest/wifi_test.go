//go:build linux && arm64 && mango_wifi

package main

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"
)

// The virtual kernel has no physical uplink. Only its WAN readiness is supplied.
type virtualRoom struct{ router }

func (v virtualRoom) ready() (string, error) { return "eth1", nil }

func TestVirtualBookings(t *testing.T) {
	model, _ := os.ReadFile("/proc/device-tree/model")
	if strings.TrimRight(string(model), "\x00") != "linux,dummy-virt" || os.Getenv("MANGO_GUEST") != "wifi" {
		t.Fatal("Run tests/arm64_wifi.py only")
	}
	a, b := virtualRoom{router{}}, virtualRoom{router{second: true}}
	stored := func(v virtualRoom) lease {
		var l lease
		if json.Unmarshal([]byte(read(v.root()+"/lease")), &l) != nil || l.Pending {
			t.Fatal("lease")
		}
		return l
	}
	count := func(v virtualRoom, want, limit int) {
		t.Helper()
		end := time.Now().Add(5 * time.Second)
		for {
			cap, n := v.capacity()
			if n != nil && *n == want && cap == limit {
				return
			}
			if time.Now().After(end) {
				if n == nil {
					t.Fatal("cannot query clients", v.radio())
				}
				t.Fatalf("%s has %d/%d, expected %d/%d", v.radio(), *n, cap, want, limit)
			}
			time.Sleep(150 * time.Millisecond)
		}
	}
	switch os.Getenv("PHASE") {
	case "issue":
		for _, v := range []virtualRoom{a, b} {
			if !v.bssOK(read("/var/run/hostapd-phy2.conf"), read("/var/run/hostapd-phy3.conf")) {
				t.Fatal("configuration")
			}
			result := (lease{Revision: "start"}).handle(v, "issue", request{Revision: "start", Until: v.now() + 600})
			if result.Problem != "" || result.Key == "" || result.Revision != stored(v).Revision {
				t.Fatal("booking", v.radio(), result.Problem)
			}
		}
	case "checkout":
		count(a, 1, 1)
		count(b, 1, 2)
		prior, other := read(a.keyFile()), read(b.keyFile())
		before, l := stored(b), stored(a)
		if r := l.handle(a, "checkout", request{Revision: l.Revision}); r.Problem != "" || stored(a).Until != 0 {
			t.Fatal("checkout", r.Problem)
		}
		count(a, 0, 1)
		count(b, 1, 2)
		if before.Revision != stored(b).Revision || prior == read(a.keyFile()) || other != read(b.keyFile()) {
			t.Fatal("PSK separation")
		}
		for _, v := range []virtualRoom{a, b} {
			set, err := run("", "/usr/sbin/nft", "list", "set", "inet", "fw4", v.set())
			if err != nil || strings.Contains(set, "eth1") != v.second {
				t.Fatal("gate", v.set(), err)
			}
		}
	default:
		t.Fatal("phase")
	}
}
