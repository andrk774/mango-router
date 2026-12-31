#!/usr/bin/env bash
set -euo pipefail
umask 022
cd "$(dirname "$0")/.."
root=$PWD
python3 tools/panel_check.py
mkdir -p out
case "${1:-all}" in
  demo|stock|ax3600|ax3600-lite|all) target=${1:-all} ;;
  *) echo "Usage: tools/build.sh [demo|stock|ax3600|ax3600-lite|all]" >&2; exit 2 ;;
esac
if [[ $target == all || $target == demo ]]; then
  python3 tools/demo.py
fi
if [[ $target == all || $target == stock ]]; then
  go test ./...
  CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -trimpath -buildvcs=false -ldflags='-s -w' -o out/mango-be7000 ./stock
fi
if [[ $target == all || $target == ax3600 || $target == ax3600-lite ]]; then
  profile=ax3600
  if [[ $target == ax3600-lite ]]; then profile=ax3600-lite; fi
  version=25.12.7
  url="https://downloads.openwrt.org/releases/$version/targets/qualcommax/ipq807x"
  filename="openwrt-imagebuilder-$version-qualcommax-ipq807x.Linux-x86_64.tar.zst"
  checksum=69fb366b8b8d21f458ce336c3a1c5f4483b676556a283d1b2c579096bce87133
  cache=${CACHE_DIR:-"$HOME/.cache/mango-router/$version"}
  mkdir -p "$cache"
  work=$(mktemp -d "$cache/build.XXXXXXXX")
  trap 'rm -rf -- "$work"' EXIT
  if [[ -z ${IB_DIR:-} ]]; then
    if [[ ! -f $cache/$filename ]]; then
      curl --fail --location --retry 3 --proto '=https' -o "$work/download" "$url/$filename"
      mv "$work/download" "$cache/$filename"
    fi
    printf '%s  %s\n' "$checksum" "$cache/$filename" | sha256sum --check -
    IB_DIR="$work/ib"
    mkdir "$IB_DIR"
    tar --zstd -xf "$cache/$filename" --strip-components=1 -C "$IB_DIR"
  fi
  grep -qx 'CONFIG_SIGNATURE_CHECK=y' "$IB_DIR/.config"
  mkdir -p "$work/files/www/mango/licenses"
  cp -R overlay/. "$work/files/"
  cp web/* "$work/files/www/mango/"
  if [[ $profile == ax3600-lite ]]; then
    cp build/platform-lite.json "$work/files/www/mango/platform.json"
  fi
  cp licenses/*.txt "$work/files/www/mango/licenses/"
  find "$work/files" -type d -exec chmod 755 {} +
  find "$work/files" -type f -exec chmod 644 {} +
  mkdir -p "$work/files/usr/libexec/rpcd"
  CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -trimpath -buildvcs=false -ldflags='-s -w' -o "$work/files/usr/libexec/rpcd/mango" ./guest
  chmod 755 "$work/files/etc/uci-defaults/99-mango-router" "$work/files/etc/init.d/mango-stay" "$work/files/usr/libexec/rpcd/mango"
  export OPENSSL_CONF=${OPENSSL_CONF:-/etc/ssl/openssl.cnf}
  # Some container UID maps reject even emulated chown(0, 0). Leave the
  # ownership records with fakeroot and verify the resulting SquashFS below.
  export FAKEROOTDONTTRYCHOWN=${FAKEROOTDONTTRYCHOWN:-1}
  make -C "$IB_DIR" image PROFILE=xiaomi_ax3600 EXTRA_IMAGE_NAME=mango-router-0.1.0 \
    FILES="$work/files" DISABLED_SERVICES=mwan3 PACKAGES="$(cat "build/$profile.packages")"
  python3 tools/verify.py "$IB_DIR" "$profile" | tee "out/$profile-verification.txt"
  if [[ $profile == ax3600-lite && -s out/ax3600.manifest && -s out/mango-router-0.1.0-ax3600-sysupgrade.bin ]]; then
    python3 tools/profiles.py out/ax3600.manifest out/ax3600-lite.manifest --images \
      out/mango-router-0.1.0-ax3600-sysupgrade.bin out/mango-router-0.1.0-ax3600-lite-sysupgrade.bin
  fi
fi
