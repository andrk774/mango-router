package main

import (
	"bufio"
	"bytes"
	"crypto/sha256"
	_ "embed"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/netip"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"time"
)

//go:embed temporary.sh
var bootstrap string

var account = regexp.MustCompile("^[a-zA-Z_][a-zA-Z0-9_-]{0,31}$")
var romID = regexp.MustCompile(`^[0-9]+\.[0-9]+\.[0-9]+(\.[0-9]+)?([-_][a-zA-Z0-9.-]+)?$`)

var (
	noSSH   = errors.New("Клиент OpenSSH Windows недоступен. Панель без SSH можно оставить открытой для контроля связи.")
	denied  = errors.New("Не удалось подтвердить RC06 по SSH. Нужны уже настроенный вход по ключу, известный ключ узла, Linux ARM64 и свободная память в /tmp. На заводской системе SSH может быть недоступен.")
	changed = errors.New("Данные роутера изменились или расходятся. Повторите определение модели и версии.")
	failed  = errors.New("Модуль не прошёл проверку или запуск. Завершите сеанс и проверьте доступность временного каталога и счётчиков системы.")
	lost    = errors.New("Потеряна связь с модулем. Вернитесь в мастер и подключитесь заново.")
)

type session interface {
	snapshot() ([]byte, error)
	close()
}
type connection struct {
	cmd     *exec.Cmd
	out     *bufio.Reader
	in      io.WriteCloser
	version string
}

func validModule(b []byte) bool {
	return len(b) > 64 && len(b) < 7<<20 && bytes.Equal(b[:7], []byte("\x7fELF\x02\x01\x01")) && binary.LittleEndian.Uint16(b[18:20]) == 183
}
func arguments(ip, user string, payload []byte) ([]string, error) {
	addr, e := netip.ParseAddr(ip)
	if e != nil || !addr.Is4() || !addr.IsPrivate() || !account.MatchString(user) || !validModule(payload) {
		return nil, denied
	}
	digest := sha256.Sum256(payload)
	script := strings.NewReplacer("@SIZE@", strconv.Itoa(len(payload)), "@DIGEST@", hex.EncodeToString(digest[:]), "\r\n", "\n").Replace(bootstrap)
	return []string{"-T", "-F", "none", "-o", "BatchMode=yes", "-o", "ConnectTimeout=6", "-o", "StrictHostKeyChecking=yes", "-o", "UpdateHostKeys=no", "-o", "PreferredAuthentications=publickey", "-o", "ClearAllForwardings=yes", "-o", "ForwardAgent=no", "-o", "ForwardX11=no", "-o", "ConnectionAttempts=1", "-o", "ServerAliveInterval=10", "-o", "ServerAliveCountMax=2", "-l", user, ip, script}, nil
}
func install(ip, user, version string) (session, error) {
	args, err := arguments(ip, user, module)
	if err != nil {
		return nil, err
	}
	cmd := openSSH(args)
	if cmd == nil {
		return nil, noSSH
	}
	return attach(cmd, version, module)
}
func attach(cmd *exec.Cmd, version string, payload []byte) (session, error) {
	if !romID.MatchString(version) || len(version) > 48 {
		return nil, denied
	}
	in, err := cmd.StdinPipe()
	if err != nil {
		return nil, denied
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		in.Close()
		return nil, denied
	}
	if cmd.Start() != nil {
		return nil, noSSH
	}
	c := &connection{cmd, bufio.NewReaderSize(out, 256<<10), in, version}
	timer := time.AfterFunc(35*time.Second, c.kill)
	err = c.handshake(payload)
	if !timer.Stop() || err != nil {
		c.close()
		if err == nil {
			err = failed
		}
		return nil, err
	}
	return c, nil
}
func (c *connection) kill() { _ = c.cmd.Process.Kill() }
func (c *connection) handshake(b []byte) error {
	line, e := c.out.ReadSlice('\n')
	if e != nil {
		return denied
	}
	if string(line) != "RC06 "+c.version+"\n" {
		return changed
	}
	if _, e = io.WriteString(c.in, "install-temporary\n"); e != nil {
		return failed
	}
	if _, e = io.Copy(c.in, bytes.NewReader(b)); e != nil {
		return failed
	}
	if line, e = c.out.ReadSlice('\n'); e != nil || string(line) != "verified\n" {
		return failed
	}
	_, e = c.read()
	if e != nil {
		return failed
	}
	return nil
}
func (c *connection) read() ([]byte, error) {
	if _, err := io.WriteString(c.in, "status\n"); err != nil {
		return nil, lost
	}
	line, err := c.out.ReadSlice('\n')
	if err != nil {
		return nil, lost
	}
	var s struct {
		Model, OS string
		Total     uint64 `json:"ramTotal"`
		Used      uint64 `json:"ramUsed"`
	}
	if json.Unmarshal(line, &s) != nil || s.OS != "Xiaomi "+c.version+" · RC06" || s.Model != "Xiaomi BE7000" || s.Total == 0 || s.Used > s.Total {
		return nil, lost
	}
	return bytes.Clone(line), nil
}
func (c *connection) snapshot() ([]byte, error) {
	timer := time.AfterFunc(6*time.Second, c.kill)
	defer timer.Stop()
	return c.read()
}
func (c *connection) close() {
	_ = c.in.Close()
	timer := time.AfterFunc(2*time.Second, c.kill)
	defer timer.Stop()
	_ = c.cmd.Wait()
}
