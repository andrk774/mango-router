//go:build linux

package main

import (
	"crypto/sha256"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// Substitute procfs and /tmp in the real transfer script. A tiny local test
// program stands in for the separately tested ARM64 binary. No network.
func TestIsolatedTransfer(t *testing.T) {
	payload := []byte("#!/bin/sh\nwhile read -r line && [ \"$line\" = status ]; do echo '" + sample + "'; done\n")
	for _, mode := range []string{"ok", "changed", "corrupt", "different", "ambiguous", "not-ram", "low-memory"} {
		t.Run(mode, func(t *testing.T) {
			temp := t.TempDir()
			if strings.ContainsAny(temp, " \\'\"$") {
				t.Skip("need shell-safe temp directory for synthetic fixture")
			}
			write := func(name, body string) {
				path := filepath.Join(temp, name)
				if e := os.MkdirAll(filepath.Dir(path), 0700); e != nil {
					t.Fatal(e)
				}
				if e := os.WriteFile(path, []byte(body), 0600); e != nil {
					t.Fatal(e)
				}
			}
			label := "option HARDWARE 'RC06'\noption ROM '1.1.41'\n"
			if mode == "different" {
				label = strings.Replace(label, "RC06", "R3600", 1)
			}
			if mode == "ambiguous" {
				label += "option ROM '1.2.3'\n"
			}
			write("etc/config/xiaoqiang", label)
			for _, f := range []string{"proc/uptime", "proc/loadavg", "proc/net/route", "proc/net/dev", "tmp/keep"} {
				write(f, "")
			}
			fs := "tmpfs"
			if mode == "not-ram" {
				fs = "ubifs"
			}
			write("proc/mounts", "tmpfs "+temp+"/tmp "+fs+" rw 0 0\n")
			free := "60000"
			if mode == "low-memory" {
				free = "300"
			}
			write("proc/meminfo", "MemAvailable: "+free+" kB\n")
			sum := fmt.Sprintf("%x", sha256.Sum256(payload))
			if mode == "corrupt" {
				sum = strings.Repeat("0", 64)
			}
			script := strings.NewReplacer("@SIZE@", fmt.Sprint(len(payload)), "@DIGEST@", sum, "/tmp", temp+"/tmp", "/proc/", temp+"/proc/", "/etc/", temp+"/etc/").Replace(bootstrap)
			script = "uname(){ echo aarch64; }\ndf(){ echo 'tmpfs 100000 1000 99000 1% " + temp + "/tmp'; }\n" + script
			version := "1.1.41"
			if mode == "changed" {
				version = "1.1.42"
			}
			s, e := attach(exec.Command("/bin/sh", "-c", script), version, payload)
			if mode == "ok" {
				if e != nil {
					t.Fatal(e)
				}
				line, err := s.snapshot()
				s.close()
				if err != nil || strings.TrimSpace(string(line)) != sample {
					t.Fatal("status", err)
				}
			} else if e == nil {
				s.close()
				t.Fatal("unsafe conditions accepted")
			}
			files, e := os.ReadDir(filepath.Join(temp, "tmp"))
			if e != nil || len(files) != 1 || files[0].Name() != "keep" {
				t.Error("temporary files leaked", files, e)
			}
		})
	}
}
