package main

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
)

func fixture() probe {
	files := fstest.MapFS{}
	for k, v := range map[string]string{
		"etc/config/xiaoqiang": "config version 'version'\n option HARDWARE 'RC06'\n option ROM '1.1.22'\n",
		"proc/uptime":          "987.20 2345.20",
		"proc/loadavg":         "0.25 0.18 0.13 1/132 658",
		"proc/meminfo":         "MemTotal: 1000 kB\nMemAvailable: 400 kB\n",
		"proc/net/route":       "Iface Destination Gateway Flags RefCnt Use Metric Mask\neth1 00000000 0123400 0003 0 0 20 00000000\nwan0 00000000 123 0003 0 0 5 00000000\nlo 00000000 123 0003 0 0 0 00000000\n",
		"proc/net/dev":         "Inter-| Receive | Transmit\neth1: 392 0 0 0 0 0 0 0 492 0 0 0 0 0 0 0\nwan0: 4294967300 0 0 0 0 0 0 0 859 0 0 0 0 0 0 0\n",
		"tmp/dhcp.leases":      "0 02:aa:bb:cc:00:01 192.168.1.2 Test-PC *\n9 02:aa:bb:cc:00:02 192.168.1.3 old *\n0 invalid 8.3.2 aa\n",
	} {
		files[k] = &fstest.MapFile{Data: []byte(v)}
	}
	return probe{files, "arm64"}
}
func TestCheck(t *testing.T) {
	p := fixture()
	v, e := p.check()
	if v != "1.1.22" || e != nil {
		t.Fatal(v, e)
	}
	s, e := p.snapshot(v)
	if e != nil || s.Used != 600*1024 || s.Total != 1000*1024 || s.Load != .25 || s.Uptime != 987.2 || s.WAN.Name != "wan0" || *s.WAN.RX != 4294967300 || *s.WAN.TX != 859 || len(s.Devices) != 1 || s.Devices[0].Name != "Test-PC" {
		t.Fatal(s, e)
	}
}
func TestFailClosed(t *testing.T) {
	for _, test := range [][2]string{
		{"arch", "amd64"}, {"etc/config/xiaoqiang", "option HARDWARE 'RC06X'\noption ROM '1.0.0'"},
		{"etc/config/xiaoqiang", "option HARDWARE 'RC06'"}, {"etc/config/xiaoqiang", ""},
		{"proc/xiaoqiang/model", "R3600"}, {"proc/uptime", "NaN"}, {"proc/meminfo", "MemTotal: 100 kB\nMemAvailable: 500 kB"},
		{"proc/loadavg", "-6.00"}, {"proc/net/dev", "Receive \nwan0: test"}, {"proc/net/route", ""}, {"proc/net/dev", strings.Repeat("A", 262145)},
	} {
		p := fixture()
		if test[0] == "arch" {
			p.arch = test[1]
		} else {
			p.files.(fstest.MapFS)[test[0]] = &fstest.MapFile{Data: []byte(test[1])}
		}
		if _, e := p.check(); e == nil {
			t.Errorf("accepted invalid input %s", test[0])
		}
	}
}
func TestMissingOptionalTelemetry(t *testing.T) {
	p := fixture()
	delete(p.files.(fstest.MapFS), "tmp/dhcp.leases")
	p.files.(fstest.MapFS)["proc/net/route"].Data = []byte("Iface Destination Gateway\n")
	s, e := p.snapshot("1.1.1")
	if e != nil || s.WAN.Up != nil || s.WAN.RX != nil || s.Devices != nil {
		t.Fatal(s, e)
	}
}
func TestHTTP(t *testing.T) {
	p := fixture()
	h := handler(p, "1.1.22", "test-only")
	for _, tc := range []struct {
		method, path, token, host, origin string
		code                              int
	}{
		{"GET", "/api/status", "", address, "", 401}, {"GET", "/api/status", "wrong", address, "", 401},
		{"POST", "/api/status", "test-only", address, "", 405}, {"GET", "/api/status", "test-only", "other", "", 403},
		{"GET", "/api/status", "test-only", address, "http://example.org", 403},
		{"GET", "/api/status", "test-only", address, "http://" + address, 200},
		{"GET", "/platform.json", "", address, "", 200}, {"GET", "/", "", address, "", 200},
		{"GET", "/app.js", "", address, "", 200}, {"GET", "/../etc/passwd", "", address, "", 404},
		{"GET", "/api/write", "test-only", address, "", 404},
	} {
		req := httptest.NewRequest(tc.method, "http://"+tc.host+tc.path, nil)
		req.Header.Set("Authorization", "Bearer "+tc.token)
		req.Header.Set("Origin", tc.origin)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != tc.code || rec.Header().Get("Cache-Control") != "no-store" || rec.Header().Get("Access-Control-Allow-Origin") != "" {
			t.Fatalf("%+v -> %d", tc, rec.Code)
		}
		if tc.path == "/api/status" && tc.code == 200 {
			var s status
			if json.Unmarshal(rec.Body.Bytes(), &s) != nil || s.Model != "Xiaomi BE7000" || s.WAN.Name != "wan0" {
				t.Fatal("invalid status")
			}
		} else if strings.Contains(rec.Body.String(), "Test-PC") {
			t.Fatal("data leak")
		}
		if tc.path == "/platform.json" && !strings.Contains(rec.Body.String(), `"platform":"stock"`) {
			t.Fatal("wrong UI mode")
		}
	}
}

