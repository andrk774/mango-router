// Mango Wi-Fi Guard on OpenWrt. Only signed measurements from one paired station.
package main

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"regexp"
	"strconv"
	"sync"
	"time"
)

const packetLimit = 512

var bootID = regexp.MustCompile("^[0-9a-f]{16}$")
var sensorID = regexp.MustCompile("^[a-zA-Z0-9_-]{1,24}$")

type Sample struct {
	ID      string `json:"id"`
	At      int64  `json:"at"`
	RSSI    int    `json:"rssi"`
	Channel int    `json:"ch"`
	Drops   uint32 `json:"drops"`
	Uptime  uint32 `json:"uptime"`
	Boot    string `json:"-"`
	Seq     uint32 `json:"-"`
}
type Event struct {
	At    int64  `json:"at"`
	Kind  string `json:"kind"`
	Count uint32 `json:"count,omitempty"`
}
type Status struct {
	Configured bool    `json:"configured"`
	Running    bool    `json:"running"`
	Telegram   bool    `json:"telegram"`
	Paused     bool    `json:"paused"`
	Alerts     bool    `json:"alerts"`
	Online     bool    `json:"online"`
	Last       *Sample `json:"last,omitempty"`
	Events     []Event `json:"events"`
}
type guard struct {
	mu            sync.Mutex
	status        Status
	notify        chan Event
	boots         map[string]int64
	since, lastTS int64
	lastAt        time.Time
	weak          bool
}

func newGuard(telegram bool, start time.Time) *guard {
	return &guard{status: Status{Configured: true, Running: true, Telegram: telegram, Alerts: telegram, Events: []Event{}},
		notify: make(chan Event, 16), boots: map[string]int64{}, since: start.Unix()}
}

// Adapted from the two-threshold detector reviewed with Claude Code.
// RSSI is negative, zero is missing. A reboot starts a new counter baseline.
func detect(prev *Sample, curr Sample, weak bool) ([]Event, bool) {
	var ev []Event
	emit := func(k string, n uint32) { ev = append(ev, Event{curr.At, k, n}) }
	switch {
	case prev == nil:
		emit("first", 0)
	case curr.Boot != prev.Boot:
		emit("boot", 0)
		weak = false
	case curr.Drops > prev.Drops:
		emit("drops", curr.Drops-prev.Drops)
	}
	if curr.RSSI <= -75 && !weak {
		emit("weak", 0)
		weak = true
	}
	if weak && curr.RSSI < 0 && curr.RSSI >= -68 {
		emit("recovered", 0)
		weak = false
	}
	return ev, weak
}
func (g *guard) log(ev Event) {
	s := &g.status
	s.Events = append([]Event{ev}, s.Events...)
	if len(s.Events) > 50 {
		s.Events = s.Events[:50]
	}
	if s.Alerts && ev.Kind != "resumed" {
		select {
		case g.notify <- ev:
		default:
		}
	}
}
func (g *guard) accept(m Sample, ts int64, now time.Time) bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	t := now.Unix()
	if ts < t-180 || ts > t+180 || ts < g.since || ts < g.lastTS {
		return false
	}
	prev := g.status.Last
	if prev != nil && prev.Boot == m.Boot {
		if m.Seq <= prev.Seq || m.Uptime < prev.Uptime {
			return false
		}
	} else {
		for k, until := range g.boots {
			if until < t {
				delete(g.boots, k)
			}
		}
		if _, old := g.boots[m.Boot]; old || len(g.boots) >= 64 {
			return false
		}
	}
	g.boots[m.Boot] = ts + 180
	g.lastTS = ts
	g.lastAt = now
	m.At = t
	if prev != nil && !g.status.Online {
		g.log(Event{t, "online", 0})
	}
	events, weak := detect(prev, m, g.weak)
	for _, ev := range events {
		g.log(ev)
	}
	g.status.Last = &m
	g.status.Online = true
	g.weak = weak
	return true
}
func (g *guard) tick(now time.Time) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.status.Online && now.Sub(g.lastAt) > 105*time.Second {
		g.status.Online = false
		g.log(Event{now.Unix(), "offline", 0})
	}
}
func (g *guard) snapshot() Status {
	g.mu.Lock()
	defer g.mu.Unlock()
	// Samples and published event slices are immutable.
	return g.status
}
func (g *guard) alerts(enabled bool) bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	if !g.status.Telegram {
		return false
	}
	if enabled != g.status.Alerts {
		g.status.Alerts = enabled
		g.status.Paused = !enabled
		label := "resumed"
		if !enabled {
			label = "paused"
			for len(g.notify) > 0 {
				select {
				case <-g.notify:
				default:
				}
			}
		}
		g.log(Event{time.Now().Unix(), label, 0})
	}
	return true
}

func signed(key, b []byte) string {
	h := hmac.New(sha256.New, key)
	h.Write(b)
	return hex.EncodeToString(h.Sum(nil))
}

// Require every field exactly once. Reject coercion, unknown keys and null values.
func decode(b []byte, id string) (m Sample, ts int64, ok bool) {
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.UseNumber()
	if v, e := dec.Token(); e != nil || v != json.Delim('{') {
		return
	}
	fields := map[string]any{}
	for dec.More() {
		name, e := dec.Token()
		if e != nil {
			return
		}
		k, is := name.(string)
		if !is || fields[k] != nil {
			return
		}
		v, e := dec.Token()
		if e != nil || v == nil {
			return
		}
		fields[k] = v
	}
	if v, e := dec.Token(); e != nil || v != json.Delim('}') || len(fields) != 9 {
		return
	}
	if _, e := dec.Token(); e != io.EOF {
		return
	}
	if fields["id"] != id || fields["v"] != json.Number("1") {
		return
	}
	m.ID = id
	m.Boot, _ = fields["boot"].(string)
	if !bootID.MatchString(m.Boot) {
		return
	}
	valid := true
	number := func(k string, min, max int64) int64 {
		n, is := fields[k].(json.Number)
		v, e := strconv.ParseInt(n.String(), 10, 64)
		if !is || e != nil || v < min || v > max {
			valid = false
		}
		return v
	}
	ts = number("ts", 1600000000, 1<<40)
	m.Seq = uint32(number("seq", 1, 1<<32-1))
	m.RSSI = int(number("rssi", -127, 0))
	m.Channel = int(number("ch", 1, 196))
	m.Drops = uint32(number("drops", 0, 1<<32-1))
	m.Uptime = uint32(number("uptime", 0, 1<<32-1))
	return m, ts, valid
}
func (g *guard) receiver(id string, key []byte) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if r.Method != "POST" || r.URL.Path != "/v1/guard" || r.URL.RawQuery != "" {
			w.WriteHeader(404)
			return
		}
		b, e := io.ReadAll(http.MaxBytesReader(w, r.Body, packetLimit))
		if e != nil {
			w.WriteHeader(413)
			return
		}
		sig := signed(key, b)
		if len(r.Header.Values("X-Mango-Signature")) != 1 || !hmac.Equal([]byte(sig), []byte(r.Header.Get("X-Mango-Signature"))) {
			w.WriteHeader(401)
			return
		}
		m, ts, ok := decode(b, id)
		if !ok {
			w.WriteHeader(400)
			return
		}
		if !g.accept(m, ts, time.Now()) {
			w.WriteHeader(409)
			return
		}
		w.Header().Set("Content-Type", "text/plain")
		w.Header().Set("Content-Length", "64")
		io.WriteString(w, signed(key, []byte("ok:"+sig)))
	})
}
