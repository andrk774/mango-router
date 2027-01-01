// Stand-alone, read-only Linux bench recorder. No network calls, no writes on
// the device. Stream stdout to a lab computer rather than wearing out flash.
package main

import (
	"bufio"
	"bytes"
	"crypto/rand"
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
	Bench  string `json:"bench,omitempty"`
	Uptime int64  `json:"uptime,omitempty"`

	Time       int64  `json:"time"`
	Boot       string `json:"boot,omitempty"`
	Restart    bool   `json:"restart,omitempty"`
	Free       uint64 `json:"freeKiB"`
	RX         uint64 `json:"rx"`
	TX         uint64 `json:"tx"`
	Path       string `json:"path"`
	Primary    string `json:"primary,omitempty"`
	Spare      string `json:"spare,omitempty"`
	IfIndex    uint64 `json:"ifIndex,omitempty"`
	NoCounters bool   `json:"noCounters,omitempty"`
}

var id = regexp.MustCompile("^[a-zA-Z][a-zA-Z0-9._-]{0,14}$")
var bootID = regexp.MustCompile("(?i)^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$")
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
	if f := strings.Fields(read("proc/uptime")); len(f) > 0 {
		if n, e := strconv.ParseFloat(f[0], 64); e == nil && n > 0 && n < 1e10 {
			s.Uptime = int64(n)
		}
	}
	s.Primary, s.Spare = main, spare
	s.Restart = prior != "" && prior != current
	for _, line := range strings.Split(read("proc/meminfo"), "\n") {
		if strings.HasPrefix(line, "MemAvailable:") {
			fmt.Sscanf(line, "MemAvailable: %d kB", &s.Free)
		}
	}
	// A USB or PPP interface can vanish during failover. Keep recording
	// the route and memory, but never count a missing reading as zero bytes.
	nic := "sys/class/net/" + main + "/"
	var errRX, errTX, errIndex error
	s.IfIndex, errIndex = strconv.ParseUint(read(nic+"ifindex"), 10, 32)
	s.RX, errRX = strconv.ParseUint(read(nic+"statistics/rx_bytes"), 10, 64)
	s.TX, errTX = strconv.ParseUint(read(nic+"statistics/tx_bytes"), 10, 64)
	if errRX != nil || errTX != nil || errIndex != nil || s.IfIndex == 0 || read(nic+"ifindex") != strconv.FormatUint(s.IfIndex, 10) {
		s.RX, s.TX, s.IfIndex = 0, 0, 0
		s.NoCounters = true
	}
	routes := read("proc/net/route")
	if routes == "" || s.Free == 0 {
		return sample{}, "", invalid
	}
	s.Path = routed(routes, main, spare)
	return s, current, nil
}

// Ticker wakeups may bunch under load. Wait for an actual new second
// instead of recording duplicate timestamps or manufacturing a missing one.
func sampleTime(last int64, now func() time.Time, sleep func(time.Duration)) (int64, error) {
	current := now()
	if current.Unix() == last {
		sleep(time.Unix(last+1, 0).Sub(current))
		current = now()
	}
	if current.Unix() <= last {
		return 0, errors.New("часы остановились или переведены назад, начните новый журнал")
	}
	return current.Unix(), nil
}

func observe(main, spare string, interval, count int, w io.Writer) error {
	if count < 2 || count > 604801 || interval < 1 || interval > 300 || int64(count)*int64(interval) > 8*86400 || !id.MatchString(main) || !id.MatchString(spare) || main == spare {
		return invalid
	}
	bench := os.Getenv("MANGO_BENCH")
	if bench == "" {
		var b [16]byte
		if _, err := rand.Read(b[:]); err != nil {
			return err
		}
		bench = fmt.Sprintf("%x", b)
	}
	if !bootMarker.MatchString(bench) {
		return invalid
	}
	tick := time.NewTicker(time.Duration(interval) * time.Second)
	defer tick.Stop()
	prior := ""
	var last int64
	enc := json.NewEncoder(w)
	for i := 0; i < count; i++ {
		if i > 0 {
			<-tick.C
		}
		at, err := sampleTime(last, time.Now, time.Sleep)
		if err != nil {
			return err
		}
		s, boot, err := collect("/", main, spare, at, prior)
		if err != nil || (i == 0 && s.NoCounters) {
			if i == 0 {
				return invalid
			}
			fmt.Fprintln(os.Stderr, "Пропуск измерения")
			continue
		}
		s.Bench = bench
		if err = enc.Encode(s); err != nil {
			return err
		}
		last, prior = at, boot
	}
	return nil
}

