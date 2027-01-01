#!/bin/sh
# This script is PID 1 inside the disposable QEMU guest only.
[ "$$" = 1 ] || exit 77
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
mount -t proc proc /proc || exit 77
mount -t sysfs sys /sys || exit 77
[ "$(cat /proc/device-tree/model)" = linux,dummy-virt ] || exit 77
mknod /dev/null c 1 3
mknod /dev/zero c 1 5
mknod /dev/urandom c 1 9
mknod /dev/random c 1 8
exec </dev/console >/dev/console 2>&1
mkdir -p /tmp/run/ubus /tmp/.uci /tmp/log /tmp/kmods /tmp/hosts
echo QEMU "$(cat /proc/device-tree/model)" "$(uname -a)"
# Backups are strictly parsed out of tree. Nothing under /imports is sourced.
for f in /imports/*; do
  pkg=${f##*/}
  if ! uci -s -c /imports export "$pkg" >/tmp/parsed 2>/dev/null || ! grep -q '^config ' /tmp/parsed; then
    echo "FAIL imported syntax $pkg"
    poweroff -f
    exit 1
  fi
  echo "PASS imported syntax $pkg"
done
echo "UNVERIFIED physical ports, switch, radio, channel, calibration, driver and boot"
ip link set lo up
for x in nf_tables nf_conntrack nft_ct sch_htb cls_u32 sch_cake dummy veth nf_nat nft_nat nft_chain_nat nft_masq nft_reject_inet nft_limit nft_redir nft_fib_inet ifb sch_ingress act_mirred; do echo "$x"; done >/tmp/kmods/01
if [ -x /vpn ]; then echo wireguard >>/tmp/kmods/01; fi
kmodloader /tmp/kmods/
ubusd &
if [ -x /scenario ]; then exec /scenario; fi
if [ -x /vpn ]; then exec /vpn; fi
if [ -x /load ]; then exec /load; fi
ip link add br-lan type bridge
ip link set br-lan up
ip addr add 192.168.1.1/24 dev br-lan
ip netns add child
ip link add edge type veth peer name child0 netns child
ip link set edge master br-lan
ip link set edge up
ip netns exec child ip link set child0 address 02:00:00:00:00:31
ip netns exec child ip link set child0 up
ip netns exec child ip link set lo up

cat >/etc/config/firewall <<'EOF'
config defaults
 option input 'REJECT'
 option output 'ACCEPT'
 option forward 'DROP'
config zone 'lan'
 option name 'lan'
 list device 'br-lan'
 option input 'ACCEPT'
 option output 'ACCEPT'
 option forward 'DROP'
config zone 'printers'
 option name 'printers'
 list device 'prn0'
 option input 'DROP'
 option output 'ACCEPT'
 option forward 'DROP'
config zone 'iot'
 option name 'iot'
 list device 'iot0'
 option input 'DROP'
 option output 'ACCEPT'
 option forward 'DROP'
EOF
uci batch </fixtures || exit 1
uci changes | grep -q mango_printer
uci commit || exit 1
uci export firewall >/tmp/fwsaved
uci set firewall.mango_printer.dest_port=1234 || exit 1
[ "$(uci get firewall.mango_printer.dest_port)" = 1234 ] || exit 1
uci revert firewall || exit 1
uci export firewall | cmp - /tmp/fwsaved || exit 1
echo 'PASS UCI import and revert'
(
 . /lib/functions.sh
 . /etc/init.d/dnsmasq
 CONFIGFILE_TMP=/tmp/dns.conf
 HOSTFILE_TMP=/tmp/hosts/dhcp
 config_load dhcp
 config_foreach dhcp_domain_add domain
 config_foreach dhcp_tag_add tag
 config_foreach dhcp_mac_add mac
 config_foreach dhcp_host_add host
)
cat /tmp/hosts/dhcp /tmp/dns.conf
dnsmasq --no-ping --log-dhcp --dhcp-leasefile=/tmp/dhcp.leases --no-resolv --local-service --conf-file=/tmp/dns.conf --addn-hosts=/tmp/hosts/dhcp --dhcp-range=192.168.1.100,192.168.1.150,1h --log-facility=/tmp/dns.log
nslookup office.home.arpa 127.0.0.1 | grep -F 192.168.1.55 && echo 'PASS local DNS'
cat >/tmp/dhcp <<'EOF'
#!/bin/sh
echo "$1 $ip $dns" >/tmp/dhcp.result
EOF
chmod +x /tmp/dhcp
ip netns exec child udhcpc -i child0 -n -q -t4 -T2 -s /tmp/dhcp
cat /tmp/dhcp.result
grep -q 'bound .* 9.9.9.9' /tmp/dhcp.result && echo 'PASS DHCP DNS'
ip netns exec child ip link set child0 address 02:00:00:00:00:33
ip netns exec child udhcpc -i child0 -n -q -t4 -T2 -s /tmp/dhcp
cat /tmp/dhcp.result
grep -q 'bound .* 192.168.1.1' /tmp/dhcp.result && echo 'PASS unrelated client'
ip netns exec child ip link set child0 address 02:00:00:00:00:31
ip netns exec child ip addr add 192.168.1.55/24 dev child0
ip netns exec child ip route add default via 192.168.1.1
pair() {
  ip netns add "$1"
  ip link add "$2" type veth peer name peer netns "$1"
  ip link set "$2" up
  ip addr add "$3.1/24" dev "$2"
  ip -n "$1" link set peer address "02:00:00:00:00:$4"
  ip -n "$1" link set peer up
  ip -n "$1" link set lo up
  ip -n "$1" addr add "$3.55/24" dev peer
  ip -n "$1" route add default via "$3.1"
}
pair sensor iot0 192.168.3 32
pair printer prn0 192.168.2 34
echo 1 >/proc/sys/net/ipv4/ip_forward
echo mango >/tmp/check
mkdir /tmp/site
mv /tmp/check /tmp/site/
for ns in child printer; do
  ip netns exec "$ns" uhttpd -h /tmp/site -p 0.0.0.0:631 -p 0.0.0.0:8883
