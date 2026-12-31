//go:build linux && arm64 && mango_qemu

package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"testing"
	"time"
)

// This benchmark measures received application payload, excluding warm-up,
// packet headers and retransmissions. All endpoints are inside QEMU.
const port = 9911
const packet = 1000
const stage = 10 * time.Second
const warmup = 3 * time.Second

func isolated(t *testing.T) {
	t.Helper()
	model, err := os.ReadFile("/proc/device-tree/model")
	if err != nil || strings.TrimRight(string(model), "\x00") != "linux,dummy-virt" || os.Getenv("MANGO_GUEST") != "disposable" {
		t.Fatal("Start with tests/arm64_lab.py --load")
	}
}

type received struct {
	Counts [2][3]int
	Ports  [3]int
}

func TestVirtualFlow(t *testing.T) {
	isolated(t)
	role := os.Getenv("FLOW")
	_, burstFile := os.Stat("/bursts")
	bursts := burstFile == nil
	file := "/tmp/ready-" + role
	listener := strings.HasPrefix(role, "receive")
	var socket *net.UDPConn
	var err error
	type flow struct {
		conn   *net.UDPConn
		stream byte
	}
	var flows []flow
	period := 12 * time.Millisecond
	total := stage
	add := func(src, dst string, id byte, number int) {
		for i := 0; i < number; i++ {
			conn, e := net.DialUDP("udp4", &net.UDPAddr{IP: net.ParseIP(src)}, &net.UDPAddr{IP: net.ParseIP(dst), Port: port})
			if e != nil {
				t.Fatal(e)
			}
			flows = append(flows, flow{conn, id})
		}
	}
	switch role {
	case "receive-wan", "receive-local", "receive-htb":
		socket, err = net.ListenUDP("udp4", &net.UDPAddr{Port: port})
		if err != nil {
			t.Fatal(err)
		}
		defer socket.Close()
		if role == "receive-htb" {
			total *= 2
		}
	case "wan":
		period = 25 * time.Millisecond / 3
		if bursts {
			period = 25 * time.Millisecond
		}
		add("198.51.100.2", "198.51.100.1", 0, 10)
		add("198.51.100.2", "198.51.100.3", 1, 1)
	case "visitors":
		period = 31250 * time.Microsecond
		if bursts {
			period *= 2
		}
		add("172.30.247.2", "198.51.100.2", 0, 1)
		add("172.30.247.3", "198.51.100.2", 1, 1)
	case "owner":
		add("192.168.1.2", "198.51.100.2", 2, 1)
	case "htb":
		total *= 2
		period = 6 * time.Millisecond
		add("192.168.1.1", "192.168.1.2", 0, 1)
		add("192.168.1.1", "192.168.1.3", 1, 1)
	default:
		t.Fatal("unknown endpoint")
	}
	if err = os.WriteFile(file, []byte("ready"), 0600); err != nil {
		t.Fatal(err)
	}
	var begin time.Time
	for attempt := 0; attempt < 300; attempt++ {
		if b, e := os.ReadFile("/tmp/flow-start"); e == nil {
			stamp, e := strconv.ParseInt(string(b), 10, 64)
			if e == nil {
				begin = time.Unix(0, stamp)
				break
			}
		}
		time.Sleep(100 * time.Millisecond)
	}
	if begin.IsZero() || time.Until(begin) < 0 {
		t.Fatal("missed start")
	}
	time.Sleep(time.Until(begin))
	stop := begin.Add(total)
	var buf [packet]byte
	if listener {
		var result received
		var seen [3]map[int]bool
		for i := range seen {
			seen[i] = map[int]bool{}
		}
		if err = socket.SetReadDeadline(stop.Add(250 * time.Millisecond)); err != nil {
			t.Fatal(err)
		}
		for {
			n, from, e := socket.ReadFromUDP(buf[:])
			if e != nil {
				if x, ok := e.(net.Error); ok && x.Timeout() {
					break
				}
				t.Fatal(e)
			}
			if n != packet || buf[0] > 2 {
				t.Fatal("unexpected packet")
			}
			elapsed := time.Since(begin)
			if elapsed >= total || elapsed%stage < warmup {
				continue
			}
			result.Counts[elapsed/stage][buf[0]]++
			seen[buf[0]][from.Port] = true
		}
		for i := range seen {
			result.Ports[i] = len(seen[i])
		}
		b, _ := json.Marshal(result)
		if err = os.WriteFile("/tmp/rates", b, 0600); err != nil {
			t.Fatal(err)
		}
		return
	}
	ticker := time.NewTicker(period)
	defer ticker.Stop()
	slot := 0
	for now := range ticker.C {
		if !time.Now().Before(stop) {
			break
		}
		// Round robin over ten ports. The first client offers twice
		// the payload of the single flow (640 vs 320 kbit/s).
		// Stagger packet arrivals. Synchronized periodic bursts can
		// phase-lock the small, low-speed ingress queues.
		slot++
		for i, f := range flows {
			if role == "visitors" && !bursts && i != slot%2 {
				continue
			}
			if role == "wan" && bursts && f.stream == 0 && i%5 != slot%5 {
				continue
			}
			if role == "wan" && !bursts {
				index := 10
				if slot%3 != 0 {
					index = (slot - slot/3) % 10
				}
				if index != i {
					continue
				}
			}

			if role == "htb" && f.stream == 1 && now.Before(begin.Add(stage)) {
				continue
			}
			buf[0] = f.stream
			if _, e := f.conn.Write(buf[:]); e != nil {
				t.Fatal(e)
			}
		}
	}
	for _, f := range flows {
		f.conn.Close()
	}
}