type report struct {
	Restarts, MissingSeconds, MinimumKiB, Observed     int64
	Changes, Returns, WorstSeconds, LostCycles         int64
	MissingCounters                                    int64
	Complete                                           bool
	PartialTail                                        bool
	PlannedSeconds, UnplannedSeconds, ClockAdjustments int64
	// Maximum uncertainty interval for the longest gap between samples.
	GapFrom, GapTo  int64
	WarmMinimumKiB  int64
	TrendKiBPerHour *float64
	Bench           string
}

func (s sample) validAfter(prev sample, first bool) bool {
	if s.Uptime < 0 || s.Uptime > 1e10 || (s.Bench != "" && !bootMarker.MatchString(s.Bench)) || (!first && s.Bench != prev.Bench) {
		return false
	}
	named := s.Primary != "" || s.Spare != ""
	if named && (!id.MatchString(s.Primary) || !id.MatchString(s.Spare) || s.Primary == s.Spare) {
		return false
	}
	if named && !s.NoCounters && s.IfIndex == 0 {
		return false
	}
	if s.NoCounters && (s.RX != 0 || s.TX != 0 || s.IfIndex != 0) {
		return false
	}
	if s.Time <= prev.Time || s.Free == 0 || s.Free > 1<<40 || (s.Path != "main" && s.Path != "reserve" && s.Path != "none" && s.Path != "unknown") {
		return false
	}
	if s.Boot != "" && !bootMarker.MatchString(s.Boot) {
		return false
	}
	if first {
		return true
	}
	return (s.Boot == "") == (prev.Boot == "") && !(s.Restart && s.Boot != "" && s.Boot == prev.Boot) &&
		s.Primary == prev.Primary && s.Spare == prev.Spare
}

type maintenance struct{ From, To int64 }

// Streaming report. Pause intervals are sorted, non-overlapping and half-open.
type window struct {
	report
	begin, end, step, duration, reserve, last int64
	primary                                   bool
	prior                                     sample
	pauses                                    []maintenance
	nextPause                                 int
	n, avgTime, avgMem, covariance, variance  float64
}

