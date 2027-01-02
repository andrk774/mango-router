//go:build !bundled

package main

// Unit tests and source-only builds cannot install a missing helper.
var module []byte
