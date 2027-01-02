package main

import (
	"bufio"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"time"
	"unsafe"
)

const (
	path   = "/etc/mango-guard.json"
	socket = "/var/run/mango-guard/rpc"
	schema = `{"status":{},"alerts":{"enabled":true}}`
)

type config struct {
	ID    string `json:"id"`
	Key   string `json:"key"`
	Token string `json:"token,omitempty"`
	Owner int64  `json:"owner,omitempty"`
}

var tokenFormat = regexp.MustCompile("^[1-9][0-9]{4,16}:[A-Za-z0-9_-]{25,100}$")

func (c config) valid() bool {
	key, e := hex.DecodeString(c.Key)
	return e == nil && len(key) == 32 && sensorID.MatchString(c.ID) &&
		((c.Owner == 0 && c.Token == "") || (c.Owner > 0 && tokenFormat.MatchString(c.Token)))
}
func readConfig(file string) (c config, ok bool) {
	fi, e := os.Lstat(file)
	if e != nil || !fi.Mode().IsRegular() || fi.Mode().Perm() != 0600 || fi.Size() > 2048 || int(fi.Sys().(*syscall.Stat_t).Uid) != os.Geteuid() {
		return
	}
	b, e := os.ReadFile(file)
	if e != nil || json.Unmarshal(b, &c) != nil {
		return
	}
	return c, c.valid()
}
func writeConfig(file string, c config) bool {
	if !c.valid() {
		return false
	}
	f, e := os.CreateTemp(filepath.Dir(file), ".guard-")
	if e != nil {
		return false
	}
	defer os.Remove(f.Name())
	e = json.NewEncoder(f).Encode(c)
	if e == nil {
		e = f.Sync()
	}
	return f.Close() == nil && e == nil && os.Rename(f.Name(), file) == nil
}
func terminal(op uintptr, term *syscall.Termios) bool {
	_, _, e := syscall.Syscall(syscall.SYS_IOCTL, os.Stdin.Fd(), op, uintptr(unsafe.Pointer(term)))
	return e == 0
}
func hidden(in *bufio.Reader) (string, error) {
	var old syscall.Termios
	if !terminal(syscall.TCGETS, &old) {
		return "", errors.New("нет TTY")
	}
	change := old
	change.Lflag &^= syscall.ECHO
	if !terminal(syscall.TCSETS, &change) {
		return "", errors.New("нет TTY")
	}
	defer terminal(syscall.TCSETS, &old)
	return in.ReadString('\n')
}
func setup() bool {
	var t syscall.Termios
	if !terminal(syscall.TCGETS, &t) {
		return false
	}
	if _, _, errno := syscall.Syscall(syscall.SYS_IOCTL, os.Stdout.Fd(), syscall.TCGETS, uintptr(unsafe.Pointer(&t))); errno != 0 {
		return false
	}

	c, found := readConfig(path)
	if !found {
		if _, e := os.Lstat(path); !os.IsNotExist(e) {
			return false
		}
		buf := make([]byte, 32)
		if _, e := rand.Read(buf); e != nil {
			return false
		}
		c = config{Key: hex.EncodeToString(buf), ID: "guard1"}
	}
	in := bufio.NewReader(os.Stdin)
	fmt.Println("Настройка Mango Wi-Fi Guard · ESP32-C5. Ключ для USB появится только в этом терминале.")
	fmt.Print("Числовой ID владельца Telegram (Enter — оставить как есть, 0 — отключить): ")
	line, e := in.ReadString('\n')
	if e != nil {
		return false
	}
	line = strings.TrimSpace(line)
	switch line {
	case "":
	case "0":
		c.Owner = 0
		c.Token = ""
	default:
		c.Owner, e = strconv.ParseInt(line, 10, 64)
		if e != nil || c.Owner <= 0 {
			return false
		}
		fmt.Print("Токен отдельного бота (ввод скрыт): ")
		raw, e := hidden(in)
		fmt.Println()
		if e != nil {
			return false
		}
		c.Token = strings.TrimSpace(raw)
	}
	if !writeConfig(path, c) {
		return false
	}
	fmt.Printf("ID датчика: %s\nКлюч датчика для USB: %s\n", c.ID, c.Key)
	fmt.Println("Примените настройки: /etc/init.d/mango-guard restart")
	return true
}

type lan struct {
	Device    string `json:"l3_device"`
	Up        bool
	Addresses []struct{ Address string } `json:"ipv4-address"`
}

func (l lan) address() string {
	if l.Up && l.Device != "" && len(l.Device) < 16 {
		for _, a := range l.Addresses {
			if ip := net.ParseIP(a.Address); ip.To4() != nil && ip.IsPrivate() {
				return ip.String()
			}
		}
	}
	return ""
}
func localLAN() (l lan) {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	data, e := exec.CommandContext(ctx, "/bin/ubus", "call", "network.interface.lan", "status").Output()
	if e != nil || json.Unmarshal(data, &l) != nil {
		return lan{}
	}
	return
}

