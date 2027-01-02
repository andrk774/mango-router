package main

import (
	"os/exec"
	"path/filepath"
	"syscall"
	"unsafe"
)

func openSSH(args []string) *exec.Cmd {
	var buf [32768]uint16
	size, _, _ := syscall.NewLazyDLL("kernel32.dll").NewProc("GetSystemDirectoryW").Call(uintptr(unsafe.Pointer(&buf[0])), uintptr(len(buf)))
	if size == 0 || size >= uintptr(len(buf)) {
		return nil
	}
	path := filepath.Join(syscall.UTF16ToString(buf[:size]), "OpenSSH", "ssh.exe")
	if !filepath.IsAbs(path) {
		return nil
	}
	cmd := exec.Command(path, args...)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	return cmd
}
func wide(s string) *uint16 { p, _ := syscall.UTF16PtrFromString(s); return p }
func alert(text string) {
	syscall.NewLazyDLL("user32.dll").NewProc("MessageBoxW").Call(0, uintptr(unsafe.Pointer(wide(text))), uintptr(unsafe.Pointer(wide("Mango Router"))), 16)
}
func launch(url string) {
	code, _, _ := syscall.NewLazyDLL("shell32.dll").NewProc("ShellExecuteW").Call(0, uintptr(unsafe.Pointer(wide("open"))), uintptr(unsafe.Pointer(wide(url))), 0, 0, 1)
	if code <= 32 {
		alert("Не удалось открыть мастер. Установите браузер по умолчанию в параметрах Windows и повторите запуск.")
	}
}
