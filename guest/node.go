package main

import (
	"encoding/json"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
)

type temperature struct {
	Path   string    `json:"path"`
	Driver string    `json:"driver"`
	Temp   float64   `json:"temp"`
	Trip   []float64 `json:"trip"`
}
type flash struct {
	Path  string  `json:"path"`
	Spare *uint64 `json:"spare"`
	Bad   *uint64 `json:"bad"`
	Max   *uint64 `json:"max"`
}
type vitals struct {
	Zones    []temperature `json:"zones"`
	UBI      []flash       `json:"ubi"`
	Used     *uint64       `json:"used"`
	Limit    *uint64       `json:"limit"`
	ReadOnly bool          `json:"readOnly"`
}

func milli(path string) (float64, bool) {
	n, err := strconv.Atoi(read(path))
	return float64(n) / 1000, err == nil && n >= -273150 && n <= 1000000
}
func readVitals(root string) vitals {
	prefix := filepath.Join(root, "proc/sys/net/netfilter/nf_conntrack")
	info := vitals{Used: counter(prefix + "_count"), Limit: counter(prefix + "_max")}
	for _, line := range strings.Split(read(filepath.Join(root, "proc/mounts")), "\n") {
		fields := strings.Fields(line)
		if len(fields) >= 4 && (fields[1] == "/" || fields[1] == "/overlay") && strings.Contains(","+fields[3]+",", ",ro,") {
			info.ReadOnly = true
		}
	}
	zones, _ := filepath.Glob(filepath.Join(root, "sys/class/thermal/thermal_zone*"))
	for _, base := range zones {
		temp, ok := milli(base + "/temp")
		if !ok || len(info.Zones) >= 64 {
			continue
		}
		path, err := filepath.EvalSymlinks(base + "/device")
		if err != nil {
			path = filepath.Base(base)
		}
		z := temperature{Path: path, Driver: read(base + "/type"), Temp: temp}
		points, _ := filepath.Glob(base + "/trip_point_*_temp")
		for _, point := range points {
			if n, ok := milli(point); ok {
				z.Trip = append(z.Trip, n)
			}
		}
		info.Zones = append(info.Zones, z)
	}
	drives, _ := filepath.Glob(filepath.Join(root, "sys/class/ubi/ubi*"))
	for _, base := range drives {
		if strings.Contains(filepath.Base(base), "_") {
			continue
		}
		info.UBI = append(info.UBI, flash{filepath.Base(base), counter(base + "/reserved_for_bad"), counter(base + "/bad_peb_count"), counter(base + "/max_ec")})
	}
	return info
}

// Only the owner can register a wired destination, outside the web API.
// This registry cannot specify a device, bridge or broadcast address.
type computer struct {
	Label string `json:"label"`
	MAC   string `json:"mac"`
}

func computers() []computer {
	const path = "/etc/mango-wake.json"
	f, e := os.Lstat(path)
	if e != nil || !f.Mode().IsRegular() || f.Mode().Perm() != 0600 || f.Sys().(*syscall.Stat_t).Uid != 0 || f.Size() > 8192 {
		return nil
	}
	var rows []computer
	if json.Unmarshal([]byte(read(path)), &rows) != nil || len(rows) > 64 {
		return nil
	}
	seen := map[string]bool{}
	for _, row := range rows {
		mac, err := net.ParseMAC(row.MAC)
		if !deviceID.MatchString(row.Label) || seen[row.Label] || seen[strings.ToUpper(row.MAC)] || err != nil || len(mac) != 6 || !macPattern.MatchString(row.MAC) || mac[0]&1 != 0 || row.MAC == "00:00:00:00:00:00" {
			return nil
		}
		seen[row.Label] = true
		seen[strings.ToUpper(row.MAC)] = true
	}
	return rows
}

type wakeResult struct {
	Sent    bool   `json:"sent"`
	Problem string `json:"problem,omitempty"`
}

func wake(dir string, registered []computer, label, card string, send func(string, []byte) error) wakeResult {
	for _, pc := range registered {
		if pc.Label != label || !strings.EqualFold(pc.MAC, card) {
			continue
		}
		mac, err := net.ParseMAC(pc.MAC)
		if err != nil || len(mac) != 6 || mac[0]&1 != 0 {
			break
		}
		if os.MkdirAll(dir, 0700) != nil {
			break
		}
		lock, err := os.OpenFile(filepath.Join(dir, fmt.Sprintf("%x", []byte(mac))), os.O_CREATE|os.O_RDWR, 0600)
		if err != nil {
			break
		}
		defer lock.Close()
		if syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB) != nil {
			return wakeResult{Problem: "wait"}
		}
		stat, err := lock.Stat()
		if err != nil {
			break
		}
		if stat.Size() > 0 && time.Since(stat.ModTime()) < time.Minute {
			return wakeResult{Problem: "wait"}
		}
		packet := make([]byte, 102)
		for i := range 6 {
			packet[i] = 255
		}
		for i := range 16 {
			copy(packet[6+6*i:], mac)
		}
		if _, err = lock.WriteAt([]byte{1}, 0); err != nil {
			break
		}
		if send("br-lan", packet) != nil {
			return wakeResult{Problem: "send"}
		}
		return wakeResult{Sent: true}
	}
	return wakeResult{Problem: "registration"}
}
func sendMagic(bridge string, packet []byte) error {
	dev, e := net.InterfaceByName(bridge)
	if e != nil {
		return e
	}
	// EtherType 0x0842 in network order on the little-endian AX3600.
	const protocol = 0x4208
	fd, e := syscall.Socket(syscall.AF_PACKET, syscall.SOCK_DGRAM|syscall.SOCK_CLOEXEC, protocol)
	if e != nil {
		return e
	}
	defer syscall.Close(fd)
	to := &syscall.SockaddrLinklayer{Protocol: protocol, Ifindex: dev.Index, Halen: 6, Addr: [8]byte{255, 255, 255, 255, 255, 255}}
	return syscall.Sendto(fd, packet, 0, to)
}
