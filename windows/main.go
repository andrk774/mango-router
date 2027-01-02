// Mango Router Windows wizard. A per-launch loopback origin serves embedded
// resources only. The SSH subcommand is fixed, with no shell on the PC.
package main

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"embed"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/http"
	"os"
	"slices"
	"strings"
	"sync"
	"time"

	assets "mango.local/router"
)

//go:embed ui
var desktop embed.FS

type wizard struct {
	host, token string
	routes      func() []string
	identify    func(context.Context, string) Detection
	start       func(string, string, string) (session, error)
	done        chan struct{}
	mu          sync.Mutex
	last        time.Time
	current     session
	panelKey    string
	ip          string
}

func nonce() string {
	var n [32]byte
	if _, e := rand.Read(n[:]); e != nil {
		panic(e)
	}
	return hex.EncodeToString(n[:])
}
func newWizard(host string) *wizard {
	return &wizard{host: host, token: nonce(), routes: gateways, identify: detect, start: install, last: time.Now(), done: make(chan struct{}, 1)}
}
func (a *wizard) stop() {
	if a.current != nil {
		a.current.close()
	}
	a.current = nil
	a.ip = ""
	a.panelKey = ""
}

type input struct {
	IP      string `json:"ip"`
	Version string `json:"version"`
	User    string `json:"user"`
}

