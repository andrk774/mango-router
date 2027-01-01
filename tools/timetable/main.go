// Optional AX3600 lab utility. Never launched by the web UI or the image.
// The default mode only prints the typed decisions for one instant.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"time"
)

var invalid = errors.New("проверьте режим, часы, адреса, интервалы и скорости")

type period struct {
	From  int64 `json:"from"`
	Until int64 `json:"until"`
}

func (p period) contains(t int64) bool { return t >= p.From && t < p.Until }
func (p period) valid() bool           { return p.From > 0 && p.From < p.Until && p.Until-p.From <= 86400 }

type access struct {
	MAC   string `json:"mac"`
	WAN   string `json:"wan"`
	Begin int    `json:"begin"`
	End   int    `json:"end"`
}
type route struct {
	Source string `json:"source"`
	Table  int    `json:"table"`
	Work   period `json:"work"`
}
type workshop struct {
	Begin   int     `json:"begin"`
	End     int     `json:"end"`
	Channel int     `json:"channel"`
	Change  int64   `json:"change"`
	Call    *period `json:"call"`
}
type classes struct {
	Total   int     `json:"total"`
	Laptop  string  `json:"laptop"`
	Server  string  `json:"server"`
	Day     int     `json:"day"`
	Night   int     `json:"night"`
	Begin   int     `json:"begin"`
	End     int     `json:"end"`
	Meeting *period `json:"meeting"`
}
type schedule struct {
	Offset   int       `json:"offset"`
	Access   *access   `json:"access,omitempty"`
	Route    *route    `json:"route,omitempty"`
	Workshop *workshop `json:"workshop,omitempty"`
	Classes  *classes  `json:"classes,omitempty"`
}
type decision struct {
	AllowFor      int64 `json:"allowForSeconds"`
	Route         bool  `json:"office"`
	Workshop      bool  `json:"workshop"`
	ChangeChannel int   `json:"channel,omitempty"`
	Boost         bool  `json:"boost"`
	Backups       int   `json:"backupKbit"`
}

func validHours(begin, end int) bool {
	return begin >= 0 && begin < 24 && end >= 0 && end < 24 && begin != end
}
func inside(h, begin, end int) bool {
	if begin < end {
		return h >= begin && h < end
	}
	return h >= begin || h < end
}
func client(ip string) bool {
	v := net.ParseIP(ip)
	return v.To4() != nil && v.IsPrivate() && v.String() == ip && v.To4()[3] != 0 && v.To4()[3] != 255
}
func (s schedule) validate() error {
	if s.Offset < -720 || s.Offset > 840 || s.Access == nil && s.Route == nil && s.Workshop == nil && s.Classes == nil {
		return invalid
	}
	if a := s.Access; a != nil {
		m, e := net.ParseMAC(a.MAC)
		if e != nil || len(m) != 6 || m.String() != strings.ToLower(a.MAC) || m[0]&1 != 0 || m.String() == "00:00:00:00:00:00" || !regexp.MustCompile("^(eth|wan|wwan|usb)[0-9]{0,2}([.][0-9]{1,4})?$").MatchString(a.WAN) || !validHours(a.Begin, a.End) {
			return invalid
		}
	}
	if r := s.Route; r != nil && (!client(r.Source) || r.Table < 1000 || r.Table > 2999 || !r.Work.valid()) {
		return invalid
	}
	if w := s.Workshop; w != nil {
		if !validHours(w.Begin, w.End) || w.Call != nil && !w.Call.valid() {
			return invalid
		}
		if w.Channel == 0 {
			if w.Change != 0 || w.Call != nil {
				return invalid
			}
		} else if w.Channel != 1 && w.Channel != 6 && w.Channel != 11 || w.Change <= 0 {
			return invalid
		}
	}
	if c := s.Classes; c != nil {
		if c.Total < 1000 || c.Total > 1000000 || c.Day < c.Total/10 || c.Day >= c.Night || c.Night > c.Total || !client(c.Laptop) || !client(c.Server) || c.Laptop == c.Server || !validHours(c.Begin, c.End) || c.Meeting != nil && !c.Meeting.valid() {
			return invalid
		}
	}
	return nil
}
func (s schedule) decide(now, extension int64, changed bool) decision {
	stamp := time.Unix(now, 0).In(time.FixedZone("bench", s.Offset*60))
	hour := stamp.Hour()
	var d decision
	if a := s.Access; a != nil {
		if inside(hour, a.Begin, a.End) {
			next := time.Date(stamp.Year(), stamp.Month(), stamp.Day(), a.End, 0, 0, 0, stamp.Location())
			if !next.After(stamp) {
				next = next.Add(24 * time.Hour)
			}
			d.AllowFor = next.Unix() - now
		}
		if extension > now && extension-now <= 1200 {
			d.AllowFor = max(d.AllowFor, extension-now)
		}
	}
	if r := s.Route; r != nil {
		d.Route = r.Work.contains(now)
	}
	if w := s.Workshop; w != nil {
		d.Workshop = inside(hour, w.Begin, w.End)
		if d.Workshop && !changed && w.Channel != 0 && now >= w.Change && (w.Call == nil || !w.Call.contains(now)) {
			d.ChangeChannel = w.Channel
		}
	}
	if c := s.Classes; c != nil {
		d.Backups = c.Day
		if inside(hour, c.Begin, c.End) {
			d.Backups = c.Night
		}
		d.Boost = c.Meeting != nil && c.Meeting.contains(now)
	}
	return d
}
func decode(r io.Reader) (schedule, error) {
	var s schedule
	data, err := io.ReadAll(io.LimitReader(r, 8193))
	if err != nil || len(data) > 8192 {
		return s, invalid
	}
	d := json.NewDecoder(strings.NewReader(string(data)))
	d.DisallowUnknownFields()
	if d.Decode(&s) != nil || d.Decode(&struct{}{}) != io.EOF {
		return s, invalid
	}
	return s, s.validate()
}