func TestVirtualLoad(t *testing.T) {
	isolated(t)
	type endpoint struct{ namespace, role string }
	measure := func(peers ...endpoint) received {
		ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
		defer cancel()
		for _, name := range []string{"/tmp/rates", "/tmp/flow-start"} {
			os.Remove(name)
		}
		var jobs []*exec.Cmd
		for _, peer := range peers {
			os.Remove("/tmp/ready-" + peer.role)
			args := []string{"/probe", "-test.run", "^TestVirtualFlow$"}
			if peer.namespace != "" {
				args = append([]string{ip, "netns", "exec", peer.namespace}, args...)
			}
			cmd := exec.CommandContext(ctx, args[0], args[1:]...)
			cmd.Env = append(os.Environ(), "FLOW="+peer.role)
			cmd.Stdout = os.Stdout
			cmd.Stderr = os.Stderr
			if e := cmd.Start(); e != nil {
				t.Fatal(e)
			}
			jobs = append(jobs, cmd)
		}
		for _, peer := range peers {
			for {
				if _, e := os.Stat("/tmp/ready-" + peer.role); e == nil {
					break
				}
				if ctx.Err() != nil {
					t.Fatal(peer.role, "not ready")
				}
				time.Sleep(100 * time.Millisecond)
			}
		}
		if e := os.WriteFile("/tmp/flow-start", []byte(strconv.FormatInt(time.Now().Add(time.Second).UnixNano(), 10)), 0600); e != nil {
			t.Fatal(e)
		}
		for _, cmd := range jobs {
			if e := cmd.Wait(); e != nil {
				t.Fatal(e)
			}
		}
		var result received
		b, e := os.ReadFile("/tmp/rates")
		if e != nil || json.Unmarshal(b, &result) != nil {
			t.Fatal("missing measurements")
		}
		return result
	}
	rate := func(x int) float64 { return float64(x*packet*8) / 1000 / (stage - warmup).Seconds() }
	fair := measure(endpoint{"", "receive-local"}, endpoint{"uplink", "wan"})
	a, b := rate(fair.Counts[0][0]), rate(fair.Counts[0][1])
	fmt.Printf("CAKE ten downloads %.1f kbit/s vs single %.1f kbit/s, ports %v\n", a, b, fair.Ports)
	if fair.Ports[0] != 10 || fair.Ports[1] != 1 || a+b < 240 || a+b > 410 || a < 0.55*b || b < 0.55*a {
		t.Error("insufficient host fairness")
	}
	guest := measure(endpoint{"uplink", "receive-wan"}, endpoint{"visitors", "visitors"}, endpoint{"owner", "owner"})
	g1, g2, h := rate(guest.Counts[0][0]), rate(guest.Counts[0][1]), rate(guest.Counts[0][2])
	fmt.Printf("SQM guests %.1f + %.1f kbit/s, owner %.1f kbit/s\n", g1, g2, h)
	if g1 < 24 || g2 < 24 || g1+g2 < 84 || g1+g2 > 138 || h < 260 || h+g1+g2 > 540 {
		t.Error("guest cap or owner reserve")
	}
	engine := &engine{cfg: schedule{Classes: &classes{Total: 1000, Laptop: "192.168.1.2", Server: "192.168.1.4", Day: 150, Night: 800, Begin: 22, End: 6}}, exec: run}
	if e := engine.cfg.validate(); e != nil {
		t.Fatal(e)
	}
	if e := engine.step(32400, 0, nil); e != nil {
		t.Fatal(e)
	}
	defer func() {
		if e := engine.close(nil); e != nil {
			t.Error(e)
		}
	}()
	borrowed := measure(endpoint{"owner", "receive-htb"}, endpoint{"", "htb"})
	alone, laptop, other := rate(borrowed.Counts[0][0]), rate(borrowed.Counts[1][0]), rate(borrowed.Counts[1][1])
	fmt.Printf("HTB laptop alone %.1f kbit/s, after other load %.1f + %.1f kbit/s\n", alone, laptop, other)
	if borrowed.Counts[0][1] != 0 || alone < 550 || alone > 1100 || laptop < 120 || other < 425 || laptop > alone*0.7 || laptop+other > 1100 {
		t.Error("HTB sharing")
	}
}