// Bind the receiver to the kernel interface as well as the local LAN IPv4.
// Binding a wildcard, a guest zone or a WAN address is not configurable.
func (l lan) listen(ctx context.Context) (net.Listener, error) {
	ip := l.address()
	if ip == "" {
		return nil, errors.New("LAN unavailable")
	}
	lc := net.ListenConfig{Control: func(_, _ string, c syscall.RawConn) error {
		var cause error
		if e := c.Control(func(fd uintptr) { cause = syscall.BindToDevice(int(fd), l.Device) }); e != nil {
			return e
		}
		return cause
	}}
	return lc.Listen(ctx, "tcp4", ip+":8791")
}
func (g *guard) handle(c net.Conn) {
	defer c.Close()
	c.SetDeadline(time.Now().Add(time.Second))
	var op [1]byte
	if _, e := io.ReadFull(c, op[:]); e != nil {
		return
	}
	switch op[0] {
	case 's':
		json.NewEncoder(c).Encode(g.snapshot())
	case '0', '1':
		json.NewEncoder(c).Encode(map[string]bool{"ok": g.alerts(op[0] == '1')})
	}
}
func (g *guard) ipc(addr string) (net.Listener, error) {
	dir := filepath.Dir(addr)
	if e := os.Mkdir(dir, 0700); e != nil && !os.IsExist(e) {
		return nil, e
	}
	fi, e := os.Lstat(dir)
	if e != nil || !fi.IsDir() || fi.Mode().Perm() != 0700 || int(fi.Sys().(*syscall.Stat_t).Uid) != os.Geteuid() {
		return nil, errors.New("unsafe socket directory")
	}
	if fi, e := os.Lstat(addr); e == nil && fi.Mode()&os.ModeSocket != 0 {
		if e = os.Remove(addr); e != nil {
			return nil, e
		}
	}
	l, e := net.Listen("unix", addr)
	if e != nil {
		return nil, e
	}
	if e = os.Chmod(addr, 0600); e != nil {
		l.Close()
		return nil, e
	}
	go func() {
		for {
			c, e := l.Accept()
			if e != nil {
				return
			}
			go g.handle(c)
		}
	}()
	return l, nil
}
func rpc(addr string, op byte) (result []byte) {
	c, e := net.DialTimeout("unix", addr, time.Second)
	if e != nil {
		return nil
	}
	defer c.Close()
	c.SetDeadline(time.Now().Add(1500 * time.Millisecond))
	if _, e = c.Write([]byte{op}); e != nil {
		return nil
	}
	b, e := io.ReadAll(io.LimitReader(c, 16384))
	if e != nil || !json.Valid(b) {
		return nil
	}
	return b
}
func call(method string, r io.Reader, addr string) string {
	op := byte('s')
	if method == "alerts" {
		var arg struct {
			Enabled *bool `json:"enabled"`
		}
		b, e := io.ReadAll(io.LimitReader(r, 4097))
		if e != nil || len(b) > 4096 || json.Unmarshal(b, &arg) != nil || arg.Enabled == nil {
			return `{"ok":false}`
		}
		op = '0'
		if *arg.Enabled {
			op = '1'
		}
	} else if method != "status" {
		return `{"ok":false}`
	}
	if b := rpc(addr, op); b != nil {
		return string(b)
	}
	if op != 's' {
		return `{"ok":false}`
	}
	_, ok := readConfig(path)
	b, _ := json.Marshal(Status{Configured: ok, Events: []Event{}})
	return string(b)
}

func serve(ctx context.Context, c config) bool {
	var listener net.Listener
	for ctx.Err() == nil {
		var err error
		if listener, err = localLAN().listen(ctx); err == nil {
			break
		}
		if !waitContext(ctx, 8*time.Second) {
			return true
		}
	}
	if listener == nil {
		return true
	}
	defer listener.Close()
	g := newGuard(c.Token != "", time.Now())
	ctl, err := g.ipc(socket)
	if err != nil {
		return false
	}
	defer ctl.Close()
	key, _ := hex.DecodeString(c.Key)
	server := &http.Server{Handler: g.receiver(c.ID, key), ReadTimeout: 4 * time.Second, WriteTimeout: 4 * time.Second, MaxHeaderBytes: 2048}
	server.SetKeepAlivesEnabled(false)
	defer server.Close()
	done := make(chan error, 1)
	go func() { done <- server.Serve(listener) }()
	if c.Token != "" {
		bot := newBot(c)
		go bot.poll(ctx, g)
		go bot.notifications(ctx, g)
	}
	tick := time.NewTicker(5 * time.Second)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return true
		case <-done:
			return false
		case now := <-tick.C:
			g.tick(now)
		}
	}
}
func run(args []string) bool {
	if len(args) == 2 && args[0] == "call" {
		fmt.Println(call(args[1], os.Stdin, socket))
		return true
	}
	if len(args) != 1 {
		return false
	}
	switch args[0] {
	case "list":
		fmt.Println(schema)
		return true
	case "setup":
		return os.Geteuid() == 0 && setup()
	case "serve":
		c, ok := readConfig(path)
		if !ok {
			return false
		}
		ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
		defer stop()
		return serve(ctx, c)
	}
	return false
}
func main() {
	if !run(os.Args[1:]) {
		fmt.Fprintln(os.Stderr, "Mango Guard: проверьте настройки, терминал и права. Для привязки используйте mango-guard setup.")
		os.Exit(1)
	}
}
