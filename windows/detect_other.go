//go:build !windows

package main

import "syscall"

func networkAdapters() []adapter { return nil }

func linkOnly(string, string, syscall.RawConn) error { return syscall.EINVAL }
