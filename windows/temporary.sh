# Fixed OpenSSH command. No user strings are interpolated into this program.
set -eu
umask 077
export LC_ALL=C
test "$(uname -m)" = aarch64
test -r /etc/config/xiaoqiang || test -r /etc/rom_version
for f in /proc/uptime /proc/net/route /proc/net/dev /proc/loadavg /proc/meminfo; do test -r "$f"; done
for c in mktemp head sha256sum chmod rm rmdir; do command -v "$c" >/dev/null; done
# Never write to a flash-backed /tmp. Require memory for the helper and the OS.
awk '$2=="/tmp" { mounts++; ram=($3=="tmpfs") } END {exit !(mounts==1 && ram)}' /proc/mounts
awk '$1=="MemAvailable:" && $3=="kB" && $2>=32768 {ok=1} END {exit !ok}' /proc/meminfo
df -k /tmp | awk 'END {exit !($4~/^[0-9]+$/ && $4>=8192 && $NF=="/tmp")}'
version=$(
  for f in /etc/config/xiaoqiang /etc/rom_version; do
    if test -r "$f"; then cat "$f"; printf '\n'; fi
  done | awk '
  {
    gsub(/[\047"=]/, " ")
    i=($1=="option" ? 2 : 1)
    field=toupper($i); value=$(i+1)
    if (field=="HARDWARE") { hw++; if (toupper(value)!="RC06" || NF!=i+1) bad=1 }
    if (field=="ROM" || field=="ROM_VERSION") {
      if ((rom!="" && rom!=value) || NF!=i+1) bad=1
      rom=value
    }
  }
  END { if (!hw || bad || length(rom)>48 || rom!~/^[0-9]+\.[0-9]+\.[0-9]+(\.[0-9]+)?([-_][a-zA-Z0-9.-]+)?$/) exit 1; print rom }'
)
printf 'RC06 %s\n' "$version"
# Wait for a match with the independently obtained HTTP result before writing.
IFS= read -r request
test "$request" = 'install-temporary'
d=$(mktemp -d /tmp/mango-XXXXXXXX)
trap 'rm -f "$d/monitor"; rmdir "$d"' EXIT
trap 'exit 1' HUP INT TERM
head -c @SIZE@ > "$d/monitor"
test "$(sha256sum < "$d/monitor" | awk '{print $1}')" = '@DIGEST@'
chmod 700 "$d/monitor"
printf 'verified\n'
"$d/monitor"
