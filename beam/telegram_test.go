package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func ownerMessage(text string) message {
	var m message
	m.Text = text
	m.Chat.ID = 42
	m.Chat.Type = "private"
	m.From.ID = 42
	m.Date = time.Now().Unix()
	return m
}
func TestOwnerOnly(t *testing.T) {
	now := time.Now().Unix()
	parse := func(m message) string { return command(&m, 42, "MangoBot", now, now-15) }
	for _, v := range []string{"/start", "/help", "/status", "/wifi", "/events", "/pause", "/resume"} {
		if parse(ownerMessage(v)) != v || parse(ownerMessage(v+"@mangoBOT")) != v {
			t.Fatal(v)
		}
	}
	for _, v := range []string{"/reboot", "/pause now", "/pause@", "/resume@foreign", "/start\u200b", " /wifi", "/wifi\n", "/pause@MangoBot@MangoBot", "/start123", "/status\t"} {
		if parse(ownerMessage(v)) != "" {
			t.Fatal("accepted", v)
		}
	}
	for _, alter := range []func(*message){
		func(m *message) { m.From.ID++ }, func(m *message) { m.Chat.ID++ }, func(m *message) { m.Chat.Type = "group" }, func(m *message) { m.From.Bot = true },
		func(m *message) { m.Origin = []byte("{}") }, func(m *message) { m.Edited = []byte("123") }, func(m *message) { m.Sender = []byte("{}") }, func(m *message) { m.Forward = []byte("123") }, func(m *message) { m.Via = []byte("{}") },
		func(m *message) { m.Date -= 60 }, func(m *message) { m.Date += 300 },
	} {
		m := ownerMessage("/pause")
		alter(&m)
		if parse(m) != "" {
			t.Fatal("accepted untrusted message")
		}
	}
}

func TestTelegramTLS(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	sent := make(chan string, 8)
	var polls atomic.Int32
	s := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" || r.URL.RawQuery != "" {
			t.Error("unexpected method or query")
		}
		switch r.URL.Path {
		case "/getMe":
			fmt.Fprint(w, `{"ok":true,"result":{"username":"MangoBot"}}`)
		case "/getUpdates":
			var params struct{ Offset int64 }
			if json.NewDecoder(r.Body).Decode(&params) != nil {
				t.Error("invalid polling body")
			}
			n := polls.Add(1)
			if n == 1 {
				if params.Offset != -1 {
					t.Error("stale backlog")
				}
				now := time.Now().Unix()
				fmt.Fprintf(w, `{"ok":true,"result":[
 {"update_id":25,"message":{"date":%d,"from":{"id":4},"chat":{"id":42,"type":"private"},"text":"/pause"}},
 {"update_id":26,"message":{"date":%d,"from":{"id":42},"chat":{"id":42,"type":"private"},"text":"/pause@MangoBot"}},
 {"update_id":27,"message":{"date":%d,"from":{"id":42},"chat":{"id":42,"type":"private"},"text":"/status"}},
 {"update_id":28,"message":{"date":%d,"from":{"id":42},"chat":{"id":42,"type":"private"},"text":"/resume"}}]}`, now, now, now, now)
			} else {
				if params.Offset != 29 {
					t.Error("wrong update offset")
				}
				<-ctx.Done()
			}
		case "/sendMessage":
			var body struct {
				Chat int64 `json:"chat_id"`
				Text string
			}
			if json.NewDecoder(r.Body).Decode(&body) != nil || body.Chat != 42 {
				t.Error("wrong owner")
			}
			sent <- body.Text
			fmt.Fprint(w, `{"ok":true,"result":{}}`)
		default:
			t.Error("unrecognized action")
			w.WriteHeader(404)
		}
	}))
	defer s.Close()
	defer cancel()
	g := newGuard(true, time.Now())
	api := newBot(config{Owner: 42})
	api.endpoint = s.URL + "/"
	api.client.Transport = s.Client().Transport
	go api.poll(ctx, g)
	go api.notifications(ctx, g)
	want := func(fragment string) {
		t.Helper()
		select {
		case v := <-sent:
			if !strings.Contains(v, fragment) {
				t.Fatalf("wanted %q, got %q", fragment, v)
			}
		case <-ctx.Done():
			t.Fatalf("missing %q", fragment)
		}
	}
	want("на паузе до")
	want("Ожидаю первый")
	want("включены")
	now := time.Now()
	if !g.accept(Sample{Seq: 1, Boot: "a", RSSI: -60}, now.Unix(), now) {
		t.Fatal("reading not accepted")
	}
	want("Датчик подключён")
	if !strings.Contains(g.reply("/wifi"), "-60 дБм") || !strings.Contains(g.reply("/events"), "Датчик подключён") {
		t.Fatal("wrong summary")
	}
	for polls.Load() < 2 && ctx.Err() == nil {
		time.Sleep(time.Millisecond)
	}
	if polls.Load() != 2 {
		t.Fatal("offset not confirmed")
	}
}
func TestTelegramDoesNotFollowRedirect(t *testing.T) {
	s := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/sendMessage" {
			t.Error("redirect followed")
		}
		http.Redirect(w, r, "/unexpected", http.StatusTemporaryRedirect)
	}))
	defer s.Close()
	a := newBot(config{Owner: 42})
	a.endpoint = s.URL + "/"
	a.client.Transport = s.Client().Transport
	if a.send(context.Background(), "synthetic") {
		t.Fatal("redirect was accepted")
	}
}
