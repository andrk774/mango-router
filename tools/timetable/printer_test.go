package main

import (
	"bytes"
	"crypto/tls"
	"crypto/x509"
	"encoding/binary"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

// Minimal IPP 2.0 fixture, restricted to tests. No production network client.
func field(tag byte, key, value string) []byte {
	b := []byte{tag, byte(len(key) >> 8), byte(len(key))}
	b = append(b, key...)
	b = append(b, byte(len(value)>>8), byte(len(value)))
	return append(b, value...)
}
func header(code uint16) []byte {
	data := []byte{2, 0, byte(code >> 8), byte(code), 0, 0, 0, 1, 1}
	data = append(data, field(0x47, "attributes-charset", "utf-8")...)
	return append(data, field(0x48, "attributes-natural-language", "en")...)
}

const synthetic = "test-only\n"

type virtualPrinter struct {
	jobs     atomic.Int32
	lose     bool
	accepted func()
}

func (v *virtualPrinter) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	b, err := io.ReadAll(io.LimitReader(r.Body, 4096))
	if err != nil || len(b) < 10 || r.Method != "POST" || r.Header.Get("Content-Type") != "application/ipp" || !bytes.Equal(b[4:8], []byte{0, 0, 0, 1}) {
		http.Error(w, "bad request", 400)
		return
	}
	result := header(0)
	switch binary.BigEndian.Uint16(b[2:4]) {
	case 11:
		result = append(result, 4)
		result = append(result, field(0x49, "document-format-supported", "text/plain")...)
	case 2:
		if !bytes.HasSuffix(b, []byte("\x03"+synthetic)) {
			http.Error(w, "invalid test file", 400)
			return
		}
		v.jobs.Add(1)
		if v.accepted != nil {
			v.accepted()
		}
		if v.lose {
			conn, _, _ := w.(http.Hijacker).Hijack()
			conn.Close()
			return
		}
		fallthrough
	case 10:
		if v.jobs.Load() > 0 {
			result = append(result, 2)
			result = append(result, field(0x21, "job-id", "\x00\x00\x00\x01")...)
		}
	default:
		http.Error(w, "bad operation", 400)
		return
	}
	w.Header().Set("Content-Type", "application/ipp")
	w.Write(append(result, 3))
}
func operation(c *http.Client, url string, code uint16) error {
	data := append(header(code), field(0x45, "printer-uri", "ipp://printer.test/ipp")...)
	if code == 2 {
		data = append(data, field(0x49, "document-format", "text/plain")...)
		data = append(append(data, 3), synthetic...)
	} else {
		data = append(data, 3)
	}
	reply, err := c.Post(url, "application/ipp", bytes.NewReader(data))
	if err != nil {
		return err
	}
	defer reply.Body.Close()
	body, err := io.ReadAll(io.LimitReader(reply.Body, 4096))
	if err != nil || reply.StatusCode != 200 || reply.Header.Get("Content-Type") != "application/ipp" ||
		!bytes.HasPrefix(body, header(0)) || body[len(body)-1] != 3 {
		return errors.New("invalid IPP")
	}
	expected := field(0x21, "job-id", "\x00\x00\x00\x01")
	if code == 11 {
		expected = field(0x49, "document-format-supported", "text/plain")
	}
	if !bytes.Contains(body, expected) {
		return errors.New("missing IPP attributes")
	}
	return nil
}
func localClient() *http.Client {
	return &http.Client{Transport: &http.Transport{DisableKeepAlives: true}, Timeout: 2 * time.Second,
		CheckRedirect: func(r *http.Request, via []*http.Request) error { return http.ErrUseLastResponse }}
}
func TestVirtualPrinter(t *testing.T) {
	printer := &virtualPrinter{lose: true}
	service := httptest.NewServer(printer)
	defer service.Close()
	c := localClient()
	if e := operation(c, service.URL, 11); e != nil {
		t.Fatal(e)
	}
	if operation(c, service.URL, 2) == nil || operation(c, service.URL, 10) != nil || printer.jobs.Load() != 1 {
		t.Fatal("ambiguous job")
	}
	called := atomic.Int32{}
	sink := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { called.Add(1) }))
	defer sink.Close()
	fake := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/move" {
			http.Redirect(w, r, sink.URL, 307)
			return
		}
		w.Write([]byte("<html></html>"))
	}))
	defer fake.Close()
	if operation(c, fake.URL, 11) == nil || operation(c, fake.URL+"/move", 2) == nil || called.Load() != 0 {
		t.Fatal("followed redirect or accepted HTML")
	}
	secured := httptest.NewTLSServer(printer)
	defer secured.Close()
	pool := x509.NewCertPool()
	pool.AddCert(secured.Certificate())
	c.Transport = &http.Transport{TLSClientConfig: &tls.Config{RootCAs: pool, ServerName: "another.invalid"}}
	if operation(c, secured.URL, 2) == nil || printer.jobs.Load() != 1 {
		t.Fatal("accepted mismatched certificate")
	}
}
