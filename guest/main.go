// AX3600-only rpcd exec plug-in. The operator provisions an isolated BSS
// first. No API here edits UCI, takes arbitrary paths or accepts commands.
package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const (
	root    = "/var/run/mango-stay"
	psk     = "/var/run/mango-stay.psk"
	radio   = "mgstay"
	maxStay = 28 * 86400
)

type request struct {
	Label    string `json:"label"`
	Card     string `json:"card"`
	Room     string `json:"room"`
	Revision string `json:"revision"`
	Until    int64  `json:"until"`
	Consent  bool   `json:"consent"`
}
type lease struct {
	Meter    *bridgeMeter `json:"meter,omitempty"`
	Revision string       `json:"revision"`
	Until    int64        `json:"until"`
	WAN      string       `json:"wan,omitempty"`
	Pending  bool         `json:"pending,omitempty"`
}
type result struct {
	Room      string  `json:"room,omitempty"`
	Limit     int     `json:"limit,omitempty"`
	Connected *int    `json:"connected,omitempty"`
	Bytes     *uint64 `json:"bytes,omitempty"`
	lease
	Key     string `json:"key,omitempty"`
	Problem string `json:"problem,omitempty"`
}

var failed = errors.New("guest service unavailable")

type services interface {
	ready() (string, error)
	stage(lease) error
	rotate(string) error
	gate(string, int64) error
	now() int64
}

func (l lease) stop(s services) result {
	// Invalidate the revision before I/O. A crash or a failed hostapd
	// reload must not turn checkout into a renewable reservation.
	if !l.Pending {
		l.Revision, l.Pending = random(), true
		if s.stage(l) != nil {
			// Even a full filesystem must not prevent closing the gate.
			_ = s.gate("", 0)
			_ = s.rotate("")
			_ = s.stage(l)
			return result{Problem: "cleanup"}
		}
	}
	err := s.gate("", 0)
	rekey := s.rotate("")
	if err != nil || rekey != nil {
		return result{Problem: "cleanup"}
	}
	clear := lease{Revision: random()}
	if s.stage(clear) != nil {
		return result{Problem: "cleanup"}
	}
	return result{lease: clear}
}
func random() string {
	var b [16]byte
	rand.Read(b[:])
	return hex.EncodeToString(b[:])
}
func (l lease) handle(s services, action string, r request) result {
	now := s.now()
	if l.Pending || (l.Until != 0 && l.Until <= now) {
		if action == "issue" || action == "extend" || action == "reissue" {
			return l.abort(s)
		}
		return l.stop(s)
	}
	report := result{lease: l}
	if action == "watch" && l.Until == 0 {
		return report
	}
	if action != "stay" && action != "watch" && r.Revision != l.Revision {
		report.Problem = "stale"
		return report
	}
	if action == "checkout" {
		return l.stop(s)
	}
	wan, err := s.ready()
	if l.Until != 0 && (err != nil || wan != l.WAN) {
		return l.abort(s)
	}
	if err != nil {
		report.Problem = "setup"
		return report
	}
	if action == "stay" || action == "watch" {
		return report
	}
	active := l.Until != 0
	replace := action == "reissue"
	if replace {
		r.Until = l.Until
	}
	if (action != "issue" && action != "extend" && !replace) || (action != "issue") != active ||
		r.Until <= now+30 || r.Until > now+maxStay || (active && !replace && r.Until <= l.Until) {
		report.Problem = "date"
		return report
	}
	// Both issue and renewal must be recoverable between any two steps.
	next := lease{Revision: random(), Until: r.Until, WAN: wan, Pending: true}
	if active {
		next.Meter = l.Meter
	} else if rt, ok := s.(router); ok {
		next.Meter = rt.measureGuest()
	}
	if s.stage(next) != nil {
		report.Problem = "write"
		return report
	}
	if !active || replace {
		report.Key = random()
		if s.gate("", 0) != nil || s.rotate(report.Key) != nil {
			return next.abort(s)
		}
	}
	confirmed := next
	confirmed.Pending = false
	if s.gate(wan, next.Until) != nil || s.stage(confirmed) != nil {
		return next.abort(s)
	}
	report.lease = confirmed
	return report
}
func (l lease) abort(s services) result {
	r := l.stop(s)
	if r.Problem == "" {
		r.Problem = "closed"
	}
	return r
}

// All paths and nft identifiers are fixed at compile time. No extension of the
// API to arbitrary bridge names, set names, PSK files or network operations.
type router struct{ second bool }