func (w *window) missing(a, b int64) {
	if b <= a {
		return
	}
	w.MissingSeconds += b - a
	for w.nextPause < len(w.pauses) && w.pauses[w.nextPause].To <= a {
		w.nextPause++
	}
	for _, p := range w.pauses[w.nextPause:] {
		if p.From >= b {
			break
		}
		w.PlannedSeconds += min(p.To, b) - max(p.From, a)
	}
}
func (w *window) add(s sample) error {
	prev := w.prior
	first := prev.Time == 0
	if w.step < 1 || w.step > 300 || w.duration < 1 || !s.validAfter(prev, first) {
		return invalid
	}
	w.prior = s
	if first {
		w.Bench = s.Bench
		if w.begin == 0 {
			w.begin = s.Time
		}
		w.end = w.begin + w.duration
		if w.begin <= 0 || w.end <= w.begin || s.Time < w.begin || s.Time > w.end {
			return invalid
		}
		w.missing(w.begin, s.Time)
	}
	// Accept the final sample only inside the same jitter budget as interior points.
	slack := min(1, w.step/2)
	if s.Time > w.end && (s.Time-w.end > slack || prev.Time >= w.end || w.end-prev.Time < w.step-slack) {
		return nil
	}
	if s.NoCounters {
		w.MissingCounters++
	}
	restarted := !first && s.restartedAfter(prev)
	if restarted {
		w.Restarts++
	}
	free := int64(s.Free)
	if w.MinimumKiB == 0 || free < w.MinimumKiB {
		w.MinimumKiB = free
	}
	// Online regression after one hour of warm-up.
	if s.Time-w.begin >= 3600 {
		if w.WarmMinimumKiB == 0 || free < w.WarmMinimumKiB {
			w.WarmMinimumKiB = free
		}
		w.n++
		x, y := float64(s.Time-w.begin)/3600, float64(free)
		dx := x - w.avgTime
		w.avgTime += dx / w.n
		w.avgMem += (y - w.avgMem) / w.n
		w.covariance += dx * (y - w.avgMem)
		w.variance += dx * (x - w.avgTime)
	}
	delta := s.Time - prev.Time
	gap := !first && delta > w.step+slack
	if !first && !restarted && prev.Uptime > 0 && s.Uptime > 0 {
		diff := delta - (s.Uptime - prev.Uptime)
		if diff > 2 || diff < -2 {
			w.ClockAdjustments++
		}
	}
	if gap {
		w.missing(prev.Time+w.step, min(s.Time, w.end))
		if delta > w.GapTo-w.GapFrom {
			w.GapFrom, w.GapTo = prev.Time, s.Time
		}
	}
	if restarted || gap || s.Path == "unknown" {
		w.primary = false
		if w.reserve != 0 {
			w.LostCycles++
			w.reserve = 0
		}
	} else if w.primary && s.Path == "reserve" {
		w.primary = false
		w.reserve = s.Time
		w.Changes++
	} else if s.Path == "main" && w.reserve != 0 {
		w.Returns++
		w.WorstSeconds = max(w.WorstSeconds, s.Time-w.reserve)
		w.reserve = 0
	}
	if s.Path == "main" {
		w.primary = true
	}
	w.Observed++
	w.last = s.Time
	return nil
}
func (w *window) finish() (report, error) {
	if w.Observed == 0 {
		return report{}, invalid
	}
	if w.reserve != 0 {
		w.LostCycles++
	}
	w.missing(w.last, w.end)
	w.UnplannedSeconds = w.MissingSeconds - w.PlannedSeconds
	w.Complete = !w.PartialTail && w.ClockAdjustments == 0 && w.MissingSeconds == 0 && w.Observed >= w.duration/w.step+1
	if w.variance > 0 && w.Restarts == 0 && w.ClockAdjustments == 0 {
		slope := w.covariance / w.variance
		w.TrendKiBPerHour = &slope
	}
	return w.report, nil
}
func analyze(rows []sample, duration, step int64) (report, error) {
	if len(rows) < 2 {
		return report{}, invalid
	}
	w := window{duration: duration, step: step}
	for _, s := range rows {
		if err := w.add(s); err != nil {
			return report{}, err
		}
	}
	return w.finish()
}
func weekReport(input io.Reader, step, begin int64, pauses []maintenance) (report, error) {
	for i, p := range pauses {
		if p.From <= 0 || p.To <= p.From || i > 0 && pauses[i-1].To > p.From {
			return report{}, invalid
		}
	}
	w := window{duration: 604800, step: step, begin: begin, pauses: pauses}
	reader := bufio.NewReaderSize(input, 65536)
	for i := 0; ; i++ {
		row, err := reader.ReadSlice('\n')
		if err == io.EOF && len(row) == 0 {
			break
		}
		if (err != nil && err != io.EOF) || i > 604800 {
			return report{}, invalid
		}
		s, e := decodeSample(row)
		if e != nil && err == io.EOF && !json.Valid(row) && w.Observed > 0 {
			w.PartialTail = true
			break
		}
		if e != nil || w.add(s) != nil {
			return report{}, fmt.Errorf("%w в строке %d", invalid, i+1)
		}
		if err == io.EOF {
			break
		}
	}
	if w.Observed < 2 && !w.PartialTail {
		return report{}, invalid
	}
	return w.finish()
}

