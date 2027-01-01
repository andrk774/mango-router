package main

import (
	"context"
	"errors"
	"io/fs"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// Stop before the next procfs read once all consumers have left. The current
// kernel read may finish; no device-specific I/O is launched by a request.
type timedFS struct {
	fs.FS
	ctx    context.Context
	stages map[string]int64
}

func (f timedFS) Open(name string) (fs.File, error) {
	if err := f.ctx.Err(); err != nil {
		return nil, err
	}
	group := "system"
	if name == "proc/net/arp" || name == "tmp/dhcp.leases" {
		group = "clients"
	} else if strings.HasPrefix(name, "proc/net/") {
		group = "network"
	}
	start := time.Now()
	file, err := f.FS.Open(name)
	if err != nil {
		return nil, err
	}
	return &timedFile{file, start, group, f.stages}, nil
}

type timedFile struct {
	fs.File
	start  time.Time
	group  string
	stages map[string]int64
}

func (f *timedFile) Close() error {
	err := f.File.Close()
	f.stages[f.group] += time.Since(f.start).Microseconds()
	return err
}

type batch struct {
	done    chan struct{}
	cancel  context.CancelFunc
	clients int
	result  status
	err     error
}
type monitor struct {
	p                probe
	version          string
	mu               sync.Mutex
	current          *batch
	success, skipped atomic.Uint64
}

func (m *monitor) active() int {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.current == nil {
		return 0
	}
	return m.current.clients
}
func (m *monitor) collect(ctx context.Context, b *batch) {
	p := m.p
	stages := map[string]int64{}
	p.files = timedFS{p.files, ctx, stages}
	b.result, b.err = p.snapshot(m.version)
	b.result.At = time.Now().UnixNano()
	b.result.Stages = stages
	m.mu.Lock()
	if m.current == b {
		m.current = nil
	}
	close(b.done)
	m.mu.Unlock()
}

var tooMany = errors.New("too many clients")

func (m *monitor) get(ctx context.Context) (s status, err error) {
	defer func() {
		if err == nil {
			m.success.Add(1)
		} else {
			m.skipped.Add(1)
		}
	}()
	if err = ctx.Err(); err != nil {
		return
	}
	m.mu.Lock()
	b := m.current
	if b == nil {
		bg, cancel := context.WithCancel(context.Background())
		b = &batch{done: make(chan struct{}), cancel: cancel}
		m.current = b
		go m.collect(bg, b)
	}
	if b.clients >= 8 {
		m.mu.Unlock()
		return s, tooMany
	}
	b.clients++
	m.mu.Unlock()
	defer func() {
		m.mu.Lock()
		defer m.mu.Unlock()
		b.clients--
		if b.clients == 0 {
			b.cancel()
			if m.current == b {
				m.current = nil
			}
		}
	}()
	select {
	case <-ctx.Done():
		return s, ctx.Err()
	case <-b.done:
		return b.result, b.err
	}
}
