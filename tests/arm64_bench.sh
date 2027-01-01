#!/bin/sh
# PID 1 in the QEMU guest, with no emulated NIC. Never configure a host network.
[ "$$" = 1 ] && [ "$(cat /proc/device-tree/model)" = linux,dummy-virt ] || exit 77
trap 'poweroff -f' EXIT
set -eu
mode=$(cat /bench-mode)
echo "START bench $mode"

link() {
  ip netns add "$1"
  ip link add "$2" type veth peer name peer netns "$1"
  ip link set "$2" up
  ip addr add "$3.1/24" dev "$2"
  ip -n "$1" link set lo up
  ip -n "$1" link set peer up
  ip -n "$1" addr add "$3.2/24" dev peer
  ip -n "$1" route add default via "$3.1"
}
traffic() {
  # Two routed namespaces. A forwarding counter sees the slow path, whereas
  # the interface still sees packets forwarded via the software flow table.
  trial=$1
  nft add table inet bench
  nft add chain inet bench transit '{ type filter hook forward priority filter; policy accept; }'
  nft add counter inet bench slow_path
  nft add rule inet bench transit iifname eth1 tcp sport 8080 counter name slow_path
  if [ "$trial" = offload ]; then
    nft add flowtable inet bench fast_path '{ hook ingress priority 0; devices = { lan0, eth1 }; }'
    nft add rule inet bench transit ip protocol tcp flow add @fast_path
  else
    nft add rule inet bench transit ct state established accept
  fi
  /recorder collect eth1 wwan0 1 9 >"/tmp/$trial" &
  watch=$!
  sleep 1
  ip netns exec client curl -fsS --max-time 20 --limit-rate 192k http://192.0.2.2:8080/payload -o /tmp/received
  cmp /tmp/received /tmp/http/payload
  wait "$watch"
  sed "s/^/SAMPLE $trial /" "/tmp/$trial"
  bytes=$(nft list counter inet bench slow_path | awk '/packets/ {print $4}')
  echo "DATA $trial verified payload 1048576 slow path bytes $bytes"
  [ -n "$bytes" ]
  if [ "$trial" = plain ]; then
    [ "$bytes" -ge 1048576 ]
  else
    [ "$bytes" -gt 0 ] && [ "$bytes" -lt 524288 ] || exit 1
  fi
  nft delete table inet bench
}
rpc() {
  curl -fsS --max-time 12 -H 'Content-Type: application/json' --data-binary "$1" http://127.0.0.1:8080/ubus
}
poll() {
  token=$1
  n=0
  while [ "$n" -lt 6 ]; do
    rpc "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"call\",\"params\":[\"$token\",\"mango\",\"telemetry\",{}]}" >/tmp/rpc."$token"
    [ "$(jsonfilter -i /tmp/rpc."$token" -e '@.result[0]')" = 0 ] || exit 1
    jsonfilter -i /tmp/rpc."$token" -e '@.result[1]' | grep -q 'neighbors' || exit 1
    echo "DATA interval $n observer $2" >>/tmp/polls
    n=$((n+1))
    sleep 5
  done
}
case "$mode" in
dual)
  link client br-mguest 172.30.247
  link server eth1 192.0.2
  echo 1 >/proc/sys/net/ipv4/ip_forward
  echo 1 >/proc/sys/net/ipv6/conf/all/forwarding
  ip -6 addr add 2001:db8:1::1/64 dev br-mguest nodad
  ip -6 addr add 2001:db8:2::1/64 dev eth1 nodad
  ip -n client -6 addr add 2001:db8:1::2/64 dev peer nodad
  ip -n server -6 addr add 2001:db8:2::2/64 dev peer nodad
  ip -n client -6 route add default via 2001:db8:1::1
  ip -n server -6 route add default via 2001:db8:2::1
  mkdir /tmp/site
  echo reachable >/tmp/site/check
  ip netns exec server uhttpd -p 192.0.2.2:8080 -p '[2001:db8:2::2]:8080' -h /tmp/site
  addr4=192.0.2.2
  addr6='[2001:db8:2::2]'
  request() {
    ip netns exec client curl -sf --max-time 3 "http://$1:8080/check" | grep -q reachable
  }
  # Positive controls on both paths before installing the image's actual rules.
  request "$addr4"
  request "$addr6"
  echo 'PASS IPv4 and IPv6 controls'
  nft add table inet fw4
  nft 'add chain inet fw4 observe {type filter hook prerouting priority -250; policy accept;}'
  nft add rule inet fw4 observe ip6 daddr 2001:db8:2::2 tcp dport 8080 counter
  { echo 'table inet fw4 {';cat /etc/nftables.d/92-mango-stay.nft;echo '}'; } >/tmp/gate
  nft -f /tmp/gate
  nft add element inet fw4 mango_wan '{ "eth1" timeout 40s }'
  request "$addr4"
  if request "$addr6"; then exit 1; fi
  nft flush set inet fw4 mango_wan
  if request "$addr4" || request "$addr6"; then exit 1;fi
  ip -n client -6 addr show dev peer |grep '2001:db8:1::2/'
  nft list chain inet fw4 observe | grep -E 'counter packets [1-9]'
  echo 'PASS checkout blocks both families with IPv6 address retained'
  ;;