func TestRouteMetricsAndNeighborProof(t *testing.T) {
	p := fixture()
	fs := p.files.(fstest.MapFS)
	fs["proc/net/arp"] = &fstest.MapFile{Data: []byte("192.168.1.2 0x1 0x2 02:aa:bb:cc:00:01 * br-lan\n")}
	fs["proc/self/status"] = &fstest.MapFile{Data: []byte("VmHWM: 434 kB\n")}
	s, e := p.snapshot("1.1.22")
	if e != nil || len(s.Routes) != 2 || s.Routes[1].Metric != 5 || s.Peak != 434*1024 || s.Devices[0].Network != "br-lan" {
		t.Fatal(e, s)
	}
	fs["proc/net/arp"] = &fstest.MapFile{Data: []byte("192.168.1.2 0x1 0x2 02:aa:bb:cc:00:02 * br-lan\n")}
	s, e = p.snapshot("1.1.22")
	if e != nil || s.Devices[0].Network != "" {
		t.Fatal("ARP mismatch", e)
	}
}
func TestROMVariants(t *testing.T) {
	for _, sample := range []struct {
		text  string
		valid bool
	}{
		{"HARDWARE=RC06\nROM_VERSION=2.1.45\n", true},
		{"HARDWARE='RC06'\nCHANGED_KEY=1.2.3\n", false},
		{"HARDWARE=OTHER\nROM=1.2.3\n", false},
	} {
		p := fixture()
		p.files.(fstest.MapFS)["etc/config/xiaoqiang"] = &fstest.MapFile{Data: []byte(sample.text)}
		_, e := p.check()
		if (e == nil) != sample.valid {
			t.Fatal(sample, e)
		}
	}
}

func TestMandatoryFields(t *testing.T) {
	for _, test := range [][3]string{{"proc/net/route", "Metric", "Metric"}, {"proc/net/dev", "Receive", "Receive"}, {"proc/net/dev", "Transmit", "Transmit"}, {"proc/meminfo", "MemAvailable", "MemAvailable"}, {"proc/meminfo", "MemTotal", "MemTotal"}, {"proc/uptime", "987.20", "uptime"}} {
		probe := fixture()
		file := probe.files.(fstest.MapFS)[test[0]]
		file.Data = []byte(strings.ReplaceAll(string(file.Data), test[1], "unknown"))
		_, err := probe.check()
		if err == nil || !strings.Contains(err.Error(), test[2]) {
			t.Errorf("%s expected, got %v", test[2], err)
		}
	}
}
