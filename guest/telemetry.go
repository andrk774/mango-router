// Passive AX3600 observations. No caller-supplied paths, commands, peer keys
// or configuration values are accepted by the telemetry method.
package main

import (
	"context"
	"encoding/json"
	"net"
	"os"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"time"
)

type neighbor struct {
	MAC string `json:"mac"`
	IP  string `json:"ip"`
}
type wire struct {
	Port  string `json:"port"`
	Speed int    `json:"speed,omitempty"`
}
type station struct {
	MAC    string            `json:"mac"`
	AP     string            `json:"ap"`
	Stats  map[string]uint64 `json:"stats"`
	Signal *int              `json:"signal,omitempty"`
	SAE    *bool             `json:"sae,omitempty"`
	PMF    *bool             `json:"pmf,omitempty"`
}
type channel struct {
	AP        string            `json:"ap"`
	Stats     map[string]uint64 `json:"stats"`
	Listening bool              `json:"listening,omitempty"`
}
type tunnel struct {
	Name      string   `json:"name"`
	Up        bool     `json:"up"`
	RX        *uint64  `json:"rx"`
	TX        *uint64  `json:"tx"`
	PeerTimes []uint64 `json:"peers"`
}
type snapshot struct {
	Vitals    vitals               `json:"vitals"`
	Computers []computer           `json:"computers,omitempty"`
	CPU       map[string][2]uint64 `json:"cpu"`
	Neighbors []neighbor           `json:"neighbors"`
	Ports     map[string]wire      `json:"ports"`
	Stations  []station            `json:"stations"`
	Channels  []channel            `json:"channels"`
	WG        []tunnel             `json:"wg"`
}

var macPattern = regexp.MustCompile("^(?:[[:xdigit:]]{2}:){5}[[:xdigit:]]{2}$")
var cpuID = regexp.MustCompile("^cpu[0-9]{1,2}$")
var deviceID = regexp.MustCompile("^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,14}$")

func neighbors(data string) []neighbor {
	var values []neighbor
	for _, row := range strings.Split(data, "\n") {
		f := strings.Fields(row)
		if len(f) != 6 || f[5] != "br-lan" || !macPattern.MatchString(f[3]) || f[3] == "00:00:00:00:00:00" || net.ParseIP(f[0]).To4() == nil {
			continue
		}
		flags, err := strconv.ParseUint(f[2], 0, 16)
		if err == nil && flags&2 != 0 {
			values = append(values, neighbor{strings.ToUpper(f[3]), f[0]})
		}
		if len(values) >= 512 {
			break
		}
	}
	return values
}

