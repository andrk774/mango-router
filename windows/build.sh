#!/usr/bin/env bash
# Build with Linux x64, Go, Pillow and NSIS. No router or network required.
set -euo pipefail
cd "$(dirname "$0")/.."
export CGO_ENABLED=0 GOTOOLCHAIN=local GOPROXY=off
umask 022
mkdir -p out
dir=$(mktemp -d out/wizard-XXXXXXXX)
trap 'rm -rf -- "$dir"' EXIT
cp windows/*.go windows/temporary.sh "$dir/"
cp -R windows/ui "$dir/"
GOOS=linux GOARCH=arm64 go build -trimpath -buildvcs=false -ldflags='-s -w' \
  -o "$dir/payload.arm64" stock/probe.go stock/stream.go stock/stream_main.go
sha256sum "$dir/payload.arm64"
GOOS=windows GOARCH=amd64 go build -trimpath -buildvcs=false -tags bundled \
  -ldflags='-H=windowsgui -s -w' -o out/Mango-Router.exe "./$dir"
python3 windows/brand.py
"${MAKENSIS:-makensis}" -WX windows/setup.nsi
(
  cd out
  sha256sum Mango-Router-Setup-0.2.1-x64.exe Mango-Router.exe > SHA256SUMS-Windows.txt
  sha256sum -c SHA256SUMS-Windows.txt
)
