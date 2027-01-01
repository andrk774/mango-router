//go:build linux && arm64 && mango_qemu

package main

import (
	"bytes"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"testing"
	"time"
)

var exampleFile = bytes.Repeat([]byte("local-data-stream!"), 6000)

func TestFieldService(t *testing.T) {
	isolated(t)
	printer := &virtualPrinter{accepted: func() { os.WriteFile("/tmp/accepted", []byte("1"), 0600) }}
	go http.ListenAndServe("198.51.100.2:631", printer)
	server, err := net.Listen("tcp4", "198.51.100.2:9918")
	if err != nil {
		t.Fatal(err)
	}
	defer server.Close()
	go func() {
		for {
			c, err := server.Accept()
			if err != nil {
				return
			}
			go func() {
				defer c.Close()
				if _, err := os.Stat("/tmp/interleave"); err == nil {
					for i := 0; i < len(exampleFile); i += 1200 {
						if _, err = c.Write(exampleFile[i : i+1000]); err != nil {
							return
						}
						time.Sleep(2 * time.Millisecond)
						if _, err = c.Write(exampleFile[i+1000 : i+1200]); err != nil {
							return
						}
					}
					return
				}
				for i := 0; i < len(exampleFile); i += 6000 {
					if i%12000 == 0 {
						time.Sleep(10 * time.Millisecond)
					}
					if _, err := c.Write(exampleFile[i : i+6000]); err != nil {
						return
					}
				}
			}()
		}
	}()
	sink, err := net.ListenPacket("udp4", "198.51.100.2:9917")
	if err != nil {
		t.Fatal(err)
	}
	defer sink.Close()
	for {
		var buf [1200]byte
		if _, _, err := sink.ReadFrom(buf[:]); err != nil {
			t.Fatal(err)
		}
	}
}
func TestFieldPrint(t *testing.T) {
	isolated(t)
	c := localClient()
	target := "http://198.51.100.2:631"
	role := os.Getenv("FIELD")
	if role == "owner" {
		if err := operation(c, target, 11); err != nil {
			t.Fatal(err)
		}
		if err := operation(c, target, 2); err != nil {
			t.Fatal(err)
		}
		if err := operation(c, target, 10); err != nil {
			t.Fatal(err)
		}
	} else if err := operation(c, target, 2); err == nil {
		t.Fatal("unexpected guest print")
	}
	fmt.Println("PASS IPP", role)
}
func TestFieldReceive(t *testing.T) {
	isolated(t)
	p, err := net.InterfaceByName("peer")
	if err != nil {
		t.Fatal(err)
	}
	sub, err := net.ListenMulticastUDP("udp4", p, &net.UDPAddr{IP: net.ParseIP("239.12.12.12"), Port: 9915})
	if err != nil {
		t.Fatal(err)
	}
	defer sub.Close()
	sub.SetReadDeadline(time.Now().Add(5 * time.Second))
	role := os.Getenv("FIELD")
	var b [20]byte
	n, _, err := sub.ReadFromUDP(b[:])
	if role == "owner" && (err != nil || string(b[:n]) != "lesson") {
		t.Fatal(err)
	}
	if role == "visitors" {
		timeout, ok := err.(net.Error)
		if !ok || !timeout.Timeout() {
			t.Fatal("unexpected traffic", err)
		}
	}
	fmt.Println("PASS multicast", role, n)
}
func TestFieldTV(t *testing.T) {
	isolated(t)
	c, err := net.Dial("udp4", "239.12.12.12:9915")
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	if _, err := c.Write([]byte("lesson")); err != nil {
		t.Fatal(err)
	}
}
func TestFieldTransfer(t *testing.T) {
	isolated(t)
	mode := os.Getenv("FIELD")
	if mode == "busy" {
		done := make(chan struct{})
		defer close(done)
		c, err := net.Dial("udp4", "198.51.100.2:9917")
		if err != nil {
			t.Fatal(err)
		}
		defer c.Close()
		go func() {
			tick := time.NewTicker(8 * time.Millisecond)
			defer tick.Stop()
			for {
				select {
				case <-tick.C:
					c.Write(make([]byte, 1000))
				case <-done:
					return
				}
			}
		}()
		time.Sleep(300 * time.Millisecond)
	}
	start := time.Now()
	c, err := net.DialTimeout("tcp4", "198.51.100.2:9918", 5*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	c.SetReadDeadline(time.Now().Add(15 * time.Second))
	got, err := io.ReadAll(c)
	if err != nil || !bytes.Equal(got, exampleFile) {
		t.Fatal("wrong file", len(got), err)
	}
	fmt.Printf("PASS TCP %s %.1f kbit/s\n", mode, 8*float64(len(got))/1000/time.Since(start).Seconds())
}
func TestFieldConnections(t *testing.T) {
	isolated(t)
	l, e := net.Listen("tcp4", "127.0.0.1:9797")
	if e != nil {
		t.Fatal(e)
	}
	defer l.Close()
	go func() {
		c, e := l.Accept()
		if e == nil {
			io.Copy(c, c)
			c.Close()
		}
	}()
	prior, e := net.DialTimeout("tcp4", l.Addr().String(), 2*time.Second)
	if e != nil {
		t.Fatal(e)
	}
	defer prior.Close()
	check := func() {
		prior.SetDeadline(time.Now().Add(time.Second))
		if _, e := prior.Write([]byte{42}); e != nil {
			t.Fatal(e)
		}
		var b [1]byte
		if _, e := io.ReadFull(prior, b[:]); e != nil || b[0] != 42 {
			t.Fatal("established connection failed", e)
		}
	}
	check()
	if newer, err := net.DialTimeout("tcp4", l.Addr().String(), 400*time.Millisecond); err == nil {
		newer.Close()
		t.Fatal("unexpected second connection")
	}
	check()
	fmt.Println("PASS conntrack, original connection retained")
}