type executor func(bin, stdin string, args ...string) (string, error)

const nft = "/usr/sbin/nft"
const ip = "/sbin/ip"
const tc = "/sbin/tc"
const ubus = "/bin/ubus"

func run(bin, stdin string, args ...string) (string, error) {
	if bin != nft && bin != ip && bin != tc && bin != ubus {
		return "", invalid
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, bin, args...)
	cmd.Stdin = strings.NewReader(stdin)
	data, e := cmd.Output()
	if e != nil {
		return "", fmt.Errorf("проверьте доступность и настройки %s", bin)
	}
	return string(data), nil
}

type engine struct {
	cfg                            schedule
	exec                           executor
	owned, routed, shaped, changed bool
	previous                       *decision
	initialAP                      bool
	channelChecks                  int
}

func (e *engine) setAccess(d decision) error {
	a := e.cfg.Access
	const prefix = "inet mango_work_hours"
	text := ""
	if !e.owned {
		text = "create table " + prefix + "\nadd set " + prefix + " available { type ether_addr; flags timeout; }\n" +
			"add chain " + prefix + " limit_out { type filter hook forward priority -15; policy accept; }\n" +
			"add rule " + prefix + " limit_out iifname \"br-lan\" oifname \"" + a.WAN + "\" ether saddr @available return\n" +
			"add rule " + prefix + " limit_out iifname \"br-lan\" oifname \"" + a.WAN + "\" ether saddr " + a.MAC + " drop\n"
	}
	text += "flush set " + prefix + " available\n"
	if d.AllowFor > 0 {
		text += fmt.Sprintf("add element %s available { %s timeout %ds }\n", prefix, a.MAC, min(d.AllowFor, 25))
	}
	_, err := e.exec(nft, text, "-f", "-")
	if err == nil {
		e.owned = true
	}
	return err
}
func (e *engine) setRoute(active bool) error {
	if e.routed == active {
		return nil
	}
	r := e.cfg.Route
	table := strconv.Itoa(r.Table)
	verb := "del"
	if active {
		// Abort rather than sharing a priority or populating a missing route table.
		rules, err := e.exec(ip, "", "-4", "rule", "show")
		if err != nil || strings.Contains(rules, "19017:") {
			return errors.New("занят приоритет 19017")
		}
		route, err := e.exec(ip, "", "-4", "route", "show", "table", table, "default")
		if err != nil || !strings.HasPrefix(route, "default ") || !strings.Contains(route, " dev ") {
			return errors.New("нет маршрута по умолчанию в рабочей таблице")
		}
		verb = "add"
	}
	_, err := e.exec(ip, "", "-4", "rule", verb, "priority", "19017", "from", r.Source+"/32", "lookup", table)
	if err == nil {
		e.routed = active
	}
	return err
}
func (e *engine) shape(d decision) error {
	c := e.cfg.Classes
	apply := func(args ...string) error { _, err := e.exec(tc, "", args...); return err }
	initial := !e.shaped
	if initial {
		q, err := e.exec(tc, "", "qdisc", "show", "dev", "br-lan")
		if err != nil || !strings.HasPrefix(q, "qdisc noqueue 0: root") || strings.Count(strings.TrimSpace(q), "\n") != 0 {
			return errors.New("br-lan уже имеет очередь")
		}
		if err = apply("qdisc", "add", "dev", "br-lan", "root", "handle", "72:", "htb", "default", "20"); err != nil {
			return err
		}
		e.shaped = true
	}
	bw := func(n int) string { return strconv.Itoa(n) + "kbit" }
	class := func(verb, parent, name string, min, max, priority int) error {
		return apply("class", verb, "dev", "br-lan", "parent", parent, "classid", "72:"+name, "htb", "rate", bw(min), "ceil", bw(max), "prio", strconv.Itoa(priority))
	}
	if initial {
		if err := class("add", "72:", "1", c.Total, c.Total, 0); err != nil {
			return err
		}
	}
	verb := "change"
	if initial {
		verb = "add"
	}
	base := c.Total / 10
	laptop, prio := 2*base, 1
	if d.Boost {
		laptop, prio = 5*base, 0
	}
	for _, v := range []struct {
		name                    string
		rate, ceiling, priority int
	}{{"10", laptop, c.Total, prio}, {"20", c.Total - laptop - base, c.Total, 1}, {"30", base, d.Backups, 2}} {
		if err := class(verb, "72:1", v.name, v.rate, v.ceiling, v.priority); err != nil {
			return err
		}
	}
	if initial {
		for i, addr := range []string{c.Laptop, c.Server} {
			if err := apply("filter", "add", "dev", "br-lan", "protocol", "ip", "parent", "72:", "prio", strconv.Itoa(i+1), "u32", "match", "ip", "dst", addr+"/32", "flowid", []string{"72:10", "72:30"}[i]); err != nil {
				return err
			}
		}
	}
	return nil
}
func checkAP() (bool, error) {
	phy, err := filepath.EvalSymlinks("/sys/class/net/mgshop/phy80211")
	if err != nil {
		return false, invalid
	}
	all, _ := filepath.Glob("/sys/class/net/*/phy80211")
	if len(all) < 2 {
		return false, invalid
	}
	for _, name := range all {
		other, e := filepath.EvalSymlinks(name)
		if e != nil || other == phy && name != "/sys/class/net/mgshop/phy80211" {
			return false, errors.New("нужен отдельный радиомодуль для mgshop")
		}
	}
	_, err = workshopFrequency(run)
	return err == nil, err
}

