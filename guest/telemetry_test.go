package main

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestRadioInputs(t *testing.T) {
	data := stations("Station aa:bb:cc:dd:ee:11 (on phy0-ap0)\n tx retries: 30\nrx bytes: 8000\ntx duration: 6706 us\nStation bad\ntx duration: 12", "phy0-ap0")
	if len(data) != 1 || data[0].MAC != "AA:BB:CC:DD:EE:11" || data[0].Stats["txUS"] != 6706 || data[0].Stats["retries"] != 30 {
		t.Fatal(data)
	}
	stats := survey("frequency: 2412 MHz\nchannel busy time: 600 ms\nfrequency: 2417 MHz [in use]\nchannel active time: 500 ms\nchannel transmit time: 42 ms\nfrequency: 2437 MHz\nchannel active time: 1800 ms")
	if stats["mhz"] != 2417 || stats["active"] != 500 || stats["tx"] != 42 || stats["busy"] != 0 {
		t.Fatal(stats)
	}
	hand := handshakeTimes("wgA SECRET 0\nwgA PRIVATE 98001\n../../a BAD 5")
	raw, _ := json.Marshal(hand)
	if len(hand) != 1 || len(hand["wgA"]) != 2 || strings.Contains(string(raw), "PRIVATE") {
		t.Fatal(string(raw))
	}
	cpu := cpuSamples("cpu0 1 2 3 4 5 6 7 8 99 99\ncpu 1 2 3 4\ncpu1 1 2 3 bad")
	if len(cpu) != 1 || cpu["cpu0"] != [2]uint64{36, 9} {
		t.Fatal(cpu)
	}
}
func TestLANEvidence(t *testing.T) {
	neighbors := neighbors("192.168.1.10 0x1 0x2 aa:11:22:33:44:55 * br-lan\n192.168.1.11 0x1 0x0 aa:11:22:33:44:55 * br-lan\n192.168.5.42 0x1 0x2 aa:11:22:33:44:56 * br-mguest")
	if len(neighbors) != 1 || neighbors[0].IP != "192.168.1.10" {
		t.Fatal(neighbors)
	}
	ports := map[int]wire{1: {"lan1", 1000}, 3: {"lan2", 100}}
	rec := make([]byte, 16)
	copy(rec, []byte{0xaa, 0x11, 0x22, 0x33, 0x44, 0x55, 1})
	if fdb(rec, ports)[neighbors[0].MAC].Speed != 1000 {
		t.Fatal("missing wired port")
	}
	other := append([]byte{}, rec...)
	other[6] = 3
	if len(fdb(append(other, rec...), ports)) != 0 || len(fdb(rec[:11], ports)) != 0 {
		t.Fatal("ambiguous evidence")
	}
	rec[7] = 1
	if len(fdb(rec, ports)) != 0 {
		t.Fatal("local MAC")
	}
}
func TestGuestBridgeEpoch(t *testing.T) {
	base := bridgeMeter{3, 10, 20, 0}
	if x := guestVolume(&base, &bridgeMeter{3, 20, 40, 0}); x == nil || *x != 30 {
		t.Fatal("counter delta")
	}
	if guestVolume(&base, &bridgeMeter{4, 40, 50, 0}) != nil || guestVolume(&base, &bridgeMeter{3, 0, 30, 0}) != nil || guestVolume(nil, &base) != nil {
		t.Fatal("reset")
	}
}