// Decode exact field names once. encoding/json accepts duplicate keys, null
// for integer fields, and case aliases by default, all unsafe for counters.
func decodeSample(line []byte) (sample, error) {
	d := json.NewDecoder(bytes.NewReader(line))
	var s sample
	start, e := d.Token()
	if e != nil || start != json.Delim('{') {
		return s, invalid
	}
	fields := map[string]any{
		"time": &s.Time, "uptime": &s.Uptime, "bench": &s.Bench, "boot": &s.Boot, "restart": &s.Restart,
		"freeKiB": &s.Free, "rx": &s.RX, "tx": &s.TX, "path": &s.Path,
		"primary": &s.Primary, "spare": &s.Spare, "ifIndex": &s.IfIndex, "noCounters": &s.NoCounters,
	}
	for d.More() {
		token, e := d.Token()
		key, ok := token.(string)
		dst, known := fields[key]
		if e != nil || !ok || !known {
			return s, invalid
		}
		delete(fields, key)
		if d.Decode(&dst) != nil || dst == nil {
			return s, invalid
		}
	}
	end, e := d.Token()
	if e != nil || end != json.Delim('}') || d.Decode(&struct{}{}) != io.EOF {
		return s, invalid
	}
	for _, key := range []string{"time", "freeKiB", "path", "rx", "tx"} {
		if _, missing := fields[key]; missing {
			return s, invalid
		}
	}
	return s, nil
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
		s, err := decodeSample(scan.Bytes())
		prev := sample{}
		if len(rows) > 0 {
			prev = rows[len(rows)-1]
		}
		if err != nil || !s.validAfter(prev, len(rows) == 0) {
			return nil, fmt.Errorf("%w в строке %d", invalid, len(rows)+1)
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
		if !s.validAfter(p, false) || s.Restart || s.Boot != p.Boot || s.NoCounters || p.NoCounters || s.IfIndex != p.IfIndex || s.RX < p.RX || s.TX < p.TX {
			return 0, invalid
		}
		delta := s.RX - p.RX
		if delta > 1<<56 || s.TX-p.TX > 1<<56 || total > 1<<60 {
			return 0, invalid
		}
		total += delta + (s.TX - p.TX)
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
	if args[0] == "week" {
		if len(args) > 5 {
			return invalid
		}
		step, e := strconv.ParseInt(args[2], 10, 64)
		if e != nil {
			return invalid
		}
		var begin int64
		var pauses []maintenance
		if len(args) > 3 {
			begin, e = strconv.ParseInt(args[3], 10, 64)
			if e != nil || begin <= 0 {
				return invalid
			}
		}
		if len(args) > 4 {
			f, e := os.Open(args[4])
			if e != nil {
				return e
			}
			defer f.Close()
			info, e := f.Stat()
			if e != nil || !info.Mode().IsRegular() || info.Size() > 1<<20 {
				return invalid
			}
			dec := json.NewDecoder(f)
			dec.DisallowUnknownFields()
			if dec.Decode(&pauses) != nil || dec.Decode(&struct{}{}) != io.EOF {
				return invalid
			}
		}
		f, e := os.Open(args[1])
		if e != nil {
			return e
		}
		defer f.Close()
		r, e := weekReport(f, step, begin, pauses)
		if e != nil {
			return e
		}
		return json.NewEncoder(os.Stdout).Encode(r)
	}
	a, e := readSamples(args[1])
	if e != nil {
		return e
	}
	if args[0] == "cycles" {
		if len(args) != 3 {
			return invalid
		}
		step, _ := strconv.Atoi(args[2])
		d := a[len(a)-1].Time - a[0].Time
		r, e := analyze(a, d, int64(step))
		if e != nil {
			return e
		}
		if r.Changes != 10 {
			return errors.New("нужны десять наблюдаемых переходов на резерв")
		}
		return json.NewEncoder(os.Stdout).Encode(r)
	}
	if len(args) != 4 || (args[0] != "memory" && args[0] != "flow") {
		return invalid
	}
	b, e := readSamples(args[2])
	if e != nil {
		return e
	}
	if a[0].Primary != b[0].Primary || a[0].Spare != b[0].Spare ||
		(a[0].Time < b[len(b)-1].Time && b[0].Time < a[len(a)-1].Time) {
		return errors.New("нужны непересекающиеся прогоны с одной парой интерфейсов")
	}
	switch args[0] {
	case "memory":
		step, _ := strconv.Atoi(args[3])
		var trials [2]report
		for i, rows := range [][]sample{a, b} {
			r, e := analyze(rows, 86400, int64(step))
			if e != nil {
				return e
			}
			trials[i] = r
			fmt.Printf("Вкладок %d, минимум %d КиБ, пропуски %d с, перезапуски %d\n", 1+4*i, r.MinimumKiB, r.MissingSeconds, r.Restarts)
		}
		for _, r := range trials {
			if !r.Complete || r.Restarts != 0 {
				return errors.New("сравнение требует двух полных суток без пропусков и перезагрузок")
			}
		}
		fmt.Printf("Изменение минимума для пяти вкладок относительно одной %d КиБ\n", trials[1].MinimumKiB-trials[0].MinimumKiB)
	case "flow":
		size, e := strconv.ParseUint(args[3], 10, 54)
		if e != nil || size == 0 {
			return invalid
		}
		x, ex := transferred(a)
		y, ey := transferred(b)
		if ex != nil || ey != nil {
			return invalid
		}
		fmt.Printf("Эталон %d байт, без ускорения %d, с ускорением %d, разница %d байт, отклонения от эталона %+d и %+d байт\n", size, x, y, int64(y)-int64(x), int64(x)-int64(size), int64(y)-int64(size))
	default:
		return invalid
	}
	return nil
}
func main() {
	if err := command(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, err)
		fmt.Fprintln(os.Stderr, "Проверьте данные. Форматы: collect WAN РЕЗЕРВ ИНТЕРВАЛ ЧИСЛО | config ДО ПОСЛЕ | week ЖУРНАЛ ИНТЕРВАЛ [СТАРТ [ПАУЗЫ.json]] | cycles ЖУРНАЛ ИНТЕРВАЛ | memory ОДНА ПЯТЬ ИНТЕРВАЛ | flow БЕЗ С РАЗМЕР")
		os.Exit(1)
	}
}