func workshopFrequency(exec executor) (int, error) {
	raw, e := exec(ubus, "", "call", "hostapd.mgshop", "get_status")
	var state struct {
		Status string `json:"status"`
		Freq   int    `json:"freq"`
	}
	if e != nil || json.Unmarshal([]byte(raw), &state) != nil || state.Status != "ENABLED" || state.Freq < 2412 || state.Freq > 2462 {
		return 0, errors.New("проверьте работающее радио 2,4 ГГц mgshop")
	}
	return state.Freq, nil
}

// A switch_chan acknowledgement precedes the actual channel change (CSA).
// Confirm on a later poll and never issue a second switch while it is pending.
func (e *engine) changeChannel(channel int) error {
	target := 2407 + 5*channel
	frequency, err := workshopFrequency(e.exec)
	if err != nil {
		return err
	}
	if frequency == target {
		e.changed = true
		e.channelChecks = 0
		return nil
	}
	if e.channelChecks > 0 {
		e.channelChecks--
		if e.channelChecks == 0 {
			return errors.New("hostapd не подтвердил смену канала mgshop")
		}
		return nil
	}
	raw := fmt.Sprintf(`{"freq":%d,"bcn_count":5}`, target)
	if _, err := e.exec(ubus, "", "call", "hostapd.mgshop", "switch_chan", raw); err != nil {
		return err
	}
	e.channelChecks = 3
	return nil
}

