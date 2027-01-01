package main

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net"
	"net/http"
	"os"
	"os/signal"
	"runtime"
	"syscall"
	"time"

	assets "mango.local/router"
)

const address = "127.0.0.1:8787"

func handler(p probe, version, token string) http.Handler {
	return (&monitor{p: p, version: version}).handler(token)
}
func (m *monitor) handler(token string) http.Handler {
	web, _ := fs.Sub(assets.Files, "web")
	files := http.FileServer(http.FS(web))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Cache-Control", "no-store")
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("X-Frame-Options", "DENY")
		h.Set("Cross-Origin-Resource-Policy", "same-origin")
		if r.Host != address || (r.Header.Get("Origin") != "" && r.Header.Get("Origin") != "http://"+address) {
			w.WriteHeader(403)
			return
		}
		if r.Method != "GET" && r.Method != "HEAD" {
			w.WriteHeader(405)
			return
		}
		switch r.URL.Path {
		case "/health":
			w.WriteHeader(204)
		case "/api/status":
			if token == "" || subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte("Bearer "+token)) != 1 {
				w.WriteHeader(401)
				return
			}
			info, err := m.get(r.Context())
			if err == tooMany {
				h.Set("Retry-After", "3")
				w.WriteHeader(429)
				return
			}
			if err != nil {
				w.WriteHeader(503)
				return
			}
			h.Set("Content-Type", "application/json")
			json.NewEncoder(w).Encode(info)
		case "/platform.json":
			h.Set("Content-Type", "application/json")
			fmt.Fprint(w, `{"platform":"stock","model":"Xiaomi BE7000","version":"0.1.0 Preview"}`)
		default:
			// Allow embedded flat assets only. No directory traversal or OS files.
			path := r.URL.Path
			if path != "/" {
				if len(path) < 2 || !fs.ValidPath(path[1:]) {
					w.WriteHeader(404)
					return
				}
				if _, err := fs.Stat(web, path[1:]); err != nil {
					w.WriteHeader(404)
					return
				}
			}
			files.ServeHTTP(w, r)
		}
	})
}
func main() {
	if len(os.Args) < 2 || len(os.Args) > 3 || (os.Args[1] != "check" && os.Args[1] != "serve") || len(os.Args) == 3 && os.Args[1] != "serve" {
		fmt.Fprintln(os.Stderr, "Использование: mango-be7000 check | serve [10m]")
		os.Exit(2)
	}
	p := probe{os.DirFS("/"), runtime.GOARCH}
	v, err := p.check()
	if err != nil {
		fmt.Fprintln(os.Stderr, "Проверка не пройдена.", err)
		os.Exit(1)
	}
	fmt.Println("RC06 · ARM64 · ROM", v, "· источники телеметрии доступны. Нужна сверка показаний с Xiaomi.")
	if os.Args[1] == "check" {
		return
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if len(os.Args) == 3 {
		lifetime, e := time.ParseDuration(os.Args[2])
		if e != nil || lifetime <= 0 {
			fmt.Fprintln(os.Stderr, "Нужна положительная длительность")
			os.Exit(2)
		}
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, lifetime)
		defer cancel()
	}
	if err = runServer(ctx, p, v, address, os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
func invitation(out *os.File, token string) error {
	stat, err := out.Stat()
	if err != nil || stat.Mode()&os.ModeCharDevice == 0 {
		return errors.New("ключ входа доступен только в терминале")
	}
	_, err = fmt.Fprintln(out, "Локальный адрес http://"+address+"/  •  Только чтение\nВременный ключ входа на время работы процесса", token)
	return err
}
func runServer(ctx context.Context, p probe, v, addr string, out *os.File) error {
	listener, err := net.Listen("tcp", addr)
	if err != nil {
		return err
	}
	defer listener.Close()
	var b [24]byte
	if _, err = rand.Read(b[:]); err != nil {
		return err
	}
	token := hex.EncodeToString(b[:])
	if err = invitation(out, token); err != nil {
		return err
	}
	m := &monitor{p: p, version: v}
	server := http.Server{Handler: m.handler(token), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second, WriteTimeout: 12 * time.Second, IdleTimeout: 30 * time.Second, MaxHeaderBytes: 1 << 14}
	done := make(chan error, 1)
	go func() { done <- server.Serve(listener) }()
	select {
	case err = <-done:
		return err
	case <-ctx.Done():
		deadline, cancel := context.WithTimeout(context.Background(), 12*time.Second)
		defer cancel()
		err = server.Shutdown(deadline)
		if err != nil {
			server.Close()
		}
		<-done
		fmt.Fprintln(os.Stderr, "Успешных чтений", m.success.Load(), "пропущено", m.skipped.Load())
		return err
	}
}