func (r router) suffix() string {
	if r.second {
		return "2"
	}
	return ""
}
func (r router) root() string    { return root + r.suffix() }
func (r router) bridge() string  { return "br-mguest" + r.suffix() }
func (r router) radio() string   { return radio + r.suffix() }
func (r router) keyFile() string { return r.root() + ".psk" }
func (r router) set() string     { return "mango_wan" + r.suffix() }

func (r router) capacity() (int, *int) {
	data, err := run("", "/bin/ubus", "call", "hostapd."+r.radio(), "get_clients")
	var raw struct {
		Clients map[string]struct {
			Assoc bool `json:"assoc"`
		} `json:"clients"`
	}
	if err != nil || json.Unmarshal([]byte(data), &raw) != nil || raw.Clients == nil {
		return 0, nil
	}
	n := 0
	for _, client := range raw.Clients {
		if client.Assoc {
			n++
		}
	}
	files, _ := filepath.Glob("/var/run/hostapd-*.conf")
	for _, file := range files {
		if limit := r.capacityOf(read(file)); limit > 0 {
			return limit, &n
		}
	}
	return 0, &n
}
func (r router) capacityOf(body string) int {
	inside := false
	limit := 0
	for _, line := range strings.Split(body, "\n") {
		k, v, _ := strings.Cut(strings.TrimSpace(line), "=")
		if k == "interface" || k == "bss" {
			inside = v == r.radio()
		}
		if inside && k == "max_num_sta" {
			// hostapd applies the last assignment within a BSS.
			limit = 0
			n, err := strconv.Atoi(v)
			if err == nil && n > 0 && n <= 2007 {
				limit = n
			}
		}
	}
	return limit
}

func (router) now() int64 { return time.Now().Unix() }
func run(stdin, bin string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 1400*time.Millisecond)
	defer cancel()
	cmd := exec.CommandContext(ctx, bin, args...)
	cmd.Stdin = strings.NewReader(stdin)
	b, err := cmd.Output()
	return strings.TrimSpace(string(b)), err
}
func read(path string) string {
	b, _ := os.ReadFile(path)
	return strings.TrimSpace(string(b))
}
func write(path string, data []byte) error {
	f, err := os.CreateTemp(filepath.Dir(path), ".mango-")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(data)
	if closeErr := f.Close(); err != nil || closeErr != nil {
		return failed
	}
	return os.Rename(f.Name(), path)
}
func (rt router) stage(l lease) error {
	data, err := json.Marshal(l)
	if err != nil {
		return err
	}
	return write(rt.root()+"/lease", data)
}

var validWAN = regexp.MustCompile("^[a-zA-Z0-9_.-]{1,15}$")

type uplink struct {
	Up     bool   `json:"up"`
	Device string `json:"l3_device"`
	Routes []struct {
		Target string `json:"target"`
		Mask   int    `json:"mask"`
		Next   string `json:"nexthop"`
	} `json:"route"`
}

func wanStatus() uplink {
	data, err := run("", "/bin/ubus", "call", "network.interface.wan", "status")
	var w uplink
	if err != nil || json.Unmarshal([]byte(data), &w) != nil || !validWAN.MatchString(w.Device) {
		return uplink{}
	}
	return w
}

