package main

import (
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestTimeline(t *testing.T) {
	now := time.Date(2026, 1, 1, 9, 0, 0, 0, time.UTC).Unix()
	s := schedule{
		Access:   &access{MAC: "02:aa:bb:cc:dd:ee", WAN: "eth1", Begin: 16, End: 21},
		Route:    &route{Source: "192.168.1.5", Table: 1001, Work: period{now, now + 3600}},
		Workshop: &workshop{Begin: 9, End: 18, Channel: 6, Change: now, Call: &period{now, now + 1800}},
		Classes:  &classes{Total: 100000, Laptop: "192.168.1.5", Server: "192.168.1.6", Day: 15000, Night: 80000, Begin: 22, End: 6, Meeting: &period{now, now + 1800}},
	}
	if e := s.validate(); e != nil {
		t.Fatal(e)
	}
	a := s.decide(now, now+1200, false)
	if a.AllowFor != 1200 || !a.Route || !a.Workshop || a.ChangeChannel != 0 || !a.Boost || a.Backups != 15000 {
		t.Fatal(a)
	}
	b := s.decide(now+1200, now+1200, false)
	if b.AllowFor != 0 {
		t.Fatal("late extension")
	}
	c := s.decide(now+3600, now+1200, false)
	if c.Boost || c.Route || c.ChangeChannel != 6 {
		t.Fatal(c)
	}
	if s.decide(now+86400, now+1200, true).AllowFor != 0 {
		t.Fatal("next day")
	}
	if s.decide(now+14*3600, 0, true).Backups != 80000 {
		t.Fatal("night")
	}
	if s.decide(now+8*3600, 0, true).AllowFor != 4*3600 {
		t.Fatal("normal")
	}
	var commands []string
	var radios []bool
	shaped := false
	call := func(bin, in string, args ...string) (string, error) {
		text := strings.Join(args, " ")
		commands = append(commands, bin+" "+text+" "+in)
		switch {
		case text == "qdisc show dev br-lan":
			if shaped {
				return "qdisc htb 72: root", nil
			}
			return "qdisc noqueue 0: root", nil
		case strings.Contains(text, "qdisc add"):
			shaped = true
		case strings.Contains(text, "route show"):
			return "default dev wg_office", nil
		}
		return "", nil
	}
	radio := func(on bool) error { radios = append(radios, on); return nil }
	e := &engine{cfg: s, exec: call, initialAP: true}
	for _, n := range []int64{0, 600, 1800, 3600, 14 * 3600, 86400} {
		if err := e.step(now+n, now+1200, radio); err != nil {
			t.Fatal(err)
		}
	}
	if err := e.close(radio); err != nil {
		t.Fatal(err)
	}
	all := strings.Join(commands, "\n")
	if len(radios) != 2 || radios[0] || !radios[1] || strings.Count(all, "switch_chan") != 1 {
		t.Fatal(radios, all)
	}
	for _, want := range []string{"timeout 25s", "delete table inet mango_work_hours", "classid 72:10 htb rate 50000kbit ceil 100000kbit prio 0", "classid 72:10 htb rate 20000kbit ceil 100000kbit prio 1", "ceil 15000kbit", "ceil 80000kbit", "rule add priority 19017", "rule del priority 19017", "qdisc del dev br-lan", "2437"} {
		if !strings.Contains(all, want) {
			t.Fatal(want, all)
		}
	}
}
func TestReject(t *testing.T) {
	for _, raw := range []string{"{}", `{"classes":{"total":2000}}`, `{"access":{"wan":"br-lan","mac":"02:aa:bb:cc:dd:ee","begin":9,"end":23}}`, `{"workshop":{"begin":9,"end":18,"channel":12,"change":500}}`, `{"workshop":{"begin":9,"end":18,"iface":"wlan0"}}`, `{"route":{"source":"8.8.8.8","table":1000,"work":{"from":1,"until":2}}}`} {
		if _, e := decode(strings.NewReader(raw)); e == nil {
			t.Fatal(raw)
		}
	}
	s, err := decode(strings.NewReader(`{"route":{"source":"192.168.1.2","table":1000,"work":{"from":1,"until":2}}}`))
	if err != nil {
		t.Fatal(err)
	}
	calls := 0
	e := &engine{cfg: s, exec: func(string, string, ...string) (string, error) {
		calls++
		return "19017: from other lookup customer", nil
	}}
	if e.step(1, 0, nil) == nil || calls != 1 || e.routed {
		t.Fatal("unsafe existing rule")
	}
}

func TestWorkshopControl(t *testing.T) {
	dir := t.TempDir()
	remote := filepath.Join(dir, "ap")
	conn, err := net.ListenUnixgram("unixgram", &net.UnixAddr{Name: remote, Net: "unixgram"})
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	for _, test := range []struct {
		on         bool
		cmd, reply string
		ok         bool
	}{
		{false, "DISABLE", "OK\n", true},
		{true, "ENABLE", "FAIL\n", false},
		{true, "ENABLE", "OK\n", true},
	} {
		result := make(chan error, 1)
		go func() { result <- powerAt(test.on, dir, remote) }()
		var buf [16]byte
		if err := conn.SetDeadline(time.Now().Add(time.Second)); err != nil {
			t.Fatal(err)
		}
		n, from, err := conn.ReadFromUnix(buf[:])
		if err != nil || string(buf[:n]) != test.cmd {
			t.Fatal(n, err)
		}
		if _, err := conn.WriteToUnix([]byte(test.reply), from); err != nil {
			t.Fatal(err)
		}
		if err := <-result; (err == nil) != test.ok {
			t.Fatal(test.cmd, err)
		}
		if _, err := os.Stat(from.Name); !os.IsNotExist(err) {
			t.Fatal("leftover local socket", err)
		}
	}
}
func TestWorkshopCallAndRollback(t *testing.T) {
	cfg := schedule{Workshop: &workshop{Begin: 9, End: 18, Channel: 6, Change: 32400, Call: &period{32400, 34200}}}
	var calls []bool
	radio := func(up bool) error { calls = append(calls, up); return nil }
	attempts := 0
	e := &engine{cfg: cfg, initialAP: true, exec: func(bin, in string, args ...string) (string, error) {
		attempts++
		if bin != ubus || strings.Join(args, " ") != `call hostapd.mgshop switch_chan {"freq":2437,"bcn_count":5}` {
			t.Fatal(bin, args)
		}
		return "", invalid
	}}
	for _, ts := range []int64{30500, 32400, 34199} {
		if err := e.step(ts, 0, radio); err != nil || attempts > 0 {
			t.Fatal(err, attempts)
		}
	}
	if err := e.step(34200, 0, radio); err == nil || attempts != 1 || e.changed {
		t.Fatal(err, attempts)
	}
	if len(calls) != 2 || calls[0] || !calls[1] {
		t.Fatal(calls)
	}
	if err := e.step(19*3600, 0, radio); err != nil {
		t.Fatal(err)
	}
	if err := e.close(radio); err != nil || len(calls) != 4 || !calls[3] {
		t.Fatal(err, calls)
	}
}