// Linux bridge FDB records are fixed 16-byte structures. Exclude local MACs,
// wireless interfaces and any client learned through several ports.
func fdb(data []byte, ports map[int]wire) map[string]wire {
	result := map[string]wire{}
	if len(data)%16 != 0 {
		return result
	}
	seen := map[string]int{}
	for offset := 0; offset < len(data); offset += 16 {
		b := data[offset : offset+16]
		if b[7] != 0 || b[0]&1 != 0 {
			continue
		}
		mac := strings.ToUpper(net.HardwareAddr(b[:6]).String())
		port := int(b[6]) + 256*int(b[12])
		if previous, ok := seen[mac]; ok && previous != port {
			delete(result, mac)
			seen[mac] = -1
			continue
		}
		seen[mac] = port
		if w, ok := ports[port]; ok && len(result) < 512 {
			result[mac] = w
		}
	}
	return result
}
func bridgePorts() map[string]wire {
	iw := "/usr/sbin/iw"
	if _, err := os.Stat(iw); err != nil {
		iw = "/usr/bin/iw"
	}
	devs, _ := os.ReadDir("/sys/class/net/br-lan/brif")
	ports := map[int]wire{}
	for _, dev := range devs {
		name := dev.Name()
		if !deviceID.MatchString(name) || !strings.HasPrefix(name, "lan") && !strings.HasPrefix(name, "eth") {
			continue
		}
		base := "/sys/class/net/" + name + "/"
		num, err := strconv.ParseUint(read(base+"brport/port_no"), 0, 16)
		if err != nil || num == 0 || read(base+"carrier") != "1" {
			continue
		}
		mbps, _ := strconv.Atoi(read(base + "speed"))
		if mbps < 1 || mbps > 100000 {
			mbps = 0
		}
		ports[int(num)] = wire{name, mbps}
	}
	data, _ := os.ReadFile("/sys/class/net/br-lan/brforward")
	return fdb(data, ports)
}
func cpuSamples(data string) map[string][2]uint64 {
	m := map[string][2]uint64{}
	for _, row := range strings.Split(data, "\n") {
		f := strings.Fields(row)
		if len(f) < 5 || !cpuID.MatchString(f[0]) {
			continue
		}
		// /proc/stat stores guest times inside user and nice.
		var total, idle uint64
		valid := true
		for i, v := range f[1:min(9, len(f))] {
			n, e := strconv.ParseUint(v, 10, 64)
			if e != nil {
				valid = false
				break
			}
			total += n
			if i == 3 || i == 4 {
				idle += n
			}
		}
		if valid && total > 0 {
			m[f[0]] = [2]uint64{total, idle}
		}
	}
	return m
}
func counter(path string) *uint64 {
	n, e := strconv.ParseUint(read(path), 10, 64)
	if e != nil {
		return nil
	}
	return &n
}
func field(row string, keys map[string]string, stats map[string]uint64) {
	label, data, ok := strings.Cut(strings.TrimSpace(row), ":")
	dest := keys[label]
	f := strings.Fields(data)
	if !ok || dest == "" || len(f) == 0 {
		return
	}
	n, e := strconv.ParseUint(f[0], 10, 64)
	if e == nil {
		stats[dest] = n
	}
}
func stations(data, ap string) []station {
	keys := map[string]string{"rx bytes": "rx", "tx bytes": "tx", "tx packets": "sent", "tx retries": "retries", "rx duration": "rxUS", "tx duration": "txUS"}
	var values []station
	var stats map[string]uint64
	for _, row := range strings.Split(data, "\n") {
		if strings.HasPrefix(row, "Station ") {
			stats = nil
			f := strings.Fields(row)
			if len(f) > 1 && macPattern.MatchString(f[1]) && len(values) < 256 {
				stats = map[string]uint64{}
				values = append(values, station{MAC: strings.ToUpper(f[1]), AP: ap, Stats: stats})
			}
		} else if stats != nil {
			if v, ok := strings.CutPrefix(strings.TrimSpace(row), "signal:"); ok {
				// iw may include per-chain values in brackets. Use the overall dBm.
				f := strings.Fields(v)
				if len(f) >= 2 && f[len(f)-1] == "dBm" {
					if n, err := strconv.Atoi(f[0]); err == nil && n >= -127 && n < 0 {
						values[len(values)-1].Signal = &n
					}
				}
			} else {
				field(row, keys, stats)
			}
		}
	}
	return values
}
func survey(data string) map[string]uint64 {
	keys := map[string]string{"frequency": "mhz", "channel active time": "active", "channel busy time": "busy", "channel transmit time": "tx"}
	var row map[string]uint64
	for _, line := range strings.Split(data, "\n") {
		if strings.HasPrefix(strings.TrimSpace(line), "frequency:") {
			if row != nil {
				break
			}
			if strings.Contains(line, "[in use]") {
				row = map[string]uint64{}
			}
		}
		if row != nil {
			field(line, keys, row)
		}
	}
	return row
}
func handshakeTimes(data string) map[string][]uint64 {
	out := map[string][]uint64{}
	for _, line := range strings.Split(data, "\n") {
		f := strings.Fields(line)
		if len(f) != 3 || !deviceID.MatchString(f[0]) || len(out[f[0]]) >= 32 {
			continue
		}
		t, e := strconv.ParseUint(f[2], 10, 64)
		if e == nil {
			out[f[0]] = append(out[f[0]], t)
		}
	}
	return out
}
func telemetry() snapshot {
	out := snapshot{Vitals: readVitals("/"), Computers: computers(), CPU: cpuSamples(read("/proc/stat")), Neighbors: neighbors(read("/proc/net/arp")), Ports: bridgePorts()}
	ctx, cancel := context.WithTimeout(context.Background(), 1800*time.Millisecond)
	defer cancel()
	readCmd := func(bin string, args ...string) string {
		cmd := exec.CommandContext(ctx, bin, args...)
		data, err := cmd.Output()
		if err != nil {
			return ""
		}
		return string(data)
	}
	interfaces := strings.Fields(readCmd("/usr/bin/wg", "show", "interfaces"))
	if len(interfaces) > 0 {
		peers := handshakeTimes(readCmd("/usr/bin/wg", "show", "all", "latest-handshakes"))
		for _, name := range interfaces {
			if !deviceID.MatchString(name) || len(out.WG) >= 32 {
				continue
			}
			base := "/sys/class/net/" + name + "/"
			flags, err := strconv.ParseUint(read(base+"flags"), 0, 32)
			if err == nil {
				out.WG = append(out.WG, tunnel{name, flags&1 != 0, counter(base + "statistics/rx_bytes"), counter(base + "statistics/tx_bytes"), peers[name]})
			}
		}
	}
	iw := "/usr/sbin/iw"
	if _, err := os.Stat(iw); err != nil {
		iw = "/usr/bin/iw"
	}
	devs, _ := os.ReadDir("/sys/class/net/br-lan/brif")
	for _, dev := range devs {
		name := dev.Name()
		if !deviceID.MatchString(name) || len(out.Channels) >= 8 {
			continue
		}
		if _, err := os.Stat("/sys/class/net/" + name + "/phy80211"); err != nil {
			continue
		}
		ap := channel{AP: name}
		var status struct {
			Status string `json:"status"`
		}
		if json.Unmarshal([]byte(readCmd("/bin/ubus", "call", "hostapd."+name, "get_status")), &status) == nil {
			ap.Listening = status.Status == "DFS" || status.Status == "CAC"
		}
		ap.Stats = survey(readCmd(iw, "dev", name, "survey", "dump"))
		out.Channels = append(out.Channels, ap)
		if left := 256 - len(out.Stations); left > 0 {
			rows := stations(readCmd(iw, "dev", name, "station", "dump"), name)
			out.Stations = append(out.Stations, rows[:min(left, len(rows))]...)
		}
	}
	readAssociations(ctx, out.Stations, "/var/run/hostapd/")
	return out
}

// Guest traffic is scoped to a bridge generation. Do not join two counters
// after the guest interface was replaced or the counters reset.
type bridgeMeter struct {
	Index   uint64 `json:"index"`
	RX      uint64 `json:"rx"`
	TX      uint64 `json:"tx"`
	Started int64  `json:"started"`
}

func (r router) measureGuest() *bridgeMeter {
	base := "/sys/class/net/" + r.bridge() + "/"
	idx := counter(base + "ifindex")
	rx, tx := counter(base+"statistics/rx_bytes"), counter(base+"statistics/tx_bytes")
	if idx == nil || rx == nil || tx == nil || *idx == 0 {
		return nil
	}
	return &bridgeMeter{*idx, *rx, *tx, time.Now().Unix()}
}
func guestVolume(initial, now *bridgeMeter) *uint64 {
	if initial == nil || now == nil || initial.Index != now.Index || initial.RX > now.RX || initial.TX > now.TX {
		return nil
	}
	bytes := (now.RX - initial.RX) + (now.TX - initial.TX)
	return &bytes
}
