package main

import (
	"errors"
	"fmt"
	"io"
	"io/fs"
	"math"
	"net"
	"regexp"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"time"
)

type probe struct {
	files fs.FS
	arch  string
}

func (p probe) read(path string) string {
	f, e := p.files.Open(path)
	if e != nil {
		return ""
	}
	defer f.Close()
	b, e := io.ReadAll(io.LimitReader(f, 262145))
	if e != nil || len(b) > 262144 {
		return ""
	}
	return strings.TrimSpace(string(b))
}

var hardware = regexp.MustCompile(`(?mi)^\s*(?:option\s+)?['"]?HARDWARE['"]?[\t =]+['"]?([a-z0-9_-]+)['"]?\s*$`)
var rom = regexp.MustCompile(`(?mi)^\s*(?:option\s+)?['"]?(?:ROM|ROM_VERSION)['"]?[\t =]+['"]?([0-9]+(?:\.[0-9]+){2,3}(?:[-_][a-z0-9.-]+)?)['"]?\s*$`)
var model = regexp.MustCompile(`(?i)^(?:(?:xiaomi(?:[ ,_-]+router)?)[ ,_-]+)?(?:RC06|BE7000)$`)

func (p probe) check() (string, error) {
	if p.arch != "arm64" {
		return "", errors.New("нужен Linux ARM64")
	}
	conf := p.read("etc/config/xiaoqiang") + "\n" + p.read("etc/rom_version")
	found := false
	for _, v := range hardware.FindAllStringSubmatch(conf, -1) {
		if !strings.EqualFold(v[1], "RC06") {
			return "", errors.New("обнаружена другая модель Xiaomi")
		}
		found = true
	}
	name := strings.Trim(p.read("proc/xiaoqiang/model"), "\x00 ")
	if name != "" && !model.MatchString(name) {
		return "", errors.New("модель в /proc/xiaoqiang/model не подтверждена")
	}
	if !found && !model.MatchString(name) {
		return "", errors.New("нет идентификатора RC06")
	}
	version := rom.FindStringSubmatch(conf)
	if len(version) < 2 {
		return "", errors.New("не удалось определить версию штатной прошивки")
	}
	if _, err := p.snapshot(version[1]); err != nil {
		return "", err
	}
	return version[1], nil
}

type device struct {
	Network string `json:"network,omitempty"`
	Name    string `json:"name"`
	IP      string `json:"ip"`
	MAC     string `json:"mac"`
}
type link struct {
	Name string  `json:"name,omitempty"`
	Up   *bool   `json:"up,omitempty"`
	RX   *uint64 `json:"rx,omitempty"`
	TX   *uint64 `json:"tx,omitempty"`
}
type route struct {
	Name   string `json:"name"`
	Metric uint64 `json:"metric"`
}
type status struct {
	At     int64            `json:"atNs,string"`
	Stages map[string]int64 `json:"stagesUs,omitempty"`
	Cores  int              `json:"cores"`
	ReadMs int64            `json:"readMs"`

	Routes  []route  `json:"routes,omitempty"`
	Peak    uint64   `json:"agentPeak,omitempty"`
	Model   string   `json:"model"`
	OS      string   `json:"os"`
	Uptime  float64  `json:"uptime"`
	Total   uint64   `json:"ramTotal"`
	Used    uint64   `json:"ramUsed"`
	Load    float64  `json:"load"`
	WAN     link     `json:"wan"`
	Devices []device `json:"devices"`
}

