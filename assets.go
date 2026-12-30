// Package assets shares the same UI between the OpenWrt image and stock agent.
package assets

import "embed"

//go:embed web licenses
var Files embed.FS
