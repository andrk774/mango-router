#!/bin/sh
# Internal virtual WAN and WireGuard peer only. Keys are ephemeral and stay in RAM.
[ "$$" = 1 ] && [ "$(cat /proc/device-tree/model)" = linux,dummy-virt ] || exit 77
trap 'poweroff -f' EXIT
set -e
umask 077
ln -s /proc/self/fd/0 /dev/stdin
ln -s /proc/self/fd /dev/fd
mkdir -p /tmp/state /tmp/resolv.conf.d /tmp/lock /tmp/site
ip netns add external
ip netns add user
ip link add eth1 type veth peer name peer netns external
ip link add br-lan type veth peer name peer netns user
ip -n external link set peer up
ip -n external link set lo up
ip -n external addr add 198.51.100.2/24 dev peer
ip -n external addr add 203.0.113.5/32 dev peer
ip -n external route add default via 198.51.100.1
ip -n user link set peer up
ip -n user link set lo up
ip -n user addr add 192.168.1.55/24 dev peer
ip -n user addr add 192.168.1.56/24 dev peer
ip -n user route add default via 192.168.1.1
echo 1 >/proc/sys/net/ipv4/ip_forward
echo mango >/tmp/site/test
chmod 755 /tmp/site
chmod 644 /tmp/site/test
ip netns exec external uhttpd -h /tmp/site -p 0.0.0.0:8080
wg genkey >/tmp/server.key
wg genkey >/tmp/client.key
ip -n external link add wghub type wireguard
ip -n external addr add 10.71.1.1/24 dev wghub
ip netns exec external wg set wghub listen-port 51820 private-key /tmp/server.key peer "$(wg pubkey </tmp/client.key)" allowed-ips 10.71.1.2/32,192.168.1.0/24
ip -n external link set wghub up
cat >/etc/config/network <<EOF
config interface 'lan'
 option proto 'static'
 option device 'br-lan'
 option ipaddr '192.168.1.1/24'
config interface 'wan'
 option proto 'static'
 option device 'eth1'
 option ipaddr '198.51.100.1/24'
 option gateway '198.51.100.2'
config interface 'wgwork'
 option proto 'wireguard'
 option private_key '$(cat /tmp/client.key)'
 list addresses '10.71.1.2/24'
config wireguard_wgwork 'peer'
 option public_key '$(wg pubkey </tmp/server.key)'
 option endpoint_host '198.51.100.2'
 option endpoint_port '51820'
 list allowed_ips '0.0.0.0/0'
 option route_allowed_ips '0'
EOF
uci batch </fixtures
uci set pbr.config.enabled=1
uci set pbr.config.resolver_set=none
uci add_list pbr.config.supported_interface=wgwork
uci add_list firewall.@zone[1].network=wgwork
uci commit
netifd -h /bin/true -S -l 3 &
ubus -t 45 wait_for network.interface.wan network.interface.wgwork
for i in $(seq 1 30); do
  ip -4 addr show dev wgwork 2>/dev/null | grep -q 10.71.1.2 && break
  sleep 1
done
ip -4 addr show dev wgwork | grep -q 10.71.1.2 || exit 1
fw4 start
probe() {
  ip netns exec user curl -sf --max-time 5 --interface "192.168.1.$1" http://203.0.113.5:8080/test | grep -q mango
}
pbr() {
  ucode -S -L /lib/pbr /lib/pbr/cli.uc -- start_service on_start >/tmp/pbr-status
  ip rule show
  ip route show table pbr_wgwork || true
  nft list ruleset | grep 'Mango Work'
}
pbr
probe 55
ip netns exec external wg show wghub transfer | awk '$2>0 && $3>0{ok=1}END{exit !ok}'
echo 'PASS connected VPN'
ubus call network.interface.wgwork down
sleep 2
pbr
ip route show table pbr_wgwork | grep -q unreachable || exit 1
if probe 55; then echo 'FAIL strict mode forwarded through WAN'; exit 1; fi
probe 56
echo 'PASS strict VPN'
uci set pbr.config.strict_enforcement=0
uci commit pbr
pbr
probe 55
probe 56
echo 'PASS direct fallback'
echo EOT
