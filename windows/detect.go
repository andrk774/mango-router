package main

import (
	"bytes"
	"cmp"
	"context"
	"encoding/binary"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/netip"
	"regexp"
	"slices"
	"strings"
	"time"
)

type Detection struct {
	Model   string `json:"model"`
	Version string `json:"version"`
	State   string `json:"state"`
	Message string `json:"message"`
}

type adapter struct {
	index       uint32
	up          bool
	kind        uint32
	description string
	addresses   []netip.Prefix
	gateways    []netip.Addr
}

type lanRoute struct {
	index          uint32
	local, gateway netip.Addr
}

// Some VPN drivers report Ethernet instead of a tunnel interface.
var virtualAdapter = regexp.MustCompile(`(?i)virtual|vmware|hyper-v|vpn|wireguard|wintun|tailscale|zerotier|hamachi|tunnel|loopback|tap[- ]windows`)

func localRoutes(adapters []adapter) []lanRoute {
	own := make(map[netip.Addr]bool)
	for _, a := range adapters {
		for _, p := range a.addresses {
			own[p.Addr()] = true
		}
	}
	const ethernet, wifi = 6, 71 // IF_TYPE_ETHERNET_CSMACD, IF_TYPE_IEEE80211
	var routes []lanRoute
	for _, a := range adapters {
		if !a.up || a.index == 0 || (a.kind != ethernet && a.kind != wifi) || virtualAdapter.MatchString(a.description) {
			continue
		}
		for _, gw := range a.gateways {
			if own[gw] || !gw.Is4() || !gw.IsPrivate() {
				continue
			}
			for _, p := range a.addresses {
				if !p.Contains(gw) || !p.Addr().IsPrivate() || p.Bits() < 8 || p.Bits() > 30 {
					continue
				}
				b := gw.As4()
				mask := uint32(1)<<(32-p.Bits()) - 1
				host := binary.BigEndian.Uint32(b[:]) & mask
				if host != 0 && host != mask {
					routes = append(routes, lanRoute{a.index, p.Addr(), gw})
					break
				}
			}
		}
	}
	slices.SortFunc(routes, func(a, b lanRoute) int {
		if n := a.gateway.Compare(b.gateway); n != 0 {
			return n
		}
		return cmp.Compare(a.index, b.index)
	})
	return slices.CompactFunc(routes, func(a, b lanRoute) bool { return a.gateway == b.gateway })
}

func gateways() []string {
	routes := localRoutes(networkAdapters())
	gws := make([]string, 0, len(routes))
	for _, route := range routes {
		gws = append(gws, route.gateway.String())
	}
	return gws
}

const initPath = "/cgi-bin/luci/api/xqsystem/init_info"
const initLimit = 64 << 10

func detect(ctx context.Context, gateway string) Detection {
	// Verify membership again in case the user has switched networks.
	return detectOn(ctx, gateway, localRoutes(networkAdapters()), nil)
}

func detectOn(ctx context.Context, gateway string, routes []lanRoute, transport http.RoundTripper) Detection {
	i := slices.IndexFunc(routes, func(r lanRoute) bool { return r.gateway.String() == gateway })
	if i < 0 {
		return Detection{State: "offline", Message: "Шлюз недоступен. Проверьте подключение к роутеру и обновите список."}
	}
	if transport == nil {
		dialer := net.Dialer{LocalAddr: &net.TCPAddr{IP: routes[i].local.AsSlice()}, Control: linkOnly}
		transport = &http.Transport{
			DialContext:            dialer.DialContext, // no proxy, including HTTP_PROXY
			DisableCompression:     true,
			DisableKeepAlives:      true,
			MaxResponseHeaderBytes: 16 << 10,
		}
	}
	client := http.Client{
		Transport:     transport,
		Timeout:       4 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://"+gateway+initPath, nil)
	if err != nil {
		return unknownRouter()
	}
	req.Header.Set("Accept", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		return Detection{State: "offline", Message: "Шлюз не ответил. Проверьте подключение к роутеру и повторите проверку."}
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK || resp.ContentLength > initLimit {
		return unknownRouter()
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, initLimit+1))
	if err != nil || len(data) > initLimit {
		return unknownRouter()
	}
	return parseInitInfo(data)
}

func unknownRouter() Detection {
	return Detection{State: "unknown", Message: "Не удалось определить модель по ответу шлюза. Сверьте маркировку роутера и версию в его панели управления."}
}

var firmwareVersion = regexp.MustCompile(`^[0-9]{1,5}(\.[0-9]{1,5}){2,3}$`)

const be7000 = "Xiaomi BE7000 (RC06)"

func parseInitInfo(data []byte) Detection {
	// Ignore private fields such as device ID and SSID. Reject ambiguous
	// duplicate keys instead of letting a second value override the first.
	if !json.Valid(data) {
		return unknownRouter()
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	if start, err := dec.Token(); err != nil || start != json.Delim('{') {
		return unknownRouter()
	}
	fields := make(map[string]json.RawMessage)
	for dec.More() {
		key, err := dec.Token()
		if err != nil {
			return unknownRouter()
		}
		var raw json.RawMessage
		if dec.Decode(&raw) != nil {
			return unknownRouter()
		}
		switch k := strings.ToLower(key.(string)); k {
		case "code", "hardware", "romversion":
			if fields[k] != nil {
				return unknownRouter()
			}
			fields[k] = raw
		}
	}
	if string(fields["code"]) != "0" {
		return unknownRouter()
	}
	var hardware, version string
	if json.Unmarshal(fields["hardware"], &hardware) != nil || hardware == "" {
		return unknownRouter()
	}
	if !strings.EqualFold(hardware, "RC06") {
		return Detection{State: "different", Message: "Код модели не совпадает с RC06. Этот комплект предназначен только для Xiaomi BE7000."}
	}
	if json.Unmarshal(fields["romversion"], &version) != nil || !firmwareVersion.MatchString(version) {
		return Detection{Model: be7000, State: "incomplete", Message: "Обнаружен RC06. Проверьте версию прошивки в панели Xiaomi."}
	}
	return Detection{Model: be7000, Version: version, State: "stock", Message: "Панель Xiaomi сообщила модель и версию прошивки. Сверьте код RC06 с маркировкой на корпусе."}
}
