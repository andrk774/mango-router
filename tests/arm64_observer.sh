#!/bin/sh
# Only PID 1 of a NIC-less ARM64 guest. No network settings of the host are used.
[ "$$" = 1 ] && [ "$(cat /proc/device-tree/model)" = linux,dummy-virt ] || exit 77
trap 'poweroff -f' EXIT
set -eu
reference=$(cat /reference)
now=$(date +%s)
offset=$((now-reference))
echo "CLOCK host_sample=$reference board=$now delta=$offset"
# Host sample precedes packing the initramfs, so it includes launch latency.
if [ "$offset" -gt 60 ] || [ "$offset" -lt -2 ]; then echo 'WARN guest clock or boot delay'; fi
echo "CLOCK test_offset=$((now-reference+3600))"
echo 'BEGIN network'
for n in client witness target; do
  ip netns add "$n"
  ip -n "$n" link set lo up
done
ip link add br-lan type veth peer name peer netns client
ip link add wwan0 type veth peer name via-router netns target
ip -n witness link add direct type veth peer name via-witness netns target
ip addr add 192.0.2.1/24 dev br-lan
ip addr add 198.51.100.1/24 dev wwan0
ip link set br-lan up
ip link set wwan0 up
ip -n client addr add 192.0.2.2/24 dev peer
ip -n client link set peer up
ip -n target addr add 198.51.100.2/24 dev via-router
ip -n target link set via-router up
ip -n target addr add 198.18.0.1/24 dev via-witness
ip -n target link set via-witness up
ip -n witness addr add 198.18.0.2/24 dev direct
ip -n witness link set direct up
ip -n target addr add 203.0.113.155/32 dev lo
ip -n client route add default via 192.0.2.1
ip -n witness route add default via 198.18.0.1
ip -n target route add 192.0.2.0/24 via 198.51.100.1
ip route add 203.0.113.155/32 via 198.51.100.2
echo 1 >/proc/sys/net/ipv4/ip_forward
mkdir -p /tmp/site
echo witness-ok >/tmp/site/check
chmod 755 /tmp/site
chmod 644 /tmp/site/check
ip netns exec target uhttpd -p 203.0.113.155:8080 -h /tmp/site
ip netns exec target curl -fsS --retry 2 --retry-connrefused --max-time 5 http://203.0.113.155:8080/check
stamp() { cut -d' ' -f1 /proc/uptime; }
probe() {
  if ip netns exec "$1" curl -fsS --max-time 3 http://203.0.113.155:8080/check | grep -q witness-ok; then
    echo 1
  else echo 0; fi
}
observe() {
  start=$(stamp)
  probe witness >/tmp/witness &
  pid=$!
  route=$(probe client)
  wait "$pid"
  ref=$(cat /tmp/witness)
  echo "PROBE $start $(stamp) $route $ref"
  if [ "$route$ref" = 00 ]; then echo "STOP unresolved";return 2;fi
}
observe
ip route del 203.0.113.155/32 via 198.51.100.2
observe
sleep 1
observe
ip route add 203.0.113.155/32 via 198.51.100.2
observe
echo "RECOVERY $(stamp)"
sleep 1
echo "PRIMARY_READY $(stamp)"
ip -n target addr del 203.0.113.155/32 dev lo
while observe;do echo 'unexpected service after target loss';exit 1;done
echo EOT
