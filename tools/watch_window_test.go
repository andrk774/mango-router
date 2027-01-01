package main

import (
	"bytes"
	"encoding/json"
	"reflect"
	"strings"
	"testing"
)

func TestWeeklyStream(t *testing.T) {
	rows := make([]sample, 0, 10081)
	for i := int64(0); i <= 10080; i++ {
		free := uint64(30000 - i)
		if i == 0 {
			free = 1
		}
		rows = append(rows, sample{Time: 500 + i*60, Uptime: 30 + i*60, Free: free, Path: "main", Bench: strings.Repeat("a", 32)})
	}
	encode := func(a []sample) *bytes.Buffer {
		b := new(bytes.Buffer)
		enc := json.NewEncoder(b)
		for _, s := range a {
			if e := enc.Encode(s); e != nil {
				t.Fatal(e)
			}
		}
		return b
	}
	run := func(a []sample) (report, error) { return weekReport(encode(a), 60, 500, nil) }
	r, e := run(rows)
	ref, e2 := analyze(rows, 604800, 60)
	if e != nil || e2 != nil || !reflect.DeepEqual(r, ref) || !r.Complete || r.MinimumKiB != 1 || r.WarmMinimumKiB != 19920 || r.TrendKiBPerHour == nil || *r.TrendKiBPerHour > -59.99 || *r.TrendKiBPerHour < -60.01 {
		t.Fatal(r, e, e2)
	}
	rows[len(rows)-1].Time++
	r, e = run(rows)
	if e != nil || !r.Complete || r.MissingSeconds != 0 {
		t.Fatal(r, e)
	}
	r, e = weekReport(encode(rows[3:]), 60, 500, []maintenance{{520, 600}})
	if e != nil || r.Complete || r.MissingSeconds != 180 || r.PlannedSeconds != 80 || r.UnplannedSeconds != 100 {
		t.Fatal(r, e)
	}
	b := encode(rows[:3])
	b.WriteString("{\"time\":")
	r, e = weekReport(b, 60, 500, nil)
	if e != nil || r.Complete || !r.PartialTail || r.Observed != 3 {
		t.Fatal(r, e)
	}
	b.WriteByte('\n')
	if _, err := weekReport(b, 60, 500, nil); err == nil {
		t.Fatal("damaged terminated row")
	}
	rows[1].Bench = strings.Repeat("b", 32)
	if _, e := run(rows[:2]); e == nil {
		t.Fatal("mixed benches")
	}
	rows[1].Bench = rows[0].Bench
	rows[1].Time += 3600
	r, e = run(rows[:2])
	if e != nil || r.ClockAdjustments != 1 || r.GapTo-r.GapFrom != 3660 || r.Complete {
		t.Fatal(r, e)
	}
}
