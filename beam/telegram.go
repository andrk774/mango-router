package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"
)

type message struct {
	Text string `json:"text"`
	Date int64  `json:"date"`
	Chat struct {
		ID   int64
		Type string
	} `json:"chat"`
	From struct {
		ID  int64
		Bot bool `json:"is_bot"`
	} `json:"from"`
	Origin  json.RawMessage `json:"forward_origin"`
	Forward json.RawMessage `json:"forward_date"`
	Via     json.RawMessage `json:"via_bot"`
	Sender  json.RawMessage `json:"sender_chat"`
	Edited  json.RawMessage `json:"edit_date"`
}
type update struct {
	ID  int64    `json:"update_id"`
	Msg *message `json:"message"`
}

var telegramName = regexp.MustCompile("^[a-zA-Z0-9_]{5,32}$")

func command(m *message, owner int64, bot string, now, start int64) string {
	if m == nil || owner <= 0 || m.From.Bot || m.From.ID != owner || m.Chat.Type != "private" || m.Chat.ID != owner ||
		m.Origin != nil || m.Via != nil || m.Sender != nil || m.Forward != nil || m.Edited != nil ||
		m.Date < start || m.Date < now-120 || m.Date > now+15 {
		return ""
	}
	name, to, tagged := strings.Cut(m.Text, "@")
	if tagged && (!telegramName.MatchString(to) || !strings.EqualFold(to, bot)) {
		return ""
	}
	switch name {
	case "/start", "/help", "/status", "/wifi", "/events", "/pause", "/resume":
		return name
	}
	return ""
}

var eventText = map[string]string{
	"first": "Датчик подключён", "boot": "Датчик перезапустился", "offline": "Нет отчётов датчика более 105 с",
	"online": "Связь с датчиком восстановлена", "weak": "Слабый сигнал Wi-Fi", "recovered": "Сигнал восстановился",
	"paused": "Оповещения на паузе", "resumed": "Оповещения включены",
}

func describe(ev Event) string {
	text := eventText[ev.Kind]
	if ev.Kind == "drops" {
		text = fmt.Sprintf("Отключений Wi-Fi у датчика за интервал: %d", ev.Count)
	}
	return time.Unix(ev.At, 0).UTC().Format("02.01 15:04 UTC · ") + text
}
func routerInfo() string {
	text := "BE7000"
	if raw, err := os.ReadFile("/proc/uptime"); err == nil {
		if seconds, e := strconv.ParseUint(strings.SplitN(string(raw), ".", 2)[0], 10, 48); e == nil {
			text += fmt.Sprintf(" · в работе %d ч %02d мин", seconds/3600, (seconds/60)%60)
		}
	}
	if radios, e := os.ReadDir("/sys/class/ieee80211"); e == nil {
		text += fmt.Sprintf(" · радиомодулей %d", len(radios))
	}
	return text + "\n"
}
func (g *guard) reply(cmd string) string {
	s := g.snapshot()
	switch cmd {
	case "/start", "/help":
		return "Mango Router · BE7000\n/status — состояние\n/wifi — замер ESP32-C5\n/events — 8 последних событий\n/pause и /resume — оповещения на время работы службы."
	case "/pause":
		g.alerts(false)
		return "Оповещения на паузе до /resume или перезапуска службы. Измерения продолжаются."
	case "/resume":
		g.alerts(true)
		return "Оповещения включены."
	case "/events":
		var lines []string
		for _, ev := range s.Events {
			lines = append(lines, describe(ev))
			if len(lines) == 8 {
				break
			}
		}
		if len(lines) == 0 {
			return "В журнале пока нет событий."
		}
		return strings.Join(lines, "\n")
	case "/status", "/wifi":
		alert := "включены"
		if s.Paused {
			alert = "на паузе"
		}
		text := "Mango Router · оповещения " + alert + "\n"
		if cmd == "/status" {
			text = routerInfo() + text
		}
		if s.Last == nil {
			return text + "Ожидаю первый отчёт ESP32-C5."
		}
		state := "В сети"
		if !s.Online {
			state = "Нет связи. Последний замер"
		}
		m := s.Last
		signal := "сигнал неизвестен"
		if m.RSSI != 0 {
			signal = fmt.Sprintf("%d дБм", m.RSSI)
		}
		return fmt.Sprintf("%s%s · %s\n%s · канал %d\nОтключений после загрузки датчика: %d\n%s", text, state, m.ID, signal, m.Channel, m.Drops, time.Unix(m.At, 0).UTC().Format("02.01 15:04:05 UTC"))
	}
	return ""
}

