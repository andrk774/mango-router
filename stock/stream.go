package main

import (
	"bufio"
	"encoding/json"
	"io"
	"regexp"
	"strings"
	"time"
)

var identityKey = regexp.MustCompile(`(?i)^(?:option[ \t]+)?['"]?(?:HARDWARE|ROM|ROM_VERSION)['"]?(?:[ \t=]|$)`)

// The temporary monitor requires a positive RC06 identity. A marketing name
// alone cannot distinguish revisions. Check every ROM record, even duplicates.
func (p probe) streamIdentity(version string) bool {
	name := strings.Trim(p.read("proc/xiaoqiang/model"), "\x00 ")
	rc06 := model.MatchString(name) && strings.HasSuffix(strings.ToUpper(name), "RC06")
	foundROM := false
	for _, path := range []string{"etc/config/xiaoqiang", "etc/rom_version"} {
		data := p.read(path)
		if path == "etc/rom_version" && len(data) > 0 && data[0] >= '0' && data[0] <= '9' && data != version {
			return false
		}
		for _, line := range strings.Split(data, "\n") {
			line = strings.TrimSpace(line)
			if !identityKey.MatchString(line) {
				continue
			}
			if v := rom.FindStringSubmatch(line); v != nil {
				if v[1] != version {
					return false
				}
				foundROM = true
			} else if hw := hardware.FindStringSubmatch(line); hw != nil && strings.EqualFold(hw[1], "RC06") {
				rc06 = true
			} else {
				return false
			}
		}
	}
	return rc06 && foundROM
}

// One strict request per line. The watchdog also covers a stalled pipe or
// partial request. Only a complete reply renews the session.
func stream(p probe, in io.Reader, out io.Writer, idle time.Duration, timeout func()) bool {
	timer := time.AfterFunc(idle, timeout)
	defer timer.Stop()
	reader := bufio.NewReaderSize(in, 16)
	enc := json.NewEncoder(out)
	version, err := p.check()
	if err != nil || !p.streamIdentity(version) {
		return false
	}
	for {
		line, err := reader.ReadSlice('\n')
		if err == io.EOF && len(line) == 0 {
			return true
		}
		if err != nil || string(line) != "status\n" {
			return false
		}
		s, err := p.snapshot(version)
		if err != nil {
			return false
		}
		s.At = time.Now().UnixNano()
		if enc.Encode(s) != nil {
			return false
		}
		timer.Reset(idle)
	}
}
