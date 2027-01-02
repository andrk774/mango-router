package main

import (
	"context"
	"net"
	"os"
	"strconv"
	"strings"
	"sync/atomic"
	"time"
)

// Only two observations survive this call. An absent field means unknown.
// Neither the AP's configuration nor a PSK connection establishes a client's
// ability or inability to use SAE on its next connection.
func association(reply, mac string) (sae, pmf *bool) {
	first, body, ok := strings.Cut(reply, "\n")
	if !ok || !strings.EqualFold(strings.TrimSuffix(first, "\r"), mac) || strings.ContainsRune(body, 0) {
		return nil, nil
	}
	var flags, suite string
	var seenFlags, seenSuite bool
	for _, line := range strings.Split(body, "\n") {
		key, value, ok := strings.Cut(strings.TrimSuffix(line, "\r"), "=")
		if !ok {
			if macPattern.MatchString(key) { // More than one station in the response.
				return nil, nil
			}
			continue
		}
		switch key {
		case "flags":
			if seenFlags {
				return nil, nil
			}
			seenFlags, flags = true, value
		case "dot11RSNAStatsSelectedAKMSuite", "AKMSuiteSelector":
			if seenSuite {
				return nil, nil
			}
			seenSuite, suite = true, strings.ToLower(value)
		}
	}
	if !strings.HasPrefix(flags, "[") || !strings.HasSuffix(flags, "]") ||
		!strings.Contains(flags, "[ASSOC]") || !strings.Contains(flags, "[AUTHORIZED]") {
		return nil, nil
	}
	yes, no := true, false
	if strings.Contains(flags, "[MFP]") {
		pmf = &yes
	}
	switch suite {
	case "00-0f-ac-8", "00-0f-ac-9": // SAE, FT-SAE
		sae = &yes
	case "00-0f-ac-2", "00-0f-ac-4", "00-0f-ac-6": // PSK, FT-PSK, PSK-SHA256
		sae = &no
	}
	return sae, pmf
}

var stationSerial atomic.Uint64

// All stations share one budget within the existing snapshot deadline.
// Only use br-lan radios and MACs enumerated by telemetry, never RPC parameters.
func readAssociations(parent context.Context, rows []station, prefix string) {
	ctx, cancel := context.WithTimeout(parent, 400*time.Millisecond)
	defer cancel()
	for i := range rows {
		if ctx.Err() != nil {
			return
		}
		row := &rows[i]
		if !deviceID.MatchString(row.AP) || !macPattern.MatchString(row.MAC) {
			continue
		}
		address, err := net.ParseMAC(row.MAC)
		if err != nil || len(address) != 6 || address[0]&1 != 0 || row.MAC == "00:00:00:00:00:00" {
			continue
		}
		row.SAE, row.PMF = queryAssociation(ctx, prefix+row.AP, row.MAC)
	}
}

func queryAssociation(parent context.Context, socket, mac string) (*bool, *bool) {
	ctx, cancel := context.WithTimeout(parent, 125*time.Millisecond)
	defer cancel()
	// An abstract Linux address leaves no socket file. Use a distinct address
	// for every request so a late reply cannot reach the next observation.
	name := "@mango-sta-" + strconv.Itoa(os.Getpid()) + "-" + strconv.FormatUint(stationSerial.Add(1), 10)
	dialer := net.Dialer{LocalAddr: &net.UnixAddr{Name: name, Net: "unixgram"}}
	conn, err := dialer.DialContext(ctx, "unixgram", socket)
	if err != nil {
		return nil, nil
	}
	defer conn.Close()
	limit, _ := ctx.Deadline()
	if conn.SetDeadline(limit) != nil {
		return nil, nil
	}
	if _, err := conn.Write([]byte("STA " + mac)); err != nil {
		return nil, nil
	}
	var buf [8193]byte
	n, err := conn.Read(buf[:])
	if err != nil || n == len(buf) {
		return nil, nil
	}
	return association(string(buf[:n]), mac)
}