type botAPI struct {
	endpoint string
	client   *http.Client
	owner    int64
}

func newBot(c config) *botAPI {
	return &botAPI{"https://api.telegram.org/bot" + c.Token + "/", &http.Client{
		Timeout: 35 * time.Second, Transport: &http.Transport{MaxConnsPerHost: 3, IdleConnTimeout: time.Minute, TLSHandshakeTimeout: 10 * time.Second},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}, c.Owner}
}

// URLs contain a credential. Never log the transport error or remote body.
func (a *botAPI) call(ctx context.Context, method string, data any, result any) bool {
	b, e := json.Marshal(data)
	if e != nil {
		return false
	}
	req, e := http.NewRequestWithContext(ctx, "POST", a.endpoint+method, bytes.NewReader(b))
	if e != nil {
		return false
	}
	req.Header.Set("Content-Type", "application/json")
	r, e := a.client.Do(req)
	if e != nil {
		return false
	}
	defer r.Body.Close()
	if r.StatusCode != 200 {
		return false
	}
	var response struct {
		OK     bool
		Result json.RawMessage
	}
	b, e = io.ReadAll(io.LimitReader(r.Body, (1<<20)+1))
	if e != nil || len(b) > 1<<20 || json.Unmarshal(b, &response) != nil || !response.OK {
		return false
	}
	return result == nil || json.Unmarshal(response.Result, result) == nil
}
func (a *botAPI) send(ctx context.Context, text string) bool {
	return a.call(ctx, "sendMessage", map[string]any{"chat_id": a.owner, "text": text}, nil)
}
func waitContext(ctx context.Context, d time.Duration) bool {
	select {
	case <-ctx.Done():
		return false
	case <-time.After(d):
		return true
	}
}
func (a *botAPI) poll(ctx context.Context, g *guard) {
	var me struct{ Username string }
	for !a.call(ctx, "getMe", struct{}{}, &me) || !telegramName.MatchString(me.Username) {
		if !waitContext(ctx, 30*time.Second) {
			return
		}
	}
	// getUpdates(-1) discards earlier queued commands. Check the date of the
	// final queued message too, so a new /start at startup is not lost.
	since := time.Now().Unix()
	var offset int64 = -1
	for ctx.Err() == nil {
		var updates []update
		body := map[string]any{"offset": offset, "timeout": 22, "limit": 12, "allowed_updates": []string{"message"}}
		if !a.call(ctx, "getUpdates", body, &updates) {
			if !waitContext(ctx, 10*time.Second) {
				return
			}
			continue
		}
		if offset < 0 {
			offset = 0
		}
		for _, u := range updates {
			if u.ID < offset {
				continue
			}
			offset = u.ID + 1
			cmd := command(u.Msg, a.owner, me.Username, time.Now().Unix(), since)
			if cmd != "" {
				a.send(ctx, g.reply(cmd))
			}
		}
	}
}
func (a *botAPI) notifications(ctx context.Context, g *guard) {
	for {
		select {
		case <-ctx.Done():
			return
		case ev := <-g.notify:
			if !g.snapshot().Alerts || time.Since(time.Unix(ev.At, 0)) > 5*time.Minute {
				continue
			}
			a.send(ctx, "Mango Wi-Fi Guard · "+describe(ev))
			if !waitContext(ctx, 2*time.Second) {
				return
			}
		}
	}
}
