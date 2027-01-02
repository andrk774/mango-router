//go:build ignore

// Build explicitly with probe.go and stream.go. The monitor never starts
// the standalone dashboard's HTTP server or creates a session token.
package main

import (
	"fmt"
	"os"
	"runtime"
	"time"
)

func main() {
	if len(os.Args) == 2 && os.Args[1] == "--version" {
		fmt.Println("mango-be7000-stream 1")
		return
	}
	if len(os.Args) != 1 {
		os.Exit(2)
	}
	p := probe{files: os.DirFS("/"), arch: runtime.GOARCH}
	if !stream(p, os.Stdin, os.Stdout, 90*time.Second, func() { os.Exit(1) }) {
		os.Exit(1)
	}
}
