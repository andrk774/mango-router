#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
umask 022
mkdir -p out
work=$(mktemp -d out/beam-XXXXXX)
trap 'rm -rf -- "$work"' EXIT
dest=$work/beam-root
for file in etc/init.d/mango-guard etc/uci-defaults/99-mango-guard etc/hotplug.d/iface/96-mango-guard usr/libexec/rpcd/mango_guard; do
    sh -n "beam/root/$file"
    install -Dm755 "beam/root/$file" "$dest/$file"
done
for file in usr/share/rpcd/acl.d/mango-guard.json lib/upgrade/keep.d/mango-guard; do
    install -Dm644 "beam/root/$file" "$dest/$file"
done
install -dm755 "$dest/usr/sbin" "$dest/www/mango"
install -m644 beam/web/{index.html,beam.js,beam.css} web/{latin.woff2,cyrillic.woff2,icons.js,icon.svg,wifi-guard.js} licenses/{Lucide,Manrope}.txt "$dest/www/mango/"
CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -trimpath -buildvcs=false -ldflags='-s -w' -o "$dest/usr/sbin/mango-guard" ./beam
chmod 755 "$dest/usr/sbin/mango-guard"
if [[ -e out/beam-root ]]; then
    if [[ ! -d out/beam-root || -L out/beam-root || -e out/beam-root/etc/mango-guard.json ]]; then
        echo 'Unexpected output path. Preserve your configuration first.' >&2
        exit 1
    fi
    mv out/beam-root "$work/previous"
fi
mv "$dest" out/beam-root
echo 'Mango Router · Beam WRT RC06 · ARM64 overlay built.'
