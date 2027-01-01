#!/bin/sh
# PID 1 of an isolated QEMU guest. The only drive is created from scratch by the test.
[ "$$" = 1 ] || exit 77
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
mount -t proc proc /proc || exit 1
mount -t sysfs sys /sys || exit 1
[ "$(cat /proc/device-tree/model)" = linux,dummy-virt ] || exit 77
exec </dev/console >/dev/console 2>&1
set -eu
trap 'echo FAIL; poweroff -f' EXIT
mknod /dev/null c 1 3
mknod /dev/urandom c 1 9
n=0
until test -r /sys/class/block/vda/dev; do
  n=$((n+1))
  [ "$n" -le 5 ] || exit 1
  sleep 1
done
dev=$(cat /sys/class/block/vda/dev)
mknod /dev/vda b "${dev%:*}" "${dev#*:}"
mount -t ext4 /dev/vda /mnt
mkdir -p /mnt/config /tmp/.uci
round=$(sed -n 's/.*mango_round=\([0-9]*\).*/\1/p' /proc/cmdline)
boot=$(cat /proc/sys/kernel/random/boot_id)
file=/mnt/config/dhcp
cfg() { uci -c /mnt/config "$@"; }
if [ "$round" = 0 ]; then
  [ ! -f "$file" ] || exit 1
  echo "config domain 'mango_home_lab'" >"$file"
else
  [ "$(cfg get dhcp.mango_home_lab.ip)" = "192.168.1.$((round+10))" ] || exit 1
  [ "$(cfg get dhcp.mango_home_lab.name)" = lab.home.arpa ] || exit 1
  echo "READ $boot $(sha256sum "$file" | cut -d' ' -f1)"
fi
cfg set dhcp.mango_home_lab.name=lab.home.arpa
cfg set "dhcp.mango_home_lab.ip=192.168.1.$((round+11))"
cfg commit dhcp
sync
digest=$(sha256sum "$file" | cut -d' ' -f1)
# A second edit, not committed, must never become the recovered value.
cfg set dhcp.mango_home_lab.ip=192.168.1.251
[ "$(cfg get dhcp.mango_home_lab.ip)" = 192.168.1.251 ] || exit 1
echo "CUT $boot $digest"
while :; do sleep 60; done