func hasToken(r *http.Request, key string) bool {
	return key != "" && subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte("Bearer "+key)) == 1
}
func (a *wizard) api(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	fail := func(status int, s string) {
		w.WriteHeader(status)
		json.NewEncoder(w).Encode(map[string]string{"error": s})
	}
	ok := func(data any) { json.NewEncoder(w).Encode(data) }
	if !a.mu.TryLock() {
		fail(409, "Мастер занят. Повторите через несколько секунд.")
		return
	}
	defer a.mu.Unlock()
	if r.URL.Path == "/api/status" {
		if r.Method != "GET" || a.current == nil || !hasToken(r, a.panelKey) {
			fail(401, "Модуль отключён.")
			return
		}
		a.last = time.Now()
		body, e := a.current.snapshot()
		if e != nil {
			a.stop()
			fail(503, lost.Error())
			return
		}
		w.Write(body)
		return
	}
	if r.Method != "POST" || r.Header.Get("Origin") != "http://"+a.host || r.Header.Get("Content-Type") != "application/json" || !hasToken(r, a.token) {
		fail(403, "Откройте мастер заново из меню «Пуск».")
		return
	}
	var p input
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 512))
	dec.DisallowUnknownFields()
	if dec.Decode(&p) != nil || dec.Decode(new(any)) != io.EOF {
		fail(400, "Неверные параметры.")
		return
	}
	a.last = time.Now()
	switch r.URL.Path {
	case "/api/networks":
		ok(map[string]any{"gateways": a.routes(), "active": a.ip, "panel": a.panelKey})
	case "/api/detect", "/api/install":
		if a.current != nil || !slices.Contains(a.routes(), p.IP) {
			fail(409, "Обновите список сетей или остановите текущий модуль.")
			return
		}
		result := a.identify(r.Context(), p.IP)
		if r.URL.Path == "/api/detect" {
			ok(result)
			return
		}
		if result.State != "stock" || result.Model != be7000 || !firmwareVersion.MatchString(result.Version) || result.Version != p.Version || !account.MatchString(p.User) || !slices.Contains(a.routes(), p.IP) {
			fail(409, changed.Error())
			return
		}
		s, e := a.start(p.IP, p.User, p.Version)
		if e != nil {
			fail(422, e.Error())
			return
		}
		if r.Context().Err() != nil {
			s.close()
			return
		}
		a.current = s
		a.panelKey = nonce()
		a.ip = p.IP
		ok(map[string]string{"panel": a.panelKey})
	case "/api/stop", "/api/quit":
		a.stop()
		ok(struct{}{})
		if r.URL.Path == "/api/quit" {
			select {
			case a.done <- struct{}{}:
			default:
			}
		}
	default:
		fail(404, "Нет такого действия.")
	}
}
func (a *wizard) handler() http.Handler {
	ui, _ := fs.Sub(desktop, "ui")
	web, _ := fs.Sub(assets.Files, "web")
	panel := http.StripPrefix("/panel/", http.FileServer(http.FS(web)))
	files := http.FileServer(http.FS(ui))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Cache-Control", "no-store")
		h.Set("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; font-src 'self'; manifest-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Cross-Origin-Resource-Policy", "same-origin")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("X-Frame-Options", "DENY")
		if r.Host != a.host || (r.Header.Get("Origin") != "" && r.Header.Get("Origin") != "http://"+a.host) || r.URL.RawQuery != "" || r.URL.RawPath != "" {
			w.WriteHeader(403)
			return
		}
		path := r.URL.Path
		if strings.HasPrefix(path, "/api/") {
			a.api(w, r)
			return
		}
		if r.Method != "GET" {
			w.WriteHeader(405)
			return
		}
		// Avoid incorrect .js and .css associations from the Windows registry.
		switch {
		case strings.HasSuffix(path, ".js"):
			h.Set("Content-Type", "text/javascript; charset=utf-8")
		case strings.HasSuffix(path, ".css"):
			h.Set("Content-Type", "text/css; charset=utf-8")
		}
		switch path {
		case "/", "/style.css", "/app.js":
			files.ServeHTTP(w, r)
		case "/panel/platform.json":
			h.Set("Content-Type", "application/json")
			fmt.Fprint(w, `{"platform":"stock","desktop":true,"model":"Xiaomi BE7000","version":"0.2.1 Preview"}`)
		case "/licenses/Manrope.txt", "/licenses/Lucide.txt":
			http.FileServer(http.FS(assets.Files)).ServeHTTP(w, r)
		default:
			item, found := strings.CutPrefix(path, "/panel/")
			if !found || strings.Contains(item, "/") || (item != "" && !fs.ValidPath(item)) {
				w.WriteHeader(404)
				return
			}
			panel.ServeHTTP(w, r)
		}
	})
}
func main() {
	if len(os.Args) > 1 {
		if len(os.Args) != 2 || os.Args[1] != "--self-test" {
			os.Exit(2)
		}
		_, err := desktop.ReadFile("ui/index.html")
		if err != nil || !validModule(module) || parseInitInfo([]byte(`{"code":0,"hardware":"RC06","romversion":"1.1.41"}`)).State != "stock" {
			os.Exit(1)
		}
		_ = gateways() // exercise the native Windows adapter API, without packets
		return
	}
	listener, e := net.Listen("tcp4", "127.0.0.1:0")
	if e != nil {
		alert("Не удалось открыть локальный порт мастера.")
		return
	}
	defer listener.Close()
	a := newWizard(listener.Addr().String())
	server := http.Server{Handler: a.handler(), ReadHeaderTimeout: 3 * time.Second, ReadTimeout: 5 * time.Second, WriteTimeout: 50 * time.Second, IdleTimeout: 20 * time.Second, MaxHeaderBytes: 16 << 10}
	go func() {
		if e := server.Serve(listener); e != nil && e != http.ErrServerClosed {
			select {
			case a.done <- struct{}{}:
			default:
			}
		}
	}()
	launch("http://" + a.host + "/#" + a.token)
	tick := time.NewTicker(10 * time.Second)
	defer tick.Stop()
	for {
		select {
		case <-a.done:
		case <-tick.C:
			a.mu.Lock()
			idle := time.Since(a.last) > 10*time.Minute
			a.mu.Unlock()
			if !idle {
				continue
			}
		}
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		_ = server.Shutdown(ctx)
		cancel()
		a.mu.Lock()
		a.stop()
		a.mu.Unlock()
		return
	}
}
