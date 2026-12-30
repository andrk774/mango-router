package main

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io/fs"
	"net/http"
	"os"
	"runtime"
	"time"

	assets "mango.local/router"
)

const address = "127.0.0.1:8787"

func handler(p probe, version, token string) http.Handler {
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
		case "/api/status":
			if token == "" || subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte("Bearer "+token)) != 1 {
				w.WriteHeader(401)
				return
			}
			info, err := p.snapshot(version)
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
	if len(os.Args) != 2 || (os.Args[1] != "check" && os.Args[1] != "serve") {
		fmt.Fprintln(os.Stderr, "Использование: mango-be7000 check | serve")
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
	var b [24]byte
	if _, err = rand.Read(b[:]); err != nil {
		os.Exit(1)
	}
	token := hex.EncodeToString(b[:])
	fmt.Println("Локальный адрес http://"+address+"/  •  Только чтение\nВременный ключ входа на время работы процесса", token)
	server := http.Server{Addr: address, Handler: handler(p, v, token), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second, WriteTimeout: 12 * time.Second, IdleTimeout: 30 * time.Second, MaxHeaderBytes: 1 << 14}
	if err = server.ListenAndServe(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
