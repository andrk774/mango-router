package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

const fakeIP = "192.168.31.1"
const sample = `{"model":"Xiaomi BE7000","os":"Xiaomi 1.1.41 · RC06","ramTotal":268435456,"ramUsed":52428800,"load":0.35,"cores":4,"uptime":600,"wan":{"up":true,"name":"wan0","rx":500000,"tx":1024},"devices":[{"name":"Test-PC","mac":"02:aa:bb:cc:00:01","ip":"192.168.31.4"}]}`

type mockSession struct{ closed bool }

func (s *mockSession) snapshot() ([]byte, error) {
	if s.closed {
		return nil, lost
	}
	return []byte(sample), nil
}
func (s *mockSession) close() { s.closed = true }
func fakeWizard() *wizard {
	a := newWizard("127.0.0.1:50000")
	a.routes = func() []string { return []string{fakeIP} }
	a.identify = func(context.Context, string) Detection {
		return parseInitInfo([]byte(`{"code":0,"hardware":"RC06","romversion":"1.1.41"}`))
	}
	a.start = func(string, string, string) (session, error) { return &mockSession{}, nil }
	return a
}

func request(a *wizard, method, path, body, key string, modify func(*http.Request)) *httptest.ResponseRecorder {
	org := "http://" + a.host
	r := httptest.NewRequest(method, org+path, strings.NewReader(body))
	r.Header.Set("Origin", org)
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("Authorization", "Bearer "+key)
	if modify != nil {
		modify(r)
	}
	w := httptest.NewRecorder()
	a.handler().ServeHTTP(w, r)
	return w
}

const task = `{"ip":"192.168.31.1","user":"admin","version":"1.1.41"}`

