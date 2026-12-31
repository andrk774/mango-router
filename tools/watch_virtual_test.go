//go:build linux && arm64 && mango_qemu

package main

import (
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"
)

// Record transitions only after the kernel has acknowledged each route
// replacement. Guest scheduling jitter must not cause an unnoticed change.
func TestVirtualRoutes(t *testing.T) {
	model, err := os.ReadFile("/proc/device-tree/model")
	if err != nil || strings.TrimRight(string(model), "\x00") != "linux,dummy-virt" || os.Getenv("MANGO_GUEST") != "disposable" {
		t.Fatal("Use tests/arm64_lab.py in a disposable QEMU guest")
	}
	var rows []sample
	boot := ""
	for n := 0; n < 21; n++ {
		dev, path := "eth1", "main"
		if n%2 == 1 {
			dev, path = "wwan0", "reserve"
		}
		if err := exec.Command("/sbin/ip", "route", "replace", "default", "dev", dev).Run(); err != nil {
			t.Fatal(err)
		}
		if n > 0 {
			time.Sleep(time.Second)
		}
		row, id, err := collect("/", "eth1", "wwan0", time.Now().Unix(), boot)
		if err != nil || row.Path != path || row.Restart {
			t.Fatal(err, row)
		}
		rows = append(rows, row)
		boot = id
	}
	result, err := analyze(rows, rows[len(rows)-1].Time-rows[0].Time, 8)
	if err != nil || result.Changes != 10 || result.Returns != 10 || result.LostCycles != 0 {
		t.Fatal(err, result)
	}
	t.Logf("virtual route observations %+v", result)
}
