package main

import (
	"encoding/json"
	"strings"
	"testing"
)

type fixture struct {
	nowAt     int64
	saved     lease
	key       string
	open      int64
	unhealthy bool
	broken    bool
}

func (s *fixture) now() int64 { return s.nowAt }
func (s *fixture) ready() (string, error) {
	if s.unhealthy {
		return "", failed
	}
	return "eth1", nil
}
func (s *fixture) gate(w string, end int64) error {
	if s.broken && w != "" {
		return failed
	}
	s.open = end
	return nil
}
func (s *fixture) rotate(key string) error { s.key = key; return nil }
func (s *fixture) stage(l lease) error     { s.saved = l; return nil }
func TestReservation(t *testing.T) {
	s := &fixture{nowAt: 100, saved: lease{Revision: "new"}}
	run := func(a string, ts int64) result {
		return s.saved.handle(s, a, request{Revision: s.saved.Revision, Until: ts})
	}
	s.unhealthy = true
	if run("issue", 500).Problem != "setup" || s.open != 0 {
		t.Fatal("unsafe setup")
	}
	s.unhealthy = false
	if run("issue", 90).Problem != "date" || run("issue", maxStay+101).Problem != "date" {
		t.Fatal("duration")
	}
	start := run("issue", 500)
	if start.Problem != "" || s.open != 500 || len(start.Key) != 32 || s.key != start.Key {
		t.Fatal("issue")
	}
	view, _ := json.Marshal(run("stay", 0))
	if strings.Contains(string(view), start.Key) {
		t.Fatal("reissued secret")
	}
	if run("extend", 490).Problem != "date" || run("issue", 520).Problem != "date" {
		t.Fatal("overlap")
	}
	if r := run("extend", 700); r.Key != "" || r.Until != 700 || s.key != start.Key || s.open != 700 {
		t.Fatal("renew")
	}
	if s.saved.handle(s, "checkout", request{Revision: start.Revision}).Problem != "stale" || s.open != 700 {
		t.Fatal("stale action")
	}
	s.nowAt = 501
	run("watch", 0)
	if s.open != 700 {
		t.Fatal("lost extension")
	}
	s.nowAt = 700
	if run("watch", 0).Until != 0 || s.open != 0 || s.key != "" {
		t.Fatal("expired")
	}
	next := run("issue", 900)
	if next.Key == start.Key || next.Key == "" {
		t.Fatal("reused key")
	}
	s.unhealthy = true
	if r := run("checkout", 0); r.Problem != "" || s.open != 0 || s.key != "" {
		t.Fatal("offline checkout")
	}
	s.unhealthy = false
	s.broken = true
	if r := run("issue", 900); r.Problem != "closed" || r.Key != "" || s.key != "" || s.open != 0 {
		t.Fatal("failed gate")
	}
}
func TestIsolation(t *testing.T) {
	bss := "interface=mgstay\nbridge=br-mguest\nap_isolate=1\nwpa=2\nwpa_psk_file=" + psk + "\nwpa_key_mgmt=WPA-PSK\n"
	if !bssOK(bss) {
		t.Fatal("isolated network")
	}
	for _, bad := range []string{"wpa_passphrase=master", "bridge=br-lan", "ap_isolate=0", "wpa=1", "wpa_psk_file=/tmp/shared"} {
		if bssOK(bss + bad) {
			t.Fatal(bad)
		}
	}
	if bssOK("interface=mgstay\nbss=other\n" + strings.SplitN(bss, "\n", 2)[1]) {
		t.Fatal("matched other BSS")
	}
	if _, err := gateRules("lan\n", 180); err == nil {
		t.Fatal("device name")
	}
	if _, err := gateRules("eth0", 0); err == nil {
		t.Fatal("unbounded expiry")
	}
	if batch, err := gateRules("pppoe-wan", 61); err != nil || !strings.Contains(batch, "timeout 61s") {
		t.Fatal(batch)
	}
}
func TestBalance(t *testing.T) {
	for _, input := range []string{"{}", `{"observed":1000}`, `{"observed":1000,"kopecks":3.5}`, `{"observed":1001,"kopecks":100}`, `{"observed":699,"kopecks":0}`} {
		if parseBalance([]byte(input), 1000) != nil {
			t.Fatal(input)
		}
	}
	if b := parseBalance([]byte(`{"observed":1000,"kopecks":-765}`), 1000); b == nil || *b.Kopecks != -765 {
		t.Fatal("valid balance")
	}
}

type failureFixture struct {
	*fixture
	unableToRotate    bool
	unableToConfirm   bool
	openedBeforeStage bool
}

func (s *failureFixture) rotate(key string) error {
	if s.unableToRotate {
		return failed
	}
	return s.fixture.rotate(key)
}

func (s *failureFixture) stage(l lease) error {
	if s.unableToConfirm && !l.Pending && l.Until != 0 {
		return failed
	}
	return s.fixture.stage(l)
}

