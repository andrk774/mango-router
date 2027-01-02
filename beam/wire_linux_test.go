package main

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// Run with MANGO_WIRE_TEST=1 go test -count=1 ./beam. Cross-compilation
// and ordinary Go-only runs don't need a native C++ toolchain.
func TestMangoPair(t *testing.T) {
	if os.Getenv("MANGO_WIRE_TEST") != "1" {
		t.Skip("set MANGO_WIRE_TEST=1 to build and exercise the C5 protocol adapter")
	}
	unavailable := func(reason string) {
		t.Helper()
		if ci := os.Getenv("CI"); ci != "" && ci != "false" {
			t.Fatal(reason)
		}
		t.Skip(reason)
	}
	compiler, err := exec.LookPath("g++")
	if err != nil {
		unavailable("g++ is required for the C5 host test")
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	tmp := t.TempDir()
	probe := exec.CommandContext(ctx, compiler, "-x", "c++", "-", "-lcrypto", "-o", filepath.Join(tmp, "check"))
	probe.Stdin = strings.NewReader("#include <openssl/hmac.h>\nint main(){return EVP_sha256()==nullptr;}")
	if out, err := probe.CombinedOutput(); err != nil {
		unavailable("C5 host test requires OpenSSL development headers and libcrypto: " + err.Error() + " " + string(out))
	}
	adapter := filepath.Join(tmp, "c5")
	build := exec.CommandContext(ctx, compiler, "-std=c++17", "-Wall", "-Wextra", "-Werror", "../esp32c5/tests/wire.cpp", "-lcrypto", "-o", adapter)
	if out, err := build.CombinedOutput(); err != nil {
		t.Fatalf("build C5 host adapter: %v\n%s", err, out)
	}

	key := make([]byte, 32)
	for i := range key {
		key[i] = byte(i)
	}
	service := newGuard(false, time.Now().Add(-30*time.Second))
	handler := service.receiver("guard1", key)
	encoded, err := exec.CommandContext(ctx, adapter).Output()
	if err != nil {
		t.Fatalf("C5 encode: %v", err)
	}
	body, signature, ok := strings.Cut(strings.TrimSuffix(string(encoded), "\n"), "\n")
	if !ok || len(signature) != 64 || len(body) > packetLimit {
		t.Fatal("unexpected C5 frame")
	}
	submit := func() *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "http://192.168.1.1:8791/v1/guard", strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Mango-Signature", signature)
		res := httptest.NewRecorder()
		handler.ServeHTTP(res, req)
		return res
	}
	reply := submit()
	if reply.Code != http.StatusOK || reply.Header().Get("Content-Length") != "64" || reply.Body.Len() != 64 {
		t.Fatalf("unexpected receipt: status %d, %d bytes", reply.Code, reply.Body.Len())
	}
	verify := func(ack string) error {
		check := exec.CommandContext(ctx, adapter, "--verify")
		check.Stdin = strings.NewReader(signature + ack)
		return check.Run()
	}
	if err := verify(reply.Body.String()); err != nil {
		t.Fatalf("C5 rejected receiver receipt: %v", err)
	}
	var exit *exec.ExitError
	if err := verify(strings.Repeat("0", 64)); !errors.As(err, &exit) || exit.ExitCode() != 3 {
		t.Fatalf("expected C5 to reject a bad receipt, got %v", err)
	}
	if duplicate := submit(); duplicate.Code != http.StatusConflict {
		t.Fatalf("replayed packet returned %d", duplicate.Code)
	}
	s := service.snapshot()
	if !s.Online || s.Last == nil || s.Last.Channel != 40 || s.Last.RSSI != -79 || s.Last.Drops != 2 || s.Last.Uptime != 80 || s.Last.Seq != 1 {
		t.Fatal("receiver lost the C5 observation")
	}
}