// Use hostapd's local Unix socket, sending only one of two fixed verbs.
func power(active bool) error {
	return powerAt(active, "/var/run", "/var/run/hostapd/mgshop")
}
func powerAt(active bool, dir, control string) error {
	temp, e := os.MkdirTemp(dir, "mgshop-")
	if e != nil {
		return e
	}
	defer os.Remove(temp)
	local := filepath.Join(temp, "ctl")
	c, e := net.DialUnix("unixgram", &net.UnixAddr{Name: local, Net: "unixgram"}, &net.UnixAddr{Name: control, Net: "unixgram"})
	if e != nil {
		return e
	}
	defer os.Remove(local)
	defer c.Close()
	if err := c.SetDeadline(time.Now().Add(2 * time.Second)); err != nil {
		return err
	}
	cmd := "DISABLE"
	if active {
		cmd = "ENABLE"
	}
	if _, e = c.Write([]byte(cmd)); e != nil {
		return e
	}
	var reply [64]byte
	n, e := c.Read(reply[:])
	if e != nil || strings.TrimSpace(string(reply[:n])) != "OK" {
		return errors.New("hostapd отклонил переключение")
	}
	return nil
}
func (e *engine) step(now, extension int64, radio func(bool) error) error {
	d := e.cfg.decide(now, extension, e.changed)
	if e.cfg.Access != nil {
		if err := e.setAccess(d); err != nil {
			return err
		}
	}
	if e.cfg.Route != nil {
		if err := e.setRoute(d.Route); err != nil {
			return err
		}
	}
	if e.cfg.Classes != nil && (e.previous == nil || d.Boost != e.previous.Boost || d.Backups != e.previous.Backups) {
		if err := e.shape(d); err != nil {
			return err
		}
	}
	if e.cfg.Workshop != nil {
		old := e.initialAP
		if e.previous != nil {
			old = e.previous.Workshop
		}
		if old != d.Workshop {
			if err := radio(d.Workshop); err != nil {
				return err
			}
		}
		if d.ChangeChannel != 0 {
			// Enabling a BSS is asynchronous. Delay the channel call until the next poll.
			if old == d.Workshop {
				if err := e.changeChannel(d.ChangeChannel); err != nil {
					return err
				}
			}
		}
	}
	e.previous = &d
	return nil
}
func (e *engine) close(radio func(bool) error) error {
	var errs []error
	if e.owned {
		_, err := e.exec(nft, "delete table inet mango_work_hours\n", "-f", "-")
		errs = append(errs, err)
	}
	if e.shaped {
		current, err := e.exec(tc, "", "qdisc", "show", "dev", "br-lan")
		if err == nil && strings.HasPrefix(current, "qdisc htb 72: root") {
			_, err = e.exec(tc, "", "qdisc", "del", "dev", "br-lan", "root", "handle", "72:")
		} else if err == nil {
			err = errors.New("сверьте очередь br-lan")
		}
		errs = append(errs, err)
	}
	if e.routed {
		errs = append(errs, e.setRoute(false))
	}
	if e.cfg.Workshop != nil && e.previous != nil && e.previous.Workshop != e.initialAP {
		errs = append(errs, radio(e.initialAP))
	}
	return errors.Join(errs...)
}
func active(s schedule) (err error) {
	board, _ := os.ReadFile("/tmp/sysinfo/board_name")
	if strings.TrimSpace(string(board)) != "xiaomi,ax3600" || os.Geteuid() != 0 || time.Now().Year() < 2025 {
		return invalid
	}
	lock, err := os.OpenFile("/var/run/mango-timetable.lock", os.O_CREATE|os.O_WRONLY|syscall.O_NOFOLLOW, 0600)
	if err != nil {
		return err
	}
	defer lock.Close()
	if err = syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		return err
	}
	e := &engine{cfg: s, exec: run}
	if s.Workshop != nil {
		e.initialAP, err = checkAP()
		if err != nil {
			return err
		}
	}
	if s.Access != nil || s.Classes != nil {
		cfg, er := run(nft, "", "list", "table", "inet", "fw4")
		if er != nil || strings.Contains(cfg, "flowtable ") {
			return errors.New("проверьте настройки ускорения fw4")
		}
	}
	stop := make(chan os.Signal, 2)
	signal.Notify(stop, os.Interrupt, syscall.SIGTERM, syscall.SIGUSR1, syscall.SIGHUP)
	defer signal.Stop(stop)
	defer func() { err = errors.Join(err, e.close(power)) }()
	fmt.Printf("PID %d · SIGUSR1 добавляет 20 минут выбранному MAC. Остановка по SIGINT.\n", os.Getpid())
	t := time.NewTicker(5 * time.Second)
	defer t.Stop()
	var until int64
	for {
		if err = e.step(time.Now().Unix(), until, power); err != nil {
			return err
		}
		select {
		case sig := <-stop:
			if sig != syscall.SIGUSR1 {
				return nil
			}
			until = time.Now().Unix() + 1200
		case <-t.C:
		}
	}
}
func main() {
	s, err := decode(os.Stdin)
	if err == nil {
		if len(os.Args) == 1 || len(os.Args) == 3 && os.Args[1] == "preview" {
			t := time.Now().Unix()
			if len(os.Args) == 3 {
				t, err = strconv.ParseInt(os.Args[2], 10, 64)
			}
			if err == nil {
				err = json.NewEncoder(os.Stdout).Encode(s.decide(t, 0, false))
			}
		} else if len(os.Args) == 2 && os.Args[1] == "run-ax3600-bench" {
			err = active(s)
		} else {
			err = invalid
		}
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
