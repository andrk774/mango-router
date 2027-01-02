package main

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestTransitions(t *testing.T) {
	m := Sample{At: 1, Boot: "a", RSSI: -75, Drops: 1000}
	var prev *Sample
	weak := false
	step := func(expected string, flag bool) {
		t.Helper()
		events, next := detect(prev, m, weak)
		got := ""
		for _, v := range events {
			got += fmt.Sprintf("%s:%d ", v.Kind, v.Count)
		}
		if strings.TrimSpace(got) != expected || next != flag {
			t.Fatalf("want %s %t, got %q %t", expected, flag, got, next)
		}
		copy := m
		prev = &copy
		weak = next
	}
	step("first:0 weak:0", true)
	m.RSSI = 0
	step("", true)
	m.RSSI = -69
	step("", true)
	m.RSSI = -68
	m.Drops += 3
	step("drops:3 recovered:0", false)
	m.RSSI = -74
	m.Drops = 1
	step("", false)
	m.RSSI = -75
	step("weak:0", true)
	m.RSSI = -56
	m.Boot = "b"
	m.Drops = 4
	step("boot:0", false)
}
func TestHTTPAndReplay(t *testing.T) {
	now := time.Now().Unix()
	key := bytes.Repeat([]byte{0x2f}, 32)
	service := newGuard(true, time.Unix(now-180, 0))
	s := httptest.NewServer(service.receiver("guard1", key))
	defer s.Close()
	makePacket := func(ts int64, seq int) string {
		return fmt.Sprintf(`{"v":1,"id":"guard1","ts":%d,"boot":"aaaa123456789abc","seq":%d,"rssi":-60,"ch":36,"drops":0,"uptime":100}`, ts, seq)
	}
	sign := func(input string) string {
		h := hmac.New(sha256.New, key)
		io.WriteString(h, input)
		return hex.EncodeToString(h.Sum(nil))
	}
	send := func(input string, code int, valid bool) {
		t.Helper()
		r, e := http.NewRequest("POST", s.URL+"/v1/guard", strings.NewReader(input))
		if e != nil {
			t.Fatal(e)
		}
		sig := sign(input)
		if !valid {
			sig = "incorrect"
		}
		r.Header.Set("X-Mango-Signature", sig)
		res, e := s.Client().Do(r)
		if e != nil {
			t.Fatal(e)
		}
		defer res.Body.Close()
		b, _ := io.ReadAll(res.Body)
		if res.StatusCode != code {
			t.Fatalf("expected HTTP %d, got %d", code, res.StatusCode)
		}
		if code == 200 && (res.ContentLength != 64 || string(b) != sign("ok:"+sig)) {
			t.Fatal("invalid acknowledgement")
		}
	}
	p := makePacket(now, 1)
	send(p, 401, false)
	send(strings.Repeat("x", 513), 413, true)
	for _, bad := range []string{p + "{}", p[:len(p)-1] + ",\"v\":1}", strings.Replace(p, "guard1", "guard2", 1), strings.Replace(p, "-60", "null", 1), strings.Replace(p, "-60", "1", 1), strings.Replace(p, "36,", "333,", 1), strings.Replace(p, "aaaa", "AAAA", 1), makePacket(now, 0)} {
		send(bad, 400, true)
	}
	send(makePacket(now-181, 1), 409, true)
	send(makePacket(now+300, 1), 409, true)
	send(p, 200, true)
	send(p, 409, true)
	send(makePacket(now, 3), 200, true)
	send(makePacket(now, 2), 409, true)
	send(strings.Replace(p, "aaaa", "bbbb", 1), 200, true)
	send(makePacket(now, 4), 409, true)
}
func TestOfflineRecoveryAndBoundedJournal(t *testing.T) {
	g := newGuard(false, time.Unix(90, 0))
	m := Sample{Seq: 1, Boot: "a", RSSI: -50}
	g.accept(m, 100, time.Unix(100, 0))
	g.tick(time.Unix(205, 0))
	if !g.snapshot().Online {
		t.Fatal("too early")
	}
	g.tick(time.Unix(206, 0))
	g.tick(time.Unix(207, 0))
	s := g.snapshot()
	if s.Online || len(s.Events) != 2 || s.Events[0].Kind != "offline" {
		t.Fatal(s)
	}
	m.Seq++
	g.accept(m, 208, time.Unix(208, 0))
	s = g.snapshot()
	if !s.Online || s.Events[0].Kind != "online" {
		t.Fatal(s)
	}
	for i := 0; i < 100; i++ {
		m.Seq++
		m.Drops++
		g.accept(m, 209, time.Unix(209, 0))
	}
	if len(g.snapshot().Events) != 50 || len(s.Events) != 3 || g.alerts(true) {
		t.Fatal("journal/disabled Telegram")
	}
}
func TestConfigAndLAN(t *testing.T) {
	file := filepath.Join(t.TempDir(), "cfg")
	c := config{ID: "guard1", Key: strings.Repeat("b1", 32)}
	if !writeConfig(file, c) {
		t.Fatal("config not written")
	}
	if got, ok := readConfig(file); !ok || got != c {
		t.Fatal("private config rejected")
	}
	os.Chmod(file, 0644)
	if _, ok := readConfig(file); ok {
		t.Fatal("insecure permissions")
	}
	c.Owner = 1234
	if writeConfig(file, c) {
		t.Fatal("owner without a bot")
	}
	c.Token = "12345:" + strings.Repeat("a", 30)
	if !c.valid() {
		t.Fatal("valid format")
	}
	for _, sample := range []struct {
		ip     string
		up, ok bool
	}{{"10.1.2.1", true, true}, {"192.168.5.1", false, false}, {"0.0.0.0", true, false}, {"203.0.113.1", true, false}, {"127.0.0.1", true, false}, {"::1", true, false}} {
		var l lan
		e := json.Unmarshal([]byte(fmt.Sprintf(`{"up":%t,"l3_device":"br-lan","ipv4-address":[{"address":"%s"}]}`, sample.up, sample.ip)), &l)
		if e != nil || (l.address() != "") != sample.ok {
			t.Fatal(sample.ip)
		}
	}
}
func TestRPC(t *testing.T) {
	d, e := os.MkdirTemp("", "mgr")
	if e != nil {
		t.Fatal(e)
	}
	defer os.RemoveAll(d)
	addr := filepath.Join(d, "s")
	g := newGuard(true, time.Now())
	l, e := g.ipc(addr)
	if e != nil {
		t.Fatal(e)
	}
	defer l.Close()
	change := func(input string) bool {
		return strings.Contains(call("alerts", strings.NewReader(input), addr), `"ok":true`)
	}
	if change(`{}`) || change(`{"enabled":"false"}`) || !change(`{"enabled":false,"ubus_rpc_session":"hidden"}`) {
		t.Fatal("bad arguments")
	}
	result := call("status", nil, addr)
	if strings.Contains(result, "hidden") || !strings.Contains(result, `"paused":true`) {
		t.Fatal(result)
	}
	if !change(`{"enabled":true}`) || !g.snapshot().Alerts {
		t.Fatal("resume")
	}
}
func TestConcurrentStatus(t *testing.T) {
	g := newGuard(true, time.Unix(1, 0))
	var wg sync.WaitGroup
	for k := 0; k < 5; k++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for n := uint32(1); n < 300; n++ {
				g.accept(Sample{Boot: "same", Seq: n, RSSI: -70, Drops: n}, 100, time.Unix(100, 0))
				g.alerts(n%2 == 1)
				json.Marshal(g.snapshot())
			}
		}()
	}
	wg.Wait()
	if g.snapshot().Last.Seq != 299 {
		t.Fatal("out of order")
	}
}
