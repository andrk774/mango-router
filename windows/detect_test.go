package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/netip"
	"slices"
	"strings"
	"testing"
)

func TestLocalRoutes(t *testing.T) {
	addr := netip.MustParseAddr
	lan := func(index uint32, local string, gateways ...string) adapter {
		a := adapter{index: index, kind: 6, up: true, addresses: []netip.Prefix{netip.MustParsePrefix(local)}}
		for _, gateway := range gateways {
			a.gateways = append(a.gateways, addr(gateway))
		}
		return a
	}
	ethernet := lan(2, "192.168.31.22/24",
		"192.168.31.1", "192.168.31.1", "192.168.31.0", "192.168.31.255",
		"192.168.31.22", "192.168.31.23", "192.168.32.1", "0.0.0.0", "fd00::1")
	wifi := lan(1, "10.0.1.9/23", "10.0.0.0", "10.0.0.1", "10.0.1.255")
	wifi.kind = 71
	down := lan(3, "172.16.0.2/24", "172.16.0.1")
	down.up = false
	vpn := lan(4, "10.2.3.4/24", "10.2.3.1")
	vpn.description = "TAP-Windows Adapter V9"
	tunnel := lan(5, "10.20.0.2/24", "10.20.0.1")
	tunnel.kind = 131
	adapters := []adapter{
		ethernet, wifi, down, vpn, tunnel,
		lan(6, "192.168.31.23/24", "192.168.31.1"),
		lan(7, "203.0.113.2/24", "203.0.113.1"),
		lan(8, "169.254.1.2/24", "169.254.1.1"),
		lan(9, "192.168.1.8/31", "192.168.1.9"),
		lan(10, "172.18.1.6/30", "172.18.1.4", "172.18.1.5", "172.18.1.7"),
	}
	want := []lanRoute{
		{1, addr("10.0.1.9"), addr("10.0.0.1")},
		{10, addr("172.18.1.6"), addr("172.18.1.5")},
		{2, addr("192.168.31.22"), addr("192.168.31.1")},
	}
	for range 2 {
		if got := localRoutes(adapters); !slices.Equal(got, want) {
			t.Fatalf("got %v, want %v", got, want)
		}
		slices.Reverse(adapters)
	}
}

func TestParseInitInfo(t *testing.T) {
	for _, tt := range []struct{ body, state, version string }{
		{`{"code":0,"hardware":"RC06","romversion":"1.1.41","ssid":"PRIVATE","id":"PRIVATE","data":{"hardware":"R3600"}}`, "stock", "1.1.41"},
		{`{"hardware":"rc06","romVersion":"2.1.45","code":0}`, "stock", "2.1.45"},
		{`{"code":0,"hardware":"RC06"}`, "incomplete", ""},
		{`{"code":0,"hardware":"RC06","romversion":"1.1.41 PRIVATE"}`, "incomplete", ""},
		{`{"code":0,"hardware":"RC06","romversion":"1.1"}`, "incomplete", ""},
		{`{"code":0,"hardware":"RC06","romversion":1}`, "incomplete", ""},
		{`{"code":0,"hardware":"R3600","romversion":"1.1.41"}`, "different", ""},
		{`{"code":0,"hardware":"RC06X","romversion":"1.1.41"}`, "different", ""},
		{`{"code":0,"model":"RC06","romversion":"1.1.41"}`, "unknown", ""},
		{`{"code":0,"hardware":"R3600","Hardware":"RC06","romversion":"1.1.41"}`, "unknown", ""},
		{`{"code":0,"hardware":"RC06","romversion":"1.1.41","romversion":"2.1.41"}`, "unknown", ""},
		{`{"code":1,"hardware":"RC06","romversion":"1.1.41"}`, "unknown", ""},
		{`{"code":null,"hardware":"RC06","romversion":"1.1.41"}`, "unknown", ""},
		{`{"hardware":"RC06","romversion":"1.1.41"}`, "unknown", ""},
		{`{"code":0,"hardware":"RC06","romversion":"1.1.41"}{}`, "unknown", ""},
		{`{"code":0,"hardware":"RC06","romversion":"1.1.41"`, "unknown", ""},
		{`<html>PRIVATE</html>`, "unknown", ""},
	} {
		got := parseInitInfo([]byte(tt.body))
		wantModel := ""
		if tt.state == "stock" || tt.state == "incomplete" {
			wantModel = "Xiaomi BE7000 (RC06)"
		}
		if got.State != tt.state || got.Model != wantModel || got.Version != tt.version || got.Message == "" {
			t.Errorf("%s -> %+v, want %s / %s", tt.body, got, tt.state, tt.version)
		}
		if data, err := json.Marshal(got); err != nil || strings.Contains(string(data), "PRIVATE") {
			t.Errorf("invalid or sensitive output %q", data)
		}
	}
}

type mockGateway func(*http.Request) (*http.Response, error)

func (m mockGateway) RoundTrip(r *http.Request) (*http.Response, error) { return m(r) }

func TestGatewayRequest(t *testing.T) {
	const gateway = "192.168.31.1"
	const body = `{"code":0,"hardware":"RC06","romversion":"1.1.41"}`
	routes := []lanRoute{{1, netip.MustParseAddr("192.168.31.4"), netip.MustParseAddr(gateway)}}
	for _, tt := range []struct {
		status         int
		content, state string
	}{
		{200, body, "stock"}, {302, body, "unknown"}, {403, body, "unknown"},
		{200, body + strings.Repeat(" ", initLimit), "unknown"}, {0, "", "offline"},
	} {
		calls := 0
		mock := mockGateway(func(req *http.Request) (*http.Response, error) {
			calls++
			if req.Method != "GET" || req.URL.String() != "http://192.168.31.1/cgi-bin/luci/api/xqsystem/init_info" ||
				req.Header.Get("Cookie") != "" || req.Header.Get("Authorization") != "" || req.Body != nil {
				t.Fatalf("unexpected request %v", req)
			}
			if tt.status == 0 {
				return nil, errors.New("PRIVATE")
			}
			h := http.Header{"Location": {"https://example.invalid/"}, "Set-Cookie": {"id=PRIVATE"}}
			return &http.Response{StatusCode: tt.status, Header: h, Body: io.NopCloser(strings.NewReader(tt.content)), ContentLength: -1}, nil
		})
		got := detectOn(context.Background(), gateway, routes, mock)
		if calls != 1 || got.State != tt.state || strings.Contains(got.Message, "PRIVATE") {
			t.Errorf("status %d: %d requests, got %+v, want %s", tt.status, calls, got, tt.state)
		}
	}
	fail := mockGateway(func(req *http.Request) (*http.Response, error) {
		t.Fatalf("unexpected request %v", req.URL)
		return nil, nil
	})
	for _, g := range []string{"", "127.0.0.1", "localhost", "192.168.31.2", "192.168.31.1:80", "192.168.31.1@evil.invalid", "8.8.8.8", "::1"} {
		if got := detectOn(context.Background(), g, routes, fail); got.State != "offline" {
			t.Errorf("%q: %+v", g, got)
		}
	}
}
