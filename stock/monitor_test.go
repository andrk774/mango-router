package main

import (
	"context"
	"io/fs"
	"net"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"
)

type blockingFS struct {
	fs.FS
	start   chan bool
	release chan bool
}

func (b blockingFS) Open(p string) (fs.File, error) {
	if p == "proc/uptime" {
		b.start <- true
		<-b.release
	}
	return b.FS.Open(p)
}
func TestShare(t *testing.T) {
	p := fixture()
	b := blockingFS{p.files, make(chan bool, 2), make(chan bool)}
	p.files = b
	m := &monitor{p: p, version: "1"}
	results := make(chan status, 2)
	for range 2 {
		go func() { s, _ := m.get(context.Background()); results <- s }()
	}
	<-b.start
	deadline := time.Now().Add(time.Second)
	for m.active() != 2 && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}
	close(b.release)
	a, c := <-results, <-results
	if a.At != c.At || len(b.start) != 0 || a.Stages["clients"] < 0 || m.success.Load() != 2 {
		t.Fatal(a, c)
	}
}
func TestAbort(t *testing.T) {
	p := fixture()
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	m := &monitor{p: p}
	if _, e := m.get(ctx); e == nil {
		t.Fatal("cancelled reader")
	}
	req := httptest.NewRequest("GET", "http://"+address+"/health", nil)
	w := httptest.NewRecorder()
	handler(probe{}, "", "").ServeHTTP(w, req)
	if w.Code != 204 {
		t.Fatal(w.Code)
	}
}
func TestNoKey(t *testing.T) {
	f, e := os.CreateTemp(t.TempDir(), "out")
	if e != nil {
		t.Fatal(e)
	}
	defer f.Close()
	if e := invitation(f, "secret"); e == nil {
		t.Fatal("redirected")
	}
	raw, _ := os.ReadFile(f.Name())
	if strings.Contains(string(raw), "secret") {
		t.Fatal("leak")
	}
	l, e := net.Listen("tcp", "127.0.0.1:0")
	if e != nil {
		t.Fatal(e)
	}
	defer l.Close()
	if e := runServer(context.Background(), fixture(), "1", l.Addr().String(), f); e == nil || !strings.Contains(e.Error(), "bind") {
		t.Fatal(e)
	}
}
