//go:build bundled

package main

import _ "embed"

//go:embed payload.arm64
var module []byte
