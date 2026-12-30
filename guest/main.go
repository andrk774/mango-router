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
	Revision string `json:"revision"`
	Until    int64  `json:"until"`
	Consent  bool   `json:"consent"`
}
type lease struct {
	Revision string `json:"revision"`
	Until    int64  `json:"until"`
	WAN      string `json:"wan,omitempty"`
	Pending  bool   `json:"pending,omitempty"`
}
type result struct {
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
		if action == "issue" || action == "extend" {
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
	if (action != "issue" && action != "extend") || (action == "extend") != active ||
		r.Until <= now+30 || r.Until > now+maxStay || (active && r.Until <= l.Until) {
		report.Problem = "date"
		return report
	}
	// Both issue and renewal must be recoverable between any two steps.
	next := lease{Revision: random(), Until: r.Until, WAN: wan, Pending: true}
	if s.stage(next) != nil {
		report.Problem = "write"
		return report
	}
	if !active {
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

type router struct{}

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
func (router) stage(l lease) error {
	data, err := json.Marshal(l)
	if err != nil {
		return err
	}
	return write(root+"/lease", data)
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
func bssOK(bodies ...string) bool {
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
			if !current && k == "wpa_psk_file" && filepath.Clean(v) == psk {
				return false
			}
			if current {
				cfg[k] = v
			}
		}
	}
	return cfg["bridge"] == "br-mguest" && cfg["ap_isolate"] == "1" && cfg["wpa_psk_file"] == psk &&
		cfg["wpa"] == "2" && cfg["wpa_key_mgmt"] == "WPA-PSK" && cfg["wpa_passphrase"] == "" && cfg["wpa_psk"] == "" &&
		(cfg["wps_state"] == "" || cfg["wps_state"] == "0")
}
func (router) ready() (string, error) {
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
	br, _ := os.ReadDir("/sys/class/net/br-mguest/brif")
	if !bssOK(bodies...) || len(br) != 1 || br[0].Name() != radio {
		return "", failed
	}
	w := wanStatus()
	if !w.Up || w.Device == radio || strings.HasPrefix(w.Device, "br-") || w.Device == "lo" {
		return "", failed
	}
	rules, err := run("", "/usr/sbin/nft", "list", "table", "inet", "fw4")
	if err != nil || strings.Contains(rules, "flowtable ") || !strings.Contains(rules, "chain mango_guest_forward {") || !strings.Contains(rules, "chain mango_guest_input {") || !strings.Contains(rules, "set mango_wan {") {
		return "", failed
	}
	return w.Device, nil
}
func gateRules(wan string, seconds int64) (string, error) {
	batch := "flush set inet fw4 mango_wan\n"
	if wan != "" {
		if !validWAN.MatchString(wan) || seconds <= 0 || seconds > maxStay {
			return "", failed
		}
		batch += fmt.Sprintf("add element inet fw4 mango_wan { \"%s\" timeout %ds }\n", wan, seconds)
	}
	return batch, nil
}
func (r router) gate(wan string, until int64) error {
	batch, err := gateRules(wan, until-r.now())
	if err != nil {
		return err
	}
	_, err = run(batch, "/usr/sbin/nft", "-f", "-")
	return err
}
func (router) rotate(key string) error {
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
	if action == "probe" {
		return probe(r.Consent)
	}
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
		if (router{}).stage(l) != nil {
			return result{Problem: "write"}
		}
	} else if err != nil || json.Unmarshal(data, &l) != nil || l.Revision == "" {
		return (lease{}).abort(router{})
	}
	return l.handle(router{}, action, r)
}
func main() {
	args := os.Args
	if len(args) == 2 && args[1] == "list" {
		fmt.Println(`{"probe":{"consent":true},"stay":{},"issue":{"revision":"str","until":0},"extend":{"revision":"str","until":0},"checkout":{"revision":"str"}}`)
		return
	}
	if len(args) == 2 && args[1] == "watch" {
		for {
			if _, err := os.Stat(root + "/lease"); err == nil {
				handle("watch", request{})
			}
			time.Sleep(10 * time.Second)
		}
	}
	var r request
	if len(args) != 3 || args[1] != "call" || json.NewDecoder(io.LimitReader(os.Stdin, 4096)).Decode(&r) != nil {
		os.Exit(1)
	}
	json.NewEncoder(os.Stdout).Encode(handle(args[2], r))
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
