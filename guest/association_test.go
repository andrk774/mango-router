package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"runtime"
	"strings"
	"syscall"
	"testing"
	"time"
)

const clientID = "02:00:00:11:22:AA"

func TestStationSignalDBM(t *testing.T) {
	for _, v := range []struct {
		input string
		want  int
	}{
		{"signal: -48 [-48, -56] dBm\n signal avg: -50 dBm", -48},
		{"signal: -127 dBm", -127},
		{"signal: -1 dBm", -1},
		{"signal: -128 dBm", 0},
		{"signal: 0 dBm", 0},
		{"signal: 50 dBm", 0},
		{"signal: -78 mW", 0},
		{"signal: 100000000000000000000 dBm", 0},
		{"signal avg: -63 dBm", 0},
	} {
		rows := stations("Station "+clientID+" (on phy0-ap0)\n\t"+v.input+"\n\ttx bytes: 34\nStation 02:00:00:00:00:01 (on phy0-ap0)", "phy0-ap0")
		if len(rows) != 2 || rows[0].Stats["tx"] != 34 || rows[1].Signal != nil || (rows[0].Signal == nil) != (v.want == 0) || (v.want != 0 && *rows[0].Signal != v.want) {
			t.Errorf("unexpected signal for %q", v.input)
		}
	}
}

func TestStationSecurityEvidence(t *testing.T) {
	const flags = "flags=[ASSOC][AUTHORIZED][MFP]\n"
	const key = "dot11RSNAStatsSelectedAKMSuite="
	const assoc = clientID + "\n" + flags
	for _, v := range []struct {
		reply, expectSAE string
		expectPMF        bool
	}{
		{strings.ToLower(clientID) + "\n" + flags + key + "00-0f-ac-8\n", "true", true},
		{assoc + "AKMSuiteSelector=00-0f-ac-8", "true", true},
		{assoc + "AKMSuiteSelector=00-0f-ac-2", "false", true},
		{assoc + "AKMSuiteSelector=00-0f-ac-2\n" + key + "00-0f-ac-8", "unknown", false},
		{assoc + key + "00-0F-AC-9\n", "true", true},
		{clientID + "\r\nflags=[AUTHORIZED][ASSOC]\r\n" + key + "00-0f-ac-2\r\n", "false", false},
		{assoc + key + "00-0f-ac-4", "false", true},
		{assoc + key + "00-0f-ac-6", "false", true},
		{assoc + key + "00-0f-ac-1", "unknown", true},
		{assoc, "unknown", true},
		{assoc + key + "00-0f-ac-80", "unknown", true},
		{assoc + key + "00-0f-ac-8\n" + key + "00-0f-ac-2", "unknown", false},
		{assoc + key + "00-0f-ac-8\nflags=[AUTH]", "unknown", false},
		{"02:00:00:11:22:AB\n" + flags + key + "00-0f-ac-8", "unknown", false},
		{clientID + "\nflags=[ASSOC][AUTH][MFP]\n" + key + "00-0f-ac-8", "unknown", false},
		{clientID + "\nflags=[AUTHORIZED][ASSOC_REQ_OK]\n" + key + "00-0f-ac-8", "unknown", false},
		{clientID + "\n" + "02:00:00:11:22:AB\n" + flags + key + "00-0f-ac-8", "unknown", false},
		{clientID + "\nflags=invalid[AUTHORIZED][ASSOC]\n" + key + "00-0f-ac-8", "unknown", false},
		{"FAIL\n", "unknown", false},
	} {
		sae, pmf := association(v.reply, clientID)
		got := "unknown"
		if sae != nil {
			got = fmt.Sprint(*sae)
		}
		if got != v.expectSAE || (pmf != nil) != v.expectPMF || pmf != nil && !*pmf {
			t.Errorf("unexpected security observation for %q", v.reply)
		}
	}
}

func mockStationSocket(t *testing.T) (*net.UnixConn, string) {
	t.Helper()
	if runtime.GOOS != "linux" {
		t.Skip("abstract unixgram addresses require Linux")
	}
	prefix := fmt.Sprintf("@mango-test-sta-%d-%d-", os.Getpid(), time.Now().UnixNano())
	conn, err := net.ListenUnixgram("unixgram", &net.UnixAddr{Name: prefix + "phy0-ap0", Net: "unixgram"})
	if errors.Is(err, syscall.EPERM) {
		t.Skip("sandbox forbids the abstract Unix socket fixture")
	}
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close() })
	if err = conn.SetDeadline(time.Now().Add(time.Second)); err != nil {
		t.Fatal(err)
	}
	return conn, prefix
}

func TestAssociationLocalOnly(t *testing.T) {
	socket, prefix := mockStationSocket(t)
	done := make(chan error, 1)
	go func() {
		var buf [64]byte
		n, peer, err := socket.ReadFromUnix(buf[:])
		if err == nil && string(buf[:n]) != "STA "+clientID {
			err = fmt.Errorf("unexpected message")
		}
		if err == nil {
			reply := clientID + "\nflags=[ASSOC][AUTHORIZED][MFP]\ndot11RSNAStatsSelectedAKMSuite=00-0f-ac-2\nextra=DO-NOT-SAVE\n"
			_, err = socket.WriteToUnix([]byte(reply), peer)
		}
		done <- err
	}()
	rows := []station{{AP: "phy0-ap0", MAC: "bad\n"}, {AP: "phy0-ap0", MAC: "FF:FF:FF:FF:FF:FF"}, {AP: "../phy0-ap0", MAC: clientID}, {AP: "phy0-ap0", MAC: clientID}}
	readAssociations(context.Background(), rows, prefix)
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	b, err := json.Marshal(rows[3])
	if err != nil || string(b) != `{"mac":"02:00:00:11:22:AA","ap":"phy0-ap0","stats":null,"sae":false,"pmf":true}` {
		t.Fatal("unexpected observation payload")
	}
	for _, row := range rows[:3] {
		if row.SAE != nil || row.PMF != nil {
			t.Fatal("invalid station")
		}
	}
}

func TestAssociationTimeout(t *testing.T) {
	_, prefix := mockStationSocket(t)
	rows := make([]station, 64)
	for i := range rows {
		rows[i] = station{AP: "phy0-ap0", MAC: clientID}
	}
	start := time.Now()
	readAssociations(context.Background(), rows, prefix)
	elapsed := time.Since(start)
	if elapsed < 100*time.Millisecond || elapsed > time.Second {
		t.Errorf("unexpected aggregate timeout %v", elapsed)
	}
	for _, row := range rows {
		if row.SAE != nil || row.PMF != nil {
			t.Fatal("timeout must leave evidence unknown")
		}
	}
}

func TestDelayedStationReply(t *testing.T) {
	socket, prefix := mockStationSocket(t)
	done := make(chan error, 1)
	go func() {
		var buf [64]byte
		_, peer, err := socket.ReadFromUnix(buf[:])
		if err == nil {
			time.Sleep(60 * time.Millisecond)
			_, err = socket.WriteToUnix([]byte(clientID+"\nflags=[ASSOC][AUTHORIZED][MFP]\nAKMSuiteSelector=00-0f-ac-8\n"), peer)
		}
		done <- err
	}()
	rows := []station{{AP: "phy0-ap0", MAC: clientID}}
	readAssociations(context.Background(), rows, prefix)
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if rows[0].SAE == nil || !*rows[0].SAE || rows[0].PMF == nil || !*rows[0].PMF {
		t.Fatal("missing evidence for delayed reply")
	}
}