done
fw4 print >/tmp/fw
grep -E 'Mango|mango_wan' /tmp/fw
nft -f /tmp/fw || exit 1
nft list sets
probe() {
  ip netns exec "$1" curl --max-time 2 -sf "http://$2:$3/check" | grep -q mango
}
if probe child 192.168.2.55 631 && ! probe child 192.168.2.55 8883 && probe printer 127.0.0.1 8883; then
  echo 'PASS IPP permitted and alternate port denied'
fi
if probe sensor 192.168.1.55 8883 && ! probe sensor 192.168.1.55 631 && probe child 127.0.0.1 631; then
  echo 'PASS MQTT permitted and alternate port denied'
fi
nft list chain inet fw4 forward_iot
ip -n sensor link set peer address 02:00:00:00:00:39
ip neigh flush dev iot0
if ! probe sensor 192.168.1.55 8883; then echo 'PASS other sensor denied'; fi
# Reload the policy while the unlisted station retains its IP.
# This guest loads fw4 output directly, without procd service state.
fw4 print >/tmp/fw-reload || exit 1
(
  for n in 1 2 3 4; do
    if probe sensor 192.168.1.55 8883; then touch /tmp/leaked; fi
  done
) &
guard=$!
nft -f /tmp/fw-reload || exit 1
wait "$guard"
if [ -e /tmp/leaked ] || probe sensor 192.168.1.55 8883; then exit 1;fi
ip -n sensor link set peer address 02:00:00:00:00:32
ip neigh flush dev iot0
probe sensor 192.168.1.55 8883 && echo 'PASS isolation survives policy reload'
nft add element inet fw4 mango_wan '{ "eth1" timeout 40s }'
nft add element inet fw4 mango_wan2 '{ "eth1" timeout 40s }'
nft list set inet fw4 mango_wan | grep -q eth1 || exit 1
nft flush set inet fw4 mango_wan || exit 1
nft list set inet fw4 mango_wan >/tmp/first || exit 1
! grep -q eth1 /tmp/first && nft list set inet fw4 mango_wan2 | grep -q eth1 && echo 'PASS independent checkout'
nft flush set inet fw4 mango_wan2
nft add element inet fw4 mango_wan2 '{ "eth1" timeout 1s }'
sleep 2
nft list set inet fw4 mango_wan2 >/tmp/expired && ! grep -q eth1 /tmp/expired && echo 'PASS kernel expiry'
ip link add eth1 type dummy
ip link set eth1 up
ip link add wwan0 type dummy
ip link set wwan0 up
MANGO_GUEST=disposable /probe -test.v -test.run '^TestVirtual$'
ip link add br-mguest type bridge
ip link set br-mguest up
MANGO_GUEST=disposable /watch -test.v -test.run '^TestVirtualRoutes$' &
recorder=$!
/usr/lib/sqm/run.sh start
tc qdisc show >/tmp/queues
cat /tmp/queues
wait "$recorder"
echo EOT
poweroff -f
