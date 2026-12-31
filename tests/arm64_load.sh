#!/bin/sh
# Isolated ARM64 virtual guest only. No WAN connectivity.
[ "$$" = 1 ] && [ "$(cat /proc/device-tree/model)" = linux,dummy-virt ] || exit 77
trap 'poweroff -f' EXIT
set -e
link() {
  ns=$1
  nic=$2
  subnet=$3
  ip netns add "$ns"
  if [ "$nic" = eth1 ]; then
    ip link add eth1 type veth peer name peer netns "$ns"
  else
    ip link add "$nic" type bridge
    ip link add "$ns-edge" type veth peer name peer netns "$ns"
    ip link set "$ns-edge" master "$nic"
    ip link set "$ns-edge" up
  fi
  ip link set "$nic" up
  ip addr add "$subnet.1/24" dev "$nic"
  ip -n "$ns" link set lo up
  ip -n "$ns" link set peer up
  ip -n "$ns" addr add "$subnet.2/24" dev peer
  ip -n "$ns" addr add "$subnet.3/24" dev peer
  ip -n "$ns" route add default via "$subnet.1"
}
link uplink eth1 198.51.100
ip -n uplink addr del 198.51.100.3/24 dev peer
ip addr add 198.51.100.3/24 dev eth1
link owner br-lan 192.168.1
link visitors br-mguest 172.30.247
echo 1 >/proc/sys/net/ipv4/ip_forward
uci batch </fixtures
uci commit sqm
/usr/lib/sqm/run.sh start
tc qdisc show
MANGO_GUEST=disposable /probe -test.v -test.run '^TestVirtualLoad$'
echo EOT
poweroff -f
