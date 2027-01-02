//go:build !windows

package main

import (
	"fmt"
	"os/exec"
)

func openSSH(args []string) *exec.Cmd { return nil }
func alert(message string)            { fmt.Println(message) }
func launch(url string)               { fmt.Println(url) }
