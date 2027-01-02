package main

import (
	"bytes"
	"encoding/json"
	"io"
	"strings"
	"testing"
	"testing/fstest"
	"time"
)

func runStream(t *testing.T, p probe, input string, wantOK bool) string {
	t.Helper()
	var out bytes.Buffer
	ok := stream(p, strings.NewReader(input), &out, time.Minute, func() { t.Error("unexpected timeout") })
	if ok != wantOK {
		t.Fatalf("stream result %t, want %t", ok, wantOK)
	}
	return out.String()
}

func TestStreamStatus(t *testing.T) {
	p := fixture()
	files := p.files.(fstest.MapFS)
	files["etc/rom_version"] = &fstest.MapFile{Data: []byte("ROM_VERSION=1.1.22\nHARDWARE=rc06\n")}
	files["etc/config/xiaoqiang"].Data = append(files["etc/config/xiaoqiang"].Data, []byte("option password 'private-value'\n")...)
	start := time.Now().UnixNano()
	resp := runStream(t, p, "status\nstatus\n", true)
	if strings.Contains(resp, "private-value") {
		t.Fatal("configuration leaked")
	}
	lines := strings.Split(resp, "\n")
	if len(lines) != 3 || lines[2] != "" {
		t.Fatal("expected exactly two newline-terminated replies")
	}
	for _, line := range lines[:2] {
		var s status
		if err := json.Unmarshal([]byte(line), &s); err != nil {
			t.Fatal(err)
		}
		if s.At < start || s.At > time.Now().UnixNano() || s.OS != "Xiaomi 1.1.22 · RC06" ||
			s.Model != "Xiaomi BE7000" || s.Used != 600*1024 || s.WAN.Name != "wan0" ||
			len(s.Devices) != 1 || s.Devices[0].Name != "Test-PC" {
			t.Fatal("invalid status")
		}
	}
}

func TestStreamIdentity(t *testing.T) {
	for _, tc := range []struct{ path, content string }{
		{"arch", "amd64"},
		{"etc/rom_version", "ROM_VERSION=1.1.23"},
		{"etc/rom_version", "1.1.23"},
		{"etc/rom_version", "option 'ROM' 'unknown'"},
		{"etc/rom_version", "HARDWARE=RC05"},
		{"etc/config/xiaoqiang", "HARDWARE=RC06\nROM=1.1.22\nROM=1.1.41"},
		{"proc/xiaoqiang/model", "RC06X"},
		{"proc/meminfo", "MemTotal: 1000 kB"},
	} {
		p := fixture()
		if tc.path == "arch" {
			p.arch = tc.content
		} else {
			p.files.(fstest.MapFS)[tc.path] = &fstest.MapFile{Data: []byte(tc.content)}
		}
		if runStream(t, p, "status\n", false) != "" {
			t.Errorf("unexpected output for invalid %s", tc.path)
		}
	}
	p := fixture()
	files := p.files.(fstest.MapFS)
	files["etc/config/xiaoqiang"].Data = []byte("ROM=1.1.22\n")
	files["proc/xiaoqiang/model"] = &fstest.MapFile{Data: []byte("BE7000")}
	if runStream(t, p, "status\n", false) != "" {
		t.Fatal("model without revision")
	}
	files["proc/xiaoqiang/model"].Data = []byte("RC06\x00")
	if runStream(t, p, "status\n", true) == "" {
		t.Fatal("missing response for verified proc model")
	}
}

func TestStreamFraming(t *testing.T) {
	p := fixture()
	if runStream(t, p, "", true) != "" {
		t.Fatal("unexpected greeting")
	}
	for _, cmd := range []string{"\n", "status", "status\r\n", "status \n", "STATUS\n", "status\x00\n", strings.Repeat("x", 1024) + "\nstatus\n"} {
		if runStream(t, p, cmd, false) != "" {
			t.Error("unexpected response to malformed request")
		}
	}
	if strings.Count(runStream(t, p, "status\ninvalid\nstatus\n", false), "\n") != 1 {
		t.Fatal("expected termination on first malformed request")
	}
}

func TestStreamIdle(t *testing.T) {
	in, writer := io.Pipe()
	defer writer.Close()
	defer in.Close()
	stopped := make(chan bool, 1)
	p := fixture()
	go func() {
		stopped <- stream(p, in, io.Discard, 25*time.Millisecond, func() { in.Close() })
	}()
	select {
	case ok := <-stopped:
		if ok {
			t.Fatal("idle timeout reported clean EOF")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("idle monitor failed to stop")
	}
}