func (s *failureFixture) gate(w string, end int64) error {
	if w != "" && (s.saved.Until != end || !s.saved.Pending) {
		s.openedBeforeStage = true
	}
	return s.fixture.gate(w, end)
}

func TestFailedCheckoutCannotBeRenewed(t *testing.T) {
	s := &failureFixture{fixture: &fixture{nowAt: 100, saved: lease{Revision: "new"}}}
	start := s.saved.handle(s, "issue", request{Revision: "new", Until: 500})
	s.unableToRotate = true
	if reply := s.saved.handle(s, "checkout", request{Revision: start.Revision}); reply.Problem != "cleanup" || s.open != 0 {
		t.Fatal("incomplete checkout")
	}
	if reply := s.saved.handle(s, "extend", request{Revision: start.Revision, Until: 700}); reply.Problem == "" || s.open != 0 {
		t.Fatal("revoked password reactivated")
	}
	s.unableToRotate = false
	s.saved.handle(s, "watch", request{})
	if s.key != "" || s.open != 0 || s.saved.Until != 0 {
		t.Fatal("cleanup not retried")
	}
}

func TestExtensionIntentAndLostIsolation(t *testing.T) {
	s := &failureFixture{fixture: &fixture{nowAt: 100, saved: lease{Revision: "new"}}}
	start := s.saved.handle(s, "issue", request{Revision: "new", Until: 500})
	renewed := s.saved.handle(s, "extend", request{Revision: start.Revision, Until: 600})
	if renewed.Problem != "" || s.openedBeforeStage {
		t.Fatal("untracked extended gate")
	}
	s.unhealthy = true
	s.saved.handle(s, "watch", request{})
	if s.key != "" || s.open != 0 || s.saved.Until != 0 {
		t.Fatal("unsafe access retained")
	}
}

func TestAmbiguousAccessPoint(t *testing.T) {
	bss := "interface=mgstay\nbridge=br-mguest\nap_isolate=1\nwpa=2\nwpa_psk_file=" + psk + "\nwpa_key_mgmt=WPA-PSK\n"
	if bssOK(bss, bss) || bssOK("interface=home\nwpa_psk_file="+psk, bss) {
		t.Fatal("ambiguous guest configuration on another radio")
	}
	for _, suffix := range []string{"wps_state=2", "bss=mgstay", "bss=home\nwpa_psk_file=" + psk} {
		if bssOK(bss + suffix) {
			t.Fatal("unsafe guest BSS", suffix)
		}
	}
}

func TestInterruptedReservation(t *testing.T) {
	for _, action := range []string{"watch", "extend", "stay"} {
		s := &fixture{nowAt: 100, saved: lease{Revision: "intent", Pending: true, Until: 500, WAN: "eth1"}, open: 500, key: "temporary"}
		r := s.saved.handle(s, action, request{Revision: "intent", Until: 700})
		if s.saved.Pending || s.saved.Revision == "intent" || s.open != 0 || s.key != "" || r.Key != "" || r.Until != 0 {
			t.Fatal("did not recover", action)
		}
	}
}

func TestFailedCommitRevokesAccess(t *testing.T) {
	for _, action := range []string{"issue", "extend"} {
		s := &failureFixture{fixture: &fixture{nowAt: 100, saved: lease{Revision: "new"}}}
		if action == "extend" {
			s.saved.handle(s, "issue", request{Revision: "new", Until: 500})
		}
		s.unableToConfirm = true
		r := s.saved.handle(s, action, request{Revision: s.saved.Revision, Until: 700})
		if r.Problem != "closed" || s.open != 0 || s.key != "" || r.Key != "" || s.saved.Until != 0 {
			t.Fatal("confirmation failure", action)
		}
	}
}

func TestSeparateRooms(t *testing.T) {
	a, b := router{}, router{second: true}
	config := "interface=mgstay\nbridge=br-mguest\nap_isolate=1\nwpa=2\nwpa_psk_file=" + psk + "\nwpa_key_mgmt=WPA-PSK\nmax_num_sta=3\n"
	cfg := config + "bss=mgstay2\nbridge=br-mguest2\nap_isolate=1\nwpa=2\nwpa_psk_file=" + b.keyFile() + "\nwpa_key_mgmt=WPA-PSK\nmax_num_sta=5\n"
	if !a.bssOK(cfg) || !b.bssOK(cfg) || a.capacityOf(cfg) != 3 || b.capacityOf(cfg) != 5 {
		t.Fatal("BSS mixing")
	}
	if b.bssOK(config) || a.bssOK(strings.ReplaceAll(cfg, b.keyFile(), psk)) {
		t.Fatal("shared key")
	}
	if a.root() == b.root() || a.radio() == b.radio() || a.bridge() == b.bridge() {
		t.Fatal("alias")
	}
	revoke, e := b.gateRules("", 0)
	if e != nil || revoke != "flush set inet fw4 mango_wan2\n" {
		t.Fatal(revoke)
	}
	grant, e := a.gateRules("wan", 100)
	if e != nil || strings.Contains(grant, "mango_wan2") {
		t.Fatal(grant)
	}
}
