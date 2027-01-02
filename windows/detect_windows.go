package main

import (
	"bytes"
	"net"
	"net/netip"
	"syscall"
	"unsafe"
)

// GetAdaptersInfo supplies the configured IPv4 gateway list and masks
// without parsing localized command output or looking up any hostnames.
func networkAdapters() []adapter {
	size := uint32(15 << 10)
	for size <= 1<<20 {
		buf := make([]byte, size)
		head := (*syscall.IpAdapterInfo)(unsafe.Pointer(&buf[0]))
		err := syscall.GetAdaptersInfo(head, &size)
		if err == syscall.ERROR_BUFFER_OVERFLOW && size > uint32(len(buf)) {
			continue
		}
		if err != nil {
			return nil
		}
		var adapters []adapter
		for info := head; info != nil; info = info.Next {
			row := syscall.MibIfRow{Index: info.Index}
			const adminUp, operational = 1, 5 // MIB_IFROW status values
			up := syscall.GetIfEntry(&row) == nil && row.AdminStatus == adminUp && row.OperStatus == operational
			a := adapter{index: info.Index, up: up, kind: info.Type, description: cString(info.Description[:])}
			for p := &info.IpAddressList; p != nil; p = p.Next {
				addr, err := netip.ParseAddr(cString(p.IpAddress.String[:]))
				mask := net.ParseIP(cString(p.IpMask.String[:])).To4()
				if ones, bits := net.IPMask(mask).Size(); err == nil && addr.Is4() && bits == 32 {
					a.addresses = append(a.addresses, netip.PrefixFrom(addr, ones))
				}
			}
			for g := &info.GatewayList; g != nil; g = g.Next {
				if gw, err := netip.ParseAddr(cString(g.IpAddress.String[:])); err == nil {
					a.gateways = append(a.gateways, gw)
				}
			}
			adapters = append(adapters, a)
		}
		return adapters
	}
	return nil
}

func cString(data []byte) string {
	if end := bytes.IndexByte(data, 0); end >= 0 {
		data = data[:end]
	}
	return string(data)
}

// Do not allow packets for the gateway to be routed beyond the local link.
func linkOnly(_, _ string, c syscall.RawConn) error {
	var optionErr error
	if err := c.Control(func(fd uintptr) {
		optionErr = syscall.SetsockoptInt(syscall.Handle(fd), syscall.IPPROTO_IP, syscall.IP_TTL, 1)
	}); err != nil {
		return err
	}
	return optionErr
}