// OpenWrt exposes the volatile /var/run directory through /tmp/run as well.
// Ambiguous paths must not qualify as independent credentials.
func possiblySharedFile(path, expected string) bool {
	if !filepath.IsAbs(path) || strings.Contains("/"+path+"/", "/../") {
		return true
	}
	clean := filepath.Clean(path)
	return clean == expected || clean == strings.Replace(expected, "/var/run/", "/tmp/run/", 1)
}
func bssOK(bodies ...string) bool { return (router{}).bssOK(bodies...) }
func (r router) bssOK(bodies ...string) bool {
	radio, psk := r.radio(), r.keyFile()
	// Reject duplicate definitions across radios, alternate credentials
	// and use of the guest key file by a different access point.
	cfg := map[string]string{}
	found := false
	for _, body := range bodies {
		current := false
		for _, line := range strings.Split(body, "\n") {
			k, v, ok := strings.Cut(strings.TrimSpace(line), "=")
			if !ok {
				continue
			}
			if k == "interface" || k == "bss" {
				current = v == radio
				if current && found {
					return false
				}
				found = found || current
			}
			if !current && k == "wpa_psk_file" && possiblySharedFile(v, psk) {
				return false
			}
			if current {
				cfg[k] = v
			}
		}
	}
	return cfg["bridge"] == r.bridge() && cfg["ap_isolate"] == "1" && cfg["wpa_psk_file"] == psk &&
		cfg["wpa"] == "2" && cfg["wpa_key_mgmt"] == "WPA-PSK" && cfg["wpa_passphrase"] == "" && cfg["wpa_psk"] == "" &&
		(cfg["wps_state"] == "" || cfg["wps_state"] == "0")
}
func (r router) ready() (string, error) {
	radio := r.radio()
	files, err := filepath.Glob("/var/run/hostapd-*.conf")
	if err != nil {
		return "", failed
	}
	var bodies []string
	for _, file := range files {
		body, err := os.ReadFile(file)
		if err != nil {
			return "", failed
		}
		bodies = append(bodies, string(body))
	}
	br, _ := os.ReadDir("/sys/class/net/" + r.bridge() + "/brif")
	if !r.bssOK(bodies...) || len(br) != 1 || br[0].Name() != radio {
		return "", failed
	}
	w := wanStatus()
	if !w.Up || w.Device == radio || strings.HasPrefix(w.Device, "br-") || w.Device == "lo" {
		return "", failed
	}
	rules, err := run("", "/usr/sbin/nft", "list", "table", "inet", "fw4")
	if err != nil || strings.Contains(rules, "flowtable ") || !strings.Contains(rules, "chain mango_guest_forward {") || !strings.Contains(rules, "chain mango_guest_input {") || !strings.Contains(rules, "set "+r.set()+" {") {
		return "", failed
	}
	return w.Device, nil
}
func gateRules(wan string, seconds int64) (string, error) { return (router{}).gateRules(wan, seconds) }
func (r router) gateRules(wan string, seconds int64) (string, error) {
	batch := "flush set inet fw4 " + r.set() + "\n"
	if wan != "" {
		if !validWAN.MatchString(wan) || seconds <= 0 || seconds > maxStay {
			return "", failed
		}
		batch += fmt.Sprintf("add element inet fw4 "+r.set()+" { \"%s\" timeout %ds }\n", wan, seconds)
	}
	return batch, nil
}
func (r router) gate(wan string, until int64) error {
	batch, err := r.gateRules(wan, until-r.now())
	if err != nil {
		return err
	}
	_, err = run(batch, "/usr/sbin/nft", "-f", "-")
	return err
}
func (rt router) rotate(key string) error {
	root, radio, psk := rt.root(), rt.radio(), rt.keyFile()
	// Invalidate the old credential even when hostapd has stopped.
	if key == "" {
		key = random()
	}
	if err := write(psk, []byte("00:00:00:00:00:00 "+key+"\n")); err != nil {
		return err
	}
	addr := &net.UnixAddr{Name: root + "/ctl", Net: "unixgram"}
	os.Remove(addr.Name)
	c, err := net.DialUnix("unixgram", addr, &net.UnixAddr{Name: "/var/run/hostapd/" + radio, Net: "unixgram"})
	if err != nil {
		return err
	}
	defer os.Remove(addr.Name)
	defer c.Close()
	c.SetDeadline(time.Now().Add(time.Second))
	for _, message := range []string{"RELOAD_WPA_PSK", "DEAUTHENTICATE ff:ff:ff:ff:ff:ff"} {
		if _, err = c.Write([]byte(message)); err != nil {
			return err
		}
		var ack [32]byte
		n, err := c.Read(ack[:])
		if err != nil || strings.TrimSpace(string(ack[:n])) != "OK" {
			return failed
		}
	}
	return nil
}
func handle(action string, r request) any {
	if read("/tmp/sysinfo/board_name") != "xiaomi,ax3600" {
		return result{Problem: "model"}
	}
	if action == "wake" {
		return wake("/var/run/mango-wake", computers(), r.Label, r.Card, sendMagic)
	}
	if action == "telemetry" {
		return telemetry()
	}
	if action == "probe" {
		return probe(r.Consent)
	}
	if r.Room != "" && r.Room != "B" {
		return result{Problem: "setup"}
	}
	rt := router{second: r.Room == "B"}
	root := rt.root()
	if os.MkdirAll(root, 0700) != nil {
		return result{Problem: "write"}
	}
	lock, err := os.OpenFile(root+"/lock", os.O_CREATE|os.O_WRONLY, 0600)
	if err != nil {
		return result{Problem: "write"}
	}
	defer lock.Close()
	if syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB) != nil {
		return result{Problem: "busy"}
	}
	var l lease
	data, err := os.ReadFile(root + "/lease")
	if errors.Is(err, os.ErrNotExist) {
		l.Revision = random()
		if rt.stage(l) != nil {
			return result{Problem: "write"}
		}
	} else if err != nil || json.Unmarshal(data, &l) != nil || l.Revision == "" {
		return (lease{}).abort(rt)
	}
	reply := l.handle(rt, action, r)
	reply.Room = r.Room
	if reply.Problem == "" && action == "stay" {
		reply.Limit, reply.Connected = rt.capacity()
	}
	if reply.Meter != nil {
		reply.Bytes = guestVolume(reply.Meter, rt.measureGuest())
		reply.Meter = nil
	}
	return reply
}

