package main

import (
	"io/fs"
	"strings"
	"testing"
	"testing/fstest"
)

type changingRoutes struct {
	fstest.MapFS
	reads int
	churn bool
}

func (f *changingRoutes) Open(name string) (fs.File, error) {
	if name == "proc/net/route" {
		f.reads++
		if f.reads == 2 || (f.churn && f.reads%2 == 0) {
			row := f.MapFS[name]
			row.Data = []byte(strings.ReplaceAll(string(row.Data), "0 0 5 ", "0 0 50 "))
		} else if f.churn {
			row := f.MapFS[name]
			row.Data = []byte(strings.ReplaceAll(string(row.Data), "0 0 50 ", "0 0 5 "))
		}
	}
	return f.MapFS.Open(name)
}

func TestConsistentStatus(t *testing.T) {
	p := fixture()
	files := p.files.(fstest.MapFS)
	files["proc/meminfo"].Data = []byte("MemTotal: 1024000 B\nMemAvailable: 400 KiB\n")
	files["proc/self/status"] = &fstest.MapFile{Data: []byte("VmHWM: 123456 bytes\n")}
	f := &changingRoutes{MapFS: files}
	p.files = f
	s, e := p.snapshot("1")
	if e != nil || s.Used != 600*1024 || s.Peak != 123456 || f.reads != 4 || s.WAN.Name != "eth1" || *s.WAN.RX != 392 || s.Cores < 1 {
		t.Fatal(s, e, f.reads)
	}
	f.churn = true
	if _, e := p.snapshot("1"); e == nil || f.reads != 10 {
		t.Fatal(e, f.reads)
	}
	p.files = files
	files["proc/meminfo"].Data = []byte("MemTotal: 1024000 kbit\nMemAvailable: 400 kB\n")
	if _, e := p.snapshot("1"); e == nil {
		t.Fatal("unknown units")
	}
}
func TestOrderingAndLocale(t *testing.T) {
	p := fixture()
	files := p.files.(fstest.MapFS)
	raw := strings.Split(string(files["proc/net/route"].Data), "\n")
	files["proc/net/route"].Data = []byte(strings.Join([]string{raw[0], raw[2], raw[1]}, "\n"))
	for _, loc := range []string{"en_US.UTF-8", "zh_CN.UTF-8"} {
		t.Setenv("LC_ALL", loc)
		s, e := p.snapshot("1")
		if e != nil || s.Uptime != 987.2 || s.Routes[0].Name != "eth1" || s.WAN.Name != "wan0" {
			t.Fatal(s, e)
		}
	}
}
