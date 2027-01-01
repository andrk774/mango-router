//go:build linux && arm64 && mango_wifi

package main

import (
	"encoding/json"
	"net"
	"os"
	"strings"
	"testing"
	"time"
)

func TestVirtualWorkshop(t *testing.T) {
	model, _ := os.ReadFile("/proc/device-tree/model")
	if strings.TrimRight(string(model), "\x00") != "linux,dummy-virt" || os.Getenv("MANGO_GUEST") != "wifi" {
		t.Fatal("Run tests/arm64_wifi.py only")
	}
	initial, err := checkAP()
	if err != nil || !initial {
		t.Fatal("initial workshop", err)
	}
	var switches int
	e := engine{initialAP: initial, cfg: schedule{Workshop: &workshop{Begin: 9, End: 18, Channel: 6, Change: 32400, Call: &period{32400, 34200}}}, exec: func(bin, input string, args ...string) (string, error) {
		if strings.Contains(strings.Join(args, " "), "switch_chan") {
			switches++
		}
		return run(bin, input, args...)
	}}
	check := func(name string, freq int) {
		t.Helper()
		end := time.Now().Add(6 * time.Second)
		for {
			if freq == 0 {
				addr := &net.UnixAddr{Name: "/tmp/verify-control", Net: "unixgram"}
				conn, err := net.DialUnix("unixgram", addr, &net.UnixAddr{Name: "/var/run/hostapd/" + name, Net: "unixgram"})
				if err != nil {
					t.Fatal("control", err)
				}
				if err := conn.SetDeadline(time.Now().Add(time.Second)); err != nil {
					t.Fatal(err)
				}
				if _, err := conn.Write([]byte("STATUS")); err != nil {
					t.Fatal(err)
				}
				var buf [2048]byte
				n, err := conn.Read(buf[:])
				conn.Close()
				os.Remove(addr.Name)
				if err != nil {
					t.Fatal(err)
				}
				if strings.HasPrefix(string(buf[:n]), "state=DISABLED\n") {
					return
				}
				t.Log(string(buf[:min(n, 40)]))
			}
			raw, err := run(ubus, "", "call", "hostapd."+name, "get_status")
			var state struct {
				Status string
				Freq   int
			}
			if err == nil && json.Unmarshal([]byte(raw), &state) == nil && ((freq == 0 && state.Status == "DISABLED") || (state.Status == "ENABLED" && state.Freq == freq)) {
				return
			}
			if time.Now().After(end) {
				t.Fatal(name, freq, state, err)
			}
			time.Sleep(150 * time.Millisecond)
		}
	}
	for _, x := range []struct {
		now  int64
		freq int
	}{{30000, 0}, {32400, 2412}, {34199, 2412}, {34200, 2437}, {34205, 2437}, {64800, 0}} {
		if err := e.step(x.now, 0, power); err != nil {
			t.Fatal(x, err)
		}
		check("mgshop", x.freq)
		check("primary", 2462)
		t.Log("schedule", x.now, "mgshop MHz (0 if disabled)", x.freq, "primary MHz", 2462)
	}
	if err := e.close(power); err != nil || !e.changed || switches != 1 {
		t.Fatal("restore", err, switches)
	}
	check("primary", 2462)
}