// rpcd authorizes the method, not its JSON arguments. Provide dedicated
// method names so a desk role cannot choose the other room via request.room.
var deskOps = []string{"stay", "issue", "extend", "reissue", "checkout"}

func bindDesk(action string, r request) (string, request, bool) {
	for _, prefix := range []string{"desk_a_", "desk_b_"} {
		if strings.HasPrefix(action, prefix) {
			method := strings.TrimPrefix(action, prefix)
			for _, allowed := range deskOps {
				if method == allowed && r.Room == "" {
					if prefix == "desk_b_" {
						r.Room = "B"
					}
					return method, r, true
				}
			}
			return "", request{}, false
		}
	}
	return action, r, true
}

func listMethods() map[string]map[string]any {
	methods := map[string]map[string]any{"telemetry": {}, "probe": {"consent": true}, "wake": {"label": "str", "card": "str"}}
	for _, prefix := range []string{"", "desk_a_", "desk_b_"} {
		for _, op := range deskOps {
			schema := map[string]any{}
			if prefix == "" {
				schema["room"] = "str"
			}
			if op != "stay" {
				schema["revision"] = "str"
			}
			if op == "issue" || op == "extend" {
				schema["until"] = 0
			}
			methods[prefix+op] = schema
		}
	}
	return methods
}

func main() {
	args := os.Args
	if len(args) == 2 && args[1] == "list" {
		json.NewEncoder(os.Stdout).Encode(listMethods())
		return
	}
	if len(args) == 2 && args[1] == "watch" {
		for {
			if _, err := os.Stat(root + "/lease"); err == nil {
				handle("watch", request{})
			}
			if _, err := os.Stat(root + "2/lease"); err == nil {
				handle("watch", request{Room: "B"})
			}
			time.Sleep(10 * time.Second)
		}
	}
	var r request
	if len(args) != 3 || args[1] != "call" || json.NewDecoder(io.LimitReader(os.Stdin, 4096)).Decode(&r) != nil {
		os.Exit(1)
	}
	action, scoped, ok := bindDesk(args[2], r)
	if !ok {
		json.NewEncoder(os.Stdout).Encode(result{Problem: "setup"})
		return
	}
	json.NewEncoder(os.Stdout).Encode(handle(action, scoped))
}

// Local billing adapters may publish a short-lived, root-only snapshot.
// Never pass account identifiers or API keys through the panel.
type balance struct {
	Observed int64  `json:"observed"`
	Kopecks  *int64 `json:"kopecks"`
}

func readBalance(path string, now int64) *balance {
	fd, err := syscall.Open(path, syscall.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil
	}
	f := os.NewFile(uintptr(fd), path)
	defer f.Close()
	st, err := f.Stat()
	if err != nil || !st.Mode().IsRegular() || st.Mode().Perm() != 0600 || st.Sys().(*syscall.Stat_t).Uid != 0 || st.Size() > 1024 {
		return nil
	}
	b, err := io.ReadAll(io.LimitReader(f, 1025))
	if err != nil || len(b) > 1024 {
		return nil
	}
	return parseBalance(b, now)
}
func parseBalance(data []byte, now int64) *balance {
	var b balance
	if json.Unmarshal(data, &b) != nil || b.Kopecks == nil || b.Observed <= 0 || b.Observed > now || now-b.Observed > 300 || *b.Kopecks > 1e12 || *b.Kopecks < -1e12 {
		return nil
	}
	return &b
}
func probe(consent bool) any {
	w := wanStatus()
	reply := map[string]any{"route": false}
	if consent {
		reply["balance"] = readBalance("/var/run/mango-billing.json", time.Now().Unix())
	}
	if !w.Up {
		return reply
	}
	for _, r := range w.Routes {
		if r.Mask == 0 && r.Target == "0.0.0.0" {
			reply["route"] = true
			if ip := net.ParseIP(r.Next); ip.To4() != nil && !ip.IsUnspecified() && !ip.IsLoopback() && !ip.IsMulticast() {
				_, err := run("", "/bin/ping", "-c", "1", "-W", strconv.Itoa(1), "-I", w.Device, ip.String())
				reply["gateway"] = err == nil
			}
			break
		}
	}
	return reply
}