func TestAccess(t *testing.T) {
	a := fakeWizard()
	for _, fn := range []func(*http.Request){
		func(r *http.Request) { r.Host = "evil.invalid" },
		func(r *http.Request) { r.Header.Set("Origin", "https://evil.invalid") },
		func(r *http.Request) { r.Header.Del("Origin") },
		func(r *http.Request) { r.Header.Del("Authorization") },
		func(r *http.Request) { r.Header.Set("Content-Type", "text/plain") },
		func(r *http.Request) { r.Method = "GET" },
	} {
		w := request(a, "POST", "/api/install", task, a.token, fn)
		if w.Code != 403 || a.current != nil || w.Header().Get("Access-Control-Allow-Origin") != "" {
			t.Fatal(w.Code)
		}
	}
	for _, path := range []string{"/api/flash", "/api/shell", "/panel/../go.mod", "/temporary.sh", "/payload.arm64", "/panel/etc/passwd"} {
		if w := request(a, "POST", path, "{}", a.token, nil); w.Code < 400 {
			t.Fatal(path)
		}
	}
	for _, path := range []string{"/", "/app.js", "/panel/", "/panel/app.js", "/panel/platform.json", "/panel/icon.svg", "/licenses/Manrope.txt"} {
		w := request(a, "GET", path, "", "", nil)
		if w.Code != 200 || strings.Contains(w.Body.String(), a.token) || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatal(path, w.Code)
		}
	}
}
func TestInstallationPolicy(t *testing.T) {
	a := fakeWizard()
	for _, data := range []string{strings.Replace(task, "31.1", "31.2", 1), strings.Replace(task, "1.1.41", "1.1.42", 1), strings.Replace(task, "admin", "-p22", 1), task + task, "{}", strings.Repeat(" ", 550) + task, strings.Replace(task, "{", `{"file":"custom",`, 1)} {
		if request(a, "POST", "/api/install", data, a.token, nil).Code < 400 || a.current != nil {
			t.Fatal(data)
		}
	}
	for _, state := range []string{"unknown", "offline", "different", "incomplete"} {
		a.identify = func(context.Context, string) Detection {
			return Detection{State: state, Version: "1.1.41", Model: be7000}
		}
		if request(a, "POST", "/api/install", task, a.token, nil).Code != 409 || a.current != nil {
			t.Fatal(state)
		}
	}
	a = fakeWizard()
	count := 0
	a.routes = func() []string {
		count++
		if count == 1 {
			return []string{fakeIP}
		}
		return nil
	}
	if request(a, "POST", "/api/install", task, a.token, nil).Code != 409 || a.current != nil {
		t.Fatal("gateway changed")
	}
}
func TestPanelLifecycle(t *testing.T) {
	a := fakeWizard()
	ask := func(method, path, body, key string, want int) string {
		w := request(a, method, "/api/"+path, body, key, nil)
		if w.Code != want || !json.Valid(w.Body.Bytes()) {
			t.Fatalf("%s code %d want %d", path, w.Code, want)
		}
		return w.Body.String()
	}
	ask("POST", "networks", "{}", a.token, 200)
	ask("POST", "detect", task, a.token, 200)
	ask("GET", "status", "", a.token, 401)
	ask("POST", "install", task, a.token, 200)
	s := a.current.(*mockSession)
	key := a.panelKey
	if key == a.token || len(key) != 64 {
		t.Fatal("panel authentication")
	}
	ask("POST", "install", task, a.token, 409)
	ask("POST", "quit", "{}", key, 403)
	ask("GET", "status", "", a.token, 401)
	if ask("GET", "status", "", key, 200) != sample {
		t.Fatal("payload mismatch")
	}
	ask("POST", "stop", "{}", a.token, 200)
	if !s.closed || a.current != nil {
		t.Fatal("monitor still running")
	}
	ask("POST", "install", task, a.token, 200)
	ask("GET", "status", "", key, 401)
	a.current.close()
	ask("GET", "status", "", a.panelKey, 503)
	if a.current != nil {
		t.Fatal("failed disconnect")
	}
	ask("POST", "quit", "{}", a.token, 200)
	select {
	case <-a.done:
	default:
		t.Error("quit ignored")
	}
}
func TestBoundSSH(t *testing.T) {
	stub := append([]byte("\x7fELF\x02\x01\x01"), make([]byte, 100)...)
	stub[18] = 183
	for _, ip := range []string{"localhost", "1.1.1.1", "-o", "::1", "127.0.0.1", "10.0.0.1 -n"} {
		if _, e := arguments(ip, "admin", stub); e == nil {
			t.Fatal(ip)
		}
	}
	for _, u := range []string{"-i", "admin@x", "x;id", "x y", "/", "x\n", ""} {
		if _, e := arguments(fakeIP, u, stub); e == nil {
			t.Fatal(u)
		}
	}
	if _, e := arguments(fakeIP, "admin", []byte("bad")); e == nil {
		t.Fatal("bad payload")
	}
	args, e := arguments(fakeIP, "user01", stub)
	if e != nil {
		t.Fatal(e)
	}
	a := strings.Join(args, " ")
	for _, v := range []string{"StrictHostKeyChecking=yes", "BatchMode=yes", "PreferredAuthentications=publickey", "ClearAllForwardings=yes", "-l user01 " + fakeIP} {
		if !strings.Contains(a, v) {
			t.Fatal(v)
		}
	}
	if strings.ContainsAny(args[len(args)-1], "@\r") || strings.Contains(args[len(args)-1], "user01") {
		t.Fatal("template")
	}
}

// Opt-in local, synthetic browser integration. Never call the production detector.
func TestWizardBrowser(t *testing.T) {
	if os.Getenv("MANGO_WIZARD_UI") != "1" {
		t.Skip("opt-in Playwright")
	}
	a := fakeWizard()
	ts := httptest.NewUnstartedServer(a.handler())
	a.host = ts.Listener.Addr().String()
	ts.Start()
	defer ts.Close()
	run := exec.Command("python3", filepath.Join("..", "tests", "windows_ui.py"))
	run.Env = append(os.Environ(), "WIZARD_URL="+ts.URL+"/#"+a.token)
	if out, err := run.CombinedOutput(); err != nil {
		t.Fatalf("%v\n%s", err, strings.ReplaceAll(string(out), a.token, "[redacted]"))
	} else {
		fmt.Print(string(out))
	}
}