handover)
  link primary eth1 192.0.2
  link backup wwan0 198.51.100
  for ns in primary backup; do
    mkdir /tmp/"$ns"
    echo "$ns" >/tmp/"$ns"/who
    ip -n "$ns" addr add 203.0.113.9/32 dev lo
    ip netns exec "$ns" uhttpd -p 203.0.113.9:8080 -h /tmp/"$ns"
  done
  dd if=/dev/zero of=/tmp/primary/stream bs=65536 count=32
  ip route add default via 192.0.2.2 dev eth1
  curl -fsS --max-time 14 --limit-rate 128k http://203.0.113.9:8080/stream -o /tmp/stream &
  streaming=$!
  sleep 2
  [ -s /tmp/stream ] || exit 1
  ip route replace default via 198.51.100.2 dev wwan0
  ip link set eth1 down
  [ "$(curl -fsS --max-time 4 http://203.0.113.9:8080/who)" = backup ] || exit 1
  echo "PASS new TCP via backup"
  if wait "$streaming"; then echo "Old stream unexpectedly completed";exit 1;fi
  [ "$(wc -c </tmp/stream)" -lt 2097152 ] || exit 1
  echo "PASS old TCP interrupted"
  # Same client obtains a new address from an isolated DHCP server.
  ip link set eth1 up
  ip addr flush dev eth1
  cat >/tmp/lease <<'EOF'
#!/bin/sh
if [ "$1" = bound ] || [ "$1" = renew ]; then
  ip addr flush dev eth1
  ip addr add "$ip/24" dev eth1
  ip route replace default via 192.0.2.2 dev eth1
fi
EOF
  chmod 700 /tmp/lease
  for host in 31 32; do
    ip netns exec primary dnsmasq -k --port=0 --no-ping --dhcp-authoritative --dhcp-leasefile=/tmp/dhcp"$host" --interface=peer --bind-interfaces --dhcp-range=192.0.2."$host",192.0.2."$host",255.255.255.0,1h --log-facility=/tmp/dns"$host".log &
    server=$!
    sleep 1
    udhcpc -i eth1 -n -q -t4 -T2 -s /tmp/lease
    ip netns exec primary nft add table inet seen
    ip netns exec primary nft 'add chain inet seen rx { type filter hook input priority filter; policy accept; }'
    ip netns exec primary nft add rule inet seen rx ip saddr 192.0.2."$host" tcp dport 8080 counter
    [ "$(curl -fsS --max-time 4 http://203.0.113.9:8080/who)" = primary ] || exit 1
    ip netns exec primary nft list chain inet seen rx |grep -E 'counter packets [1-9]'
    ip netns exec primary nft delete table inet seen
    kill "$server"
    wait "$server" || true
    echo "PASS observed DHCP source $host"
  done
  ;;
routes)
  # The same URL exists behind two independent, disconnected uplinks.
  # Check the server's reply, separately from the observed routing table.
  link primary eth1 192.0.2
  link backup wwan0 198.51.100
  for ns in primary backup; do
    mkdir /tmp/"$ns"
    echo "$ns" >/tmp/"$ns"/who
    ip -n "$ns" addr add 203.0.113.9/32 dev lo
    ip netns exec "$ns" uhttpd -p 203.0.113.9:8080 -h /tmp/"$ns"
  done
  ip route add default via 192.0.2.2 dev eth1
  check_path() {
    [ "$(curl -fsS --max-time 3 http://203.0.113.9:8080/who)" = "$1" ] || exit 1
  }
  check_path primary
  /recorder collect eth1 wwan0 1 44 >/tmp/routes &
  watch=$!
  sleep 2
  i=0
  while [ "$i" -lt 10 ]; do
    ip route replace default via 198.51.100.2 dev wwan0
    ip link set eth1 down
    check_path backup
    sleep 2
    ip link set eth1 up
    ip route replace default via 192.0.2.2 dev eth1
    check_path primary
    i=$((i+1))
    echo "DATA confirmed return $i"
    sleep 2
  done
  wait "$watch"
  sed 's/^/SAMPLE routes /' /tmp/routes
  /recorder cycles /tmp/routes 1
  ;;
flow)
  printf '%s\n' nf_flow_table nf_flow_table_inet nft_flow_offload >/tmp/kmods/02
  kmodloader /tmp/kmods/
  link client lan0 198.51.100
  link server eth1 192.0.2
  echo 1 >/proc/sys/net/ipv4/ip_forward
  mkdir /tmp/http
  dd if=/dev/zero of=/tmp/http/payload bs=65536 count=16
  ip netns exec server uhttpd -p 192.0.2.2:8080 -h /tmp/http
  traffic plain
  traffic offload
  /recorder flow /tmp/plain /tmp/offload 1048576
  ;;
poll1|poll5)
  mkdir -p /tmp/run/rpcd /tmp/sysinfo
  echo xiaomi,ax3600 >/tmp/sysinfo/board_name
  ip link add eth1 type dummy
  ip link set eth1 up
  rpcd -s /var/run/ubus/ubus.sock &
  uhttpd -p 127.0.0.1:8080 -h /www -u /ubus -U /var/run/ubus/ubus.sock
  sleep 3
  ubus list mango | grep -q mango
  clients=${mode#poll}
  n=0
  tokens=""
  while [ "$n" -lt "$clients" ]; do
    token=$(rpc @/login | jsonfilter -e '@.result[1].ubus_rpc_session')
    [ "${#token}" -eq 32 ] || exit 1
    case " $tokens " in *" $token "*) exit 1;; esac
    tokens="$tokens $token"
    n=$((n+1))
  done
  echo "DATA authenticated clients $clients"
  /recorder collect eth1 wwan0 1 36 >"/tmp/$mode" &
  watch=$!
  children=""
  n=0
  for token in $tokens; do
    n=$((n+1))
    poll "$token" "$n" &
    children="$children $!"
  done
  for pid in $children; do wait "$pid"; done
  wait "$watch"
  cat /tmp/polls
  echo "DATA completed telemetry calls $((clients*6))"
  sed "s/^/SAMPLE $mode /" "/tmp/$mode"
  ;;
*) exit 1;;
esac
echo "PASS bench $mode"
echo EOT