func number(text string) float64 {
	fields := strings.Fields(text)
	if len(fields) > 0 {
		n, e := strconv.ParseFloat(fields[0], 64)
		if e == nil && n >= 0 && !math.IsInf(n, 0) {
			return n
		}
	}
	return -1
}
func (p probe) snapshot(version string) (status, error) {
	start := time.Now()
	for range 3 {
		routes := p.read("proc/net/route")
		s, e := p.fromRoute(version, routes)
		if routes == p.read("proc/net/route") {
			s.ReadMs = time.Since(start).Milliseconds()
			return s, e
		}
	}
	return status{}, errors.New("маршрут изменился во время чтения, повторите запрос")
}
func memoryBytes(f []string) (uint64, bool) {
	if len(f) != 3 {
		return 0, false
	}
	n, e := strconv.ParseUint(f[1], 10, 48)
	if e != nil {
		return 0, false
	}
	switch f[2] {
	case "kB", "KiB":
		return n * 1024, true
	case "B", "bytes":
		return n, true
	}
	return 0, false
}
func (p probe) fromRoute(version, routes string) (status, error) {
	s := status{Cores: runtime.NumCPU(), Model: "Xiaomi BE7000", OS: "Xiaomi " + version + " · RC06", Uptime: number(p.read("proc/uptime")), Load: number(p.read("proc/loadavg"))}
	mem := map[string]uint64{}
	for _, l := range strings.Split(p.read("proc/meminfo"), "\n") {
		f := strings.Fields(l)
		if n, ok := memoryBytes(f); ok {
			if _, seen := mem[f[0]]; seen {
				return s, errors.New("/proc/meminfo · повтор поля")
			}
			mem[f[0]] = n
		}
	}
	s.Total = mem["MemTotal:"]
	available, ok := mem["MemAvailable:"]
	switch {
	case s.Total == 0:
		return s, errors.New("/proc/meminfo · отсутствует MemTotal в байтах или КиБ")
	case !ok:
		return s, errors.New("/proc/meminfo · отсутствует MemAvailable в байтах или КиБ")
	case available > s.Total:
		return s, errors.New("/proc/meminfo · MemAvailable больше MemTotal")
	case s.Uptime < 0:
		return s, errors.New("/proc/uptime · отсутствует время работы")
	case s.Load < 0:
		return s, errors.New("/proc/loadavg · отсутствует нагрузка")
	}
	s.Used = s.Total - available
	traffic := p.read("proc/net/dev")
	header, body, _ := strings.Cut(routes, "\n")
	routeKeys := strings.Fields(header)
	expected := strings.Fields("Iface Destination Gateway Flags RefCnt Use Metric Mask")
	for i, name := range expected {
		if i >= len(routeKeys) && i >= 3 && strings.TrimSpace(body) == "" {
			break
		}
		if i >= len(routeKeys) || routeKeys[i] != name {
			return s, fmt.Errorf("/proc/net/route · проверьте столбец %s", name)
		}
	}
	for _, field := range []string{"Receive", "Transmit"} {
		if !strings.Contains(traffic, field) {
			return s, fmt.Errorf("/proc/net/dev · отсутствует %s", field)
		}
	}
	best := uint64(math.MaxUint64)
	for _, l := range strings.Split(routes, "\n") {
		f := strings.Fields(l)
		if len(f) < 8 || f[1] != "00000000" || f[7] != "00000000" || f[0] == "lo" {
			continue
		}
		flags, ef := strconv.ParseUint(f[3], 16, 32)
		metric, em := strconv.ParseUint(f[6], 10, 32)
		if em == nil && ef == nil && flags&1 != 0 && flags&0x200 == 0 {
			s.Routes = append(s.Routes, route{f[0], metric})
			if metric >= best {
				continue
			}
			best = metric
			s.WAN.Name = f[0]
		}
	}
	sort.Slice(s.Routes, func(i, j int) bool {
		a, b := s.Routes[i], s.Routes[j]
		if a.Name == b.Name {
			return a.Metric < b.Metric
		}
		return a.Name < b.Name
	})
	for _, r := range s.Routes {
		if r.Metric == best && s.WAN.Name != r.Name {
			s.WAN = link{}
			break
		}
	}
	if s.WAN.Name != "" {
		for _, l := range strings.Split(traffic, "\n") {
			name, rest, _ := strings.Cut(l, ":")
			f := strings.Fields(rest)
			if strings.TrimSpace(name) != s.WAN.Name || len(f) < 16 {
				continue
			}
			rx, er := strconv.ParseUint(f[0], 10, 64)
			tx, et := strconv.ParseUint(f[8], 10, 64)
			if er != nil {
				return s, errors.New("/proc/net/dev · неверный счётчик Receive bytes")
			}
			if et != nil {
				return s, errors.New("/proc/net/dev · неверный счётчик Transmit bytes")
			}
			if er == nil && et == nil {
				up := true
				s.WAN = link{s.WAN.Name, &up, &rx, &tx}
			}
		}
		if s.WAN.RX == nil {
			return s, fmt.Errorf("счётчики маршрута IPv4 недоступны")
		}
	}
	for _, l := range strings.Split(p.read("proc/self/status"), "\n") {
		if strings.HasPrefix(l, "VmHWM:") {
			if n, ok := memoryBytes(strings.Fields(l)); ok {
				s.Peak = n
			}
		}
	}
	neighbors := map[string]string{}
	for _, l := range strings.Split(p.read("proc/net/arp"), "\n") {
		f := strings.Fields(l)
		if len(f) != 6 {
			continue
		}
		flags, e := strconv.ParseUint(f[2], 0, 32)
		if e == nil && flags&2 != 0 {
			key := f[0] + " " + strings.ToUpper(f[3])
			if old, exists := neighbors[key]; exists && old != f[5] {
				neighbors[key] = ""
			} else {
				neighbors[key] = f[5]
			}
		}
	}
	for _, l := range strings.Split(p.read("tmp/dhcp.leases"), "\n") {
		f := strings.Fields(l)
		if len(f) < 4 {
			continue
		}
		expires, e := strconv.ParseInt(f[0], 10, 64)
		mac, err := net.ParseMAC(f[1])
		ip := net.ParseIP(f[2])
		if err != nil || len(mac) != 6 || ip.To4() == nil || e != nil || (expires != 0 && expires <= time.Now().Unix()) {
			continue
		}
		name := f[3]
		if name == "*" {
			name = "Без имени"
		}
		s.Devices = append(s.Devices, device{Name: name, IP: ip.String(), MAC: strings.ToUpper(mac.String()), Network: neighbors[ip.String()+" "+strings.ToUpper(mac.String())]})
	}
	sort.Slice(s.Devices, func(i, j int) bool {
		a, b := s.Devices[i], s.Devices[j]
		if a.MAC == b.MAC {
			return a.IP < b.IP
		}
		return a.MAC < b.MAC
	})
	return s, nil
}
