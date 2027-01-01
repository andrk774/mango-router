package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func saveSeries(t *testing.T, rows []sample) string {
	t.Helper()
	name := filepath.Join(t.TempDir(), "trial.jsonl")
	f, err := os.Create(name)
	if err != nil {
		t.Fatal(err)
	}
	enc := json.NewEncoder(f)
	for _, s := range rows {
		if err := enc.Encode(s); err != nil {
			t.Fatal(err)
		}
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
	return name
}

func TestShortOrReusedTrialIsNotAComparison(t *testing.T) {
	a := []sample{{Time: 100, Free: 10000, Path: "main"}, {Time: 160, Free: 9000, Path: "main", RX: 812}}
	x := saveSeries(t, a)
	y := saveSeries(t, a)
	for _, args := range [][]string{{"flow", x, x, "800"}, {"flow", x, y, "800"}, {"memory", x, y, "60"}, {"week", x, "60", "extra"}} {
		if command(args) == nil {
			t.Errorf("accepted duplicated or invalid %s run", args[0])
		}
	}
	a[0].Time += 86400
	a[1].Time += 86400
	if command([]string{"memory", x, saveSeries(t, a), "60"}) == nil {
		t.Error("claimed comparison on one-minute logs")
	}
}

func TestRejectInconsistentBootAndMalformedCounters(t *testing.T) {
	rows := []sample{{Time: 100, Free: 900, Path: "main", Boot: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}, {Time: 160, Free: 1800, Path: "main", Boot: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", Restart: true, TX: 700}}
	if _, err := analyze(rows, 60, 60); err == nil {
		t.Error("restart contradicting same boot ID accepted")
	}
	for _, bad := range []string{
		`{"time":1,"freeKiB":10,"path":"main","tx":0}`,
		`{"time":1,"freeKiB":10,"path":"main","rx":null,"tx":0}`,
		`{"time":1,"freeKiB":10,"path":"main","rx":12,"rx":0,"tx":0}`,
		`{"time":1,"freeKiB":10,"path":"main","rx":12,"RX":0,"tx":0}`,
	} {
		file := filepath.Join(t.TempDir(), "trial.jsonl")
		if err := os.WriteFile(file, []byte(bad+"\n"+`{"time":2,"freeKiB":10,"path":"main","tx":3,"rx":20}`+"\n"), 0600); err != nil {
			t.Fatal(err)
		}
		if _, err := readSamples(file); err == nil {
			t.Error("accepted invalid input", bad)
		}
	}
}

// Scheduled timestamps are synthetic. This exercises full-size log parsing,
// including the last sample, without labeling the run as uptime evidence.
func TestFullWindowsAndInterruptions(t *testing.T) {
	const day = 24 * 60 * 60
	generate := func(start, days, low int64) []sample {
		var result []sample
		for off := int64(0); off <= days*day; off += 60 {
			result = append(result, sample{Time: start + off, Free: uint64(low + days*day - off), Path: "main", RX: uint64(off), Primary: "eth1", Spare: "wwan0", IfIndex: 3, Boot: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"})
		}
		return result
	}
	week := generate(2000, 7, 18888)
	data, err := readSamples(saveSeries(t, week))
	if err != nil {
		t.Fatal(err)
	}
	r, err := analyze(data, 7*day, 60)
	if err != nil || !r.Complete || r.Observed != 10081 || r.MinimumKiB != 18888 || r.Restarts != 0 || r.MissingSeconds != 0 {
		t.Fatal(r, err)
	}
	t.Logf("seven synthetic days %+v", r)
	for i := 4000; i < len(week); i++ {
		week[i].Boot = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
	}
	week[4000].Restart = true
	week = append(week[:7998], week[8000:]...)
	r, err = analyze(week, 7*day, 60)
	if err != nil || r.Complete || r.MissingSeconds != 120 || r.Restarts != 1 || r.Observed != 10079 {
		t.Fatal(r, err)
	}
	t.Logf("two missing minutes and one new boot %+v", r)
	one := generate(2000, 1, 12900)
	five := generate(3000+day, 1, 11200)
	x := saveSeries(t, one)
	compare := func(rows []sample) error { return command([]string{"memory", x, saveSeries(t, rows), "60"}) }
	if err = compare(five); err != nil {
		t.Fatal(err)
	}
	if err = compare(five[:len(five)-1]); err == nil {
		t.Fatal("accepted missing end")
	}
	for i := 700; i < len(five); i++ {
		five[i].Boot = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
	}
	if err = compare(five); err == nil {
		t.Fatal("accepted reboot in comparison")
	}
}

func TestLinkDisappearanceAndRecreation(t *testing.T) {
	dir := t.TempDir()
	for name, value := range map[string]string{
		"proc/sys/kernel/random/boot_id": "12345678-1234-1234-1234-123456789abc",
		"proc/meminfo":                   "MemAvailable: 1000 kB",
		"proc/net/route":                 "wwan0 00000000 00000000 0001 0 0 10 00000000\n",
	} {
		path := filepath.Join(dir, name)
		if os.MkdirAll(filepath.Dir(path), 0700) != nil || os.WriteFile(path, []byte(value), 0600) != nil {
			t.Fatal("fixture")
		}
	}
	absent, _, err := collect(dir, "eth1", "wwan0", 101, "")
	if err != nil || absent.Path != "reserve" || !absent.NoCounters {
		t.Fatal(absent, err)
	}
	before, after := absent, absent
	before.Time, after.Time = 100, 102
	before.Path, after.Path = "main", "main"
	before.NoCounters, after.NoCounters = false, false
	before.IfIndex, after.IfIndex = 3, 4
	before.RX, after.RX = 20, 100
	rows := []sample{before, absent, after}
	r, err := analyze(rows, 2, 1)
	if err != nil || r.MissingCounters != 1 || r.Returns != 1 || r.WorstSeconds != 1 || r.Changes != 1 {
		t.Fatal(r, err)
	}
	if _, err = transferred(rows); err == nil {
		t.Fatal("lost counter not rejected")
	}
	if _, err = transferred([]sample{before, after}); err == nil {
		t.Fatal("interface replacement not rejected")
	}
	after.IfIndex = 0
	if _, err = analyze([]sample{before, after}, 2, 1); err == nil {
		t.Fatal("missing interface index not rejected")
	}
	after.IfIndex = 4
	after.Primary = "eth3"
	if _, err = analyze([]sample{before, after}, 2, 1); err == nil {
		t.Fatal("interface name change not rejected")
	}
}

func TestCycleCutShort(t *testing.T) {
	var rows []sample
	for i := 0; i < 20; i++ {
		rows = append(rows, sample{Time: int64(200 + i), Free: 8000, Path: []string{"main", "reserve"}[i%2]})
	}
	r, err := analyze(rows, 19, 1)
	if err != nil || r.Changes != 10 || r.Returns != 9 || r.LostCycles != 1 {
		t.Fatal(r, err)
	}
	if err = command([]string{"cycles", saveSeries(t, rows[:18]), "1"}); err == nil {
		t.Fatal("accepted nine transitions")
	}
}

// A delayed 1s ticker can wake twice in the same wall-clock second. Reproduce
// the timing seen in the five-client ARM64 run without sleeping in tests.
func TestDelayedWakeup(t *testing.T) {
	instant := time.Unix(1798785349, 850000000)
	now := func() time.Time { return instant }
	var waited time.Duration
	sleep := func(d time.Duration) { waited += d; instant = instant.Add(d) }
	got, err := sampleTime(1798785347, now, sleep)
	if err != nil || got != 1798785349 || waited != 0 {
		t.Fatal("missed second must remain a gap", got, err, waited)
	}
	got, err = sampleTime(got, now, sleep)
	if err != nil || got != 1798785350 || waited != 150*time.Millisecond {
		t.Fatal(got, err, waited)
	}
	if _, err = sampleTime(got, now, func(time.Duration) {}); err == nil {
		t.Fatal("stalled clock")
	}
	if _, err = sampleTime(got+1, now, sleep); err == nil {
		t.Fatal("clock reversal")
	}
}
