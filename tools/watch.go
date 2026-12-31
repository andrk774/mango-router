// Stand-alone, read-only Linux bench recorder. No network calls, no writes on
// the device. Stream stdout to a lab computer rather than wearing out flash.
package main

import (
	"bufio"
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

type sample struct {
	Time    int64  `json:"time"`
	Boot    string `json:"boot,omitempty"`
	Restart bool   `json:"restart,omitempty"`
	Free    uint64 `json:"freeKiB"`
	RX      uint64 `json:"rx"`
	TX      uint64 `json:"tx"`
	Path    string `json:"path"`
}

var id = regexp.MustCompile("^[a-zA-Z][a-zA-Z0-9._-]{0,14}$")
var bootID = regexp.MustCompile("^[0-9a-fA-F-]{36}$")
var bootMarker = regexp.MustCompile("^[a-f0-9]{32}$")

// Hash only the boot UUID. A restarted collector can compare observations
// from one board without recording its original kernel boot ID.
func (s sample) restartedAfter(prev sample) bool {
	return s.Restart || (prev.Boot != "" && s.Boot != prev.Boot)
}

var invalid = errors.New("неполная или несовместимая выборка")

func routed(raw, main, spare string) string {
	best := uint64(1 << 32)
	active := "none"
	for _, line := range strings.Split(raw, "\n") {
		fields := strings.Fields(line)
		if len(fields) < 8 || fields[1] != "00000000" || fields[7] != "00000000" {
			continue
		}
		flags, e1 := strconv.ParseUint(fields[3], 16, 32)
		metric, e2 := strconv.ParseUint(fields[6], 10, 32)
		if e1 != nil || e2 != nil || flags&1 == 0 || flags&512 != 0 || metric > best {
			continue
		}
		if metric == best {
			active = "unknown"
			continue
		}
		best = metric
		switch fields[0] {
		case main:
			active = "main"
		case spare:
			active = "reserve"
		default:
			active = "unknown"
		}
	}
	return active
}
func collect(root, main, spare string, at int64, prior string) (sample, string, error) {
	read := func(name string) string {
		b, _ := os.ReadFile(filepath.Join(root, name))
		return strings.TrimSpace(string(b))
	}
	var s sample
	if !id.MatchString(main) || !id.MatchString(spare) || main == spare {
		return s, "", invalid
	}
	current := read("proc/sys/kernel/random/boot_id")
	if !bootID.MatchString(current) {
		return s, "", invalid
	}
	fingerprint := sha256.Sum256([]byte("mango-router/boot/v1:" + current))
	s.Boot = fmt.Sprintf("%x", fingerprint[:16])
	s.Time = at
	s.Restart = prior != "" && prior != current
	for _, line := range strings.Split(read("proc/meminfo"), "\n") {
		if strings.HasPrefix(line, "MemAvailable:") {
			fmt.Sscanf(line, "MemAvailable: %d kB", &s.Free)
		}
	}
	for key, field := range map[string]*uint64{"rx_bytes": &s.RX, "tx_bytes": &s.TX} {
		v, e := strconv.ParseUint(read("sys/class/net/"+main+"/statistics/"+key), 10, 64)
		if e != nil {
			return sample{}, "", invalid
		}
		*field = v
	}
	routes := read("proc/net/route")
	if routes == "" || s.Free == 0 {
		return sample{}, "", invalid
	}
	s.Path = routed(routes, main, spare)
	return s, current, nil
}
func observe(main, spare string, interval, count int, w io.Writer) error {
	if count < 2 || count > 604801 || interval < 1 || interval > 300 || int64(count)*int64(interval) > 8*86400 || !id.MatchString(main) || !id.MatchString(spare) || main == spare {
		return invalid
	}
	tick := time.NewTicker(time.Duration(interval) * time.Second)
	defer tick.Stop()
	prior := ""
	enc := json.NewEncoder(w)
	for i := 0; i < count; i++ {
		if i > 0 {
			<-tick.C
		}
		s, boot, err := collect("/", main, spare, time.Now().Unix(), prior)
		if err != nil {
			if i == 0 {
				return err
			}
			fmt.Fprintln(os.Stderr, "Пропуск измерения")
			continue
		}
		if err = enc.Encode(s); err != nil {
			return err
		}
		prior = boot
	}
	return nil
}

type report struct {
	Restarts, MissingSeconds, MinimumKiB, Observed, Changes, Returns, WorstSeconds, LostCycles int64
}

func analyze(rows []sample, duration, step int64) (report, error) {
	var r report
	if len(rows) < 2 || duration < 1 || step < 1 || step > 300 {
		return r, invalid
	}
	begin, end := rows[0].Time, rows[0].Time+duration
	if begin <= 0 || end <= begin {
		return r, invalid
	}
	start := int64(-1)
	seenPrimary := false
	prev := sample{}
	for i, s := range rows {
		if s.Time <= prev.Time || s.Free == 0 || s.Free > 1<<40 || (s.Path != "main" && s.Path != "reserve" && s.Path != "unknown" && s.Path != "none") {
			return report{}, invalid
		}
		if s.Time > end {
			break
		}
		// Accept legacy series only when the entire log uses the old format.
		if (s.Boot == "") != (rows[0].Boot == "") || (s.Boot != "" && !bootMarker.MatchString(s.Boot)) {
			return report{}, invalid
		}
		restarted := i > 0 && s.restartedAfter(prev)
		if restarted {
			r.Restarts++
		}
		if r.MinimumKiB == 0 || int64(s.Free) < r.MinimumKiB {
			r.MinimumKiB = int64(s.Free)
		}
		delta := s.Time - prev.Time
		if i > 0 && delta > step+min(1, step/2) {
			r.MissingSeconds += delta - step
		}
		if restarted || delta > step+min(1, step/2) || s.Path == "unknown" {
			seenPrimary = false
			if start != -1 {
				r.LostCycles++
				start = -1
			}
		} else if seenPrimary && s.Path == "reserve" {
			seenPrimary = false
			start = s.Time
			r.Changes++
		} else if s.Path == "main" && start != -1 {
			r.Returns++
			if s.Time-start > r.WorstSeconds {
				r.WorstSeconds = s.Time - start
			}
			start = -1
		}
		if s.Path == "main" {
			seenPrimary = true
		}
		prev = s
		r.Observed++
	}
	if start != -1 {
		r.LostCycles++
	}
	r.MissingSeconds += end - prev.Time
	return r, nil
}
func readSamples(name string) ([]sample, error) {
	file, e := os.Open(name)
	if e != nil {
		return nil, invalid
	}
	defer file.Close()
	scan := bufio.NewScanner(file)
	rows := []sample{}
	for scan.Scan() {
		if len(rows) > 604800 {
			return nil, invalid
		}
		d := json.NewDecoder(bytes.NewReader(scan.Bytes()))
		d.DisallowUnknownFields()
		var s sample
		if d.Decode(&s) != nil || d.Decode(&struct{}{}) != io.EOF {
			return nil, invalid
		}
		rows = append(rows, s)
	}
	if scan.Err() != nil || len(rows) < 2 {
		return nil, invalid
	}
	return rows, nil
}
func compare(a, b string) (bool, error) {
	digest := func(name string) ([]byte, error) {
		f, err := os.Open(name)
		if err != nil {
			return nil, invalid
		}
		defer f.Close()
		info, e := f.Stat()
		if e != nil || !info.Mode().IsRegular() || info.Size() < 1 || info.Size() > 32<<20 {
			return nil, invalid
		}
		h := sha256.New()
		n, e := io.Copy(h, io.LimitReader(f, 32<<20+1))
		if e != nil || n != info.Size() {
			return nil, invalid
		}
		return h.Sum(nil), nil
	}
	x, e := digest(a)
	if e != nil {
		return false, e
	}
	y, e := digest(b)
	return bytes.Equal(x, y), e
}
func transferred(rows []sample) (uint64, error) {
	var total uint64
	for i, s := range rows {
		if i == 0 {
			continue
		}
		p := rows[i-1]
		if s.Time <= p.Time || s.Restart || s.Boot != p.Boot || (s.Boot != "" && !bootMarker.MatchString(s.Boot)) || s.RX < p.RX || s.TX < p.TX {
			return 0, invalid
		}
		delta := s.RX - p.RX
		if delta > 1<<56 || s.TX-p.TX > 1<<56 || total > 1<<60 {
			return 0, invalid
		}
		total += delta + s.TX - p.TX
	}
	if total == 0 {
		return 0, invalid
	}
	return total, nil
}
func command(args []string) error {
	if len(args) == 5 && args[0] == "collect" {
		step, _ := strconv.Atoi(args[3])
		count, _ := strconv.Atoi(args[4])
		return observe(args[1], args[2], step, count, os.Stdout)
	}
	if len(args) == 3 && args[0] == "config" {
		same, e := compare(args[1], args[2])
		if e != nil {
			return e
		}
		if same {
			fmt.Println("Экспорты совпадают побайтно")
		} else {
			fmt.Println("Экспорты различаются. Проверьте также временные метки и формат экспорта.")
		}
		return nil
	}
	if len(args) < 3 {
		return invalid
	}
	a, e := readSamples(args[1])
	if e != nil {
		return e
	}
	if args[0] == "week" || args[0] == "cycles" {
		step, _ := strconv.Atoi(args[2])
		d := int64(604800)
		if args[0] == "cycles" {
			d = a[len(a)-1].Time - a[0].Time
		}
		r, e := analyze(a, d, int64(step))
		if e != nil {
			return e
		}
		if args[0] == "cycles" && r.Changes != 10 {
			return errors.New("нужны десять наблюдаемых переходов на резерв")
		}
		return json.NewEncoder(os.Stdout).Encode(r)
	}
	b, e := readSamples(args[2])
	if e != nil {
		return e
	}
	switch args[0] {
	case "memory":
		if len(args) != 4 {
			return invalid
		}
		step, _ := strconv.Atoi(args[3])
		for i, rows := range [][]sample{a, b} {
			r, e := analyze(rows, 86400, int64(step))
			if e != nil {
				return e
			}
			fmt.Printf("Вкладок %d, минимум %d КиБ, пропуски %d с, перезапуски %d\n", 1+4*i, r.MinimumKiB, r.MissingSeconds, r.Restarts)
		}
	case "flow":
		if len(args) != 4 {
			return invalid
		}
		size, e := strconv.ParseUint(args[3], 10, 54)
		if e != nil || size == 0 {
			return invalid
		}
		x, ex := transferred(a)
		y, ey := transferred(b)
		if ex != nil || ey != nil {
			return invalid
		}
		fmt.Printf("Эталон %d байт, без ускорения %d, с ускорением %d, разница %d байт\n", size, x, y, int64(y)-int64(x))
	default:
		return invalid
	}
	return nil
}
func main() {
	if command(os.Args[1:]) != nil {
		fmt.Fprintln(os.Stderr, "Проверьте данные. Форматы: collect WAN РЕЗЕРВ ИНТЕРВАЛ ЧИСЛО | config ДО ПОСЛЕ | week ЖУРНАЛ ИНТЕРВАЛ | cycles ЖУРНАЛ ИНТЕРВАЛ | memory ОДНА ПЯТЬ ИНТЕРВАЛ | flow БЕЗ С РАЗМЕР")
		os.Exit(1)
	}
}
