#!/bin/sh
# Runs only as PID 1 in the disposable, NIC-less QEMU guest.
[ "$$" = 1 ] && [ "$(cat /proc/device-tree/model)" = linux,dummy-virt ] || exit 77
trap 'poweroff -f' EXIT
set -e
umask 077
ln -s /proc/self/fd/0 /dev/stdin
ln -s /proc/self/fd /dev/fd
mkdir -p /tmp/state /tmp/resolv.conf.d /tmp/lock /tmp/wanmods
for mod in x_tables ip_set ip_set_hash_net ip_set_hash_ip ip_set_list_set xt_set xt_tcpudp xt_mark xt_connmark xt_conntrack xt_statistic xt_comment nft_compat; do
  echo "$mod"
done >/tmp/wanmods/01
kmodloader /tmp/wanmods/
echo 1 >/proc/sys/net/ipv4/ip_forward

pair() {
  ip netns add "$1"
  ip link add "$2" type veth peer name peer netns "$1"
  ip -n "$1" link set peer up
  ip -n "$1" link set lo up
  ip -n "$1" addr add "$3/24" dev peer
  ip -n "$1" route add default via "$4"
}
pair user br-lan 192.168.1.55 192.168.1.1
ip -n user addr add 192.168.1.56/24 dev peer
pair primary eth1 192.0.2.2 192.0.2.1
pair reserve wwan0 198.51.100.1 198.51.100.2
for name in primary reserve; do
  ip -n "$name" addr add 203.0.113.5/32 dev lo
  mkdir "/tmp/$name"
  echo "$name" >"/tmp/$name/check"
  chmod 755 "/tmp/$name"
  chmod 644 "/tmp/$name/check"
  ip netns exec "$name" uhttpd -h "/tmp/$name" -p 203.0.113.5:8080
done
cat >/etc/config/network <<'EOF'
config interface 'lan'
 option proto 'static'
 option device 'br-lan'
 option ipaddr '192.168.1.1/24'
config interface 'wan'
 option proto 'static'
 option device 'eth1'
 option ipaddr '192.0.2.1/24'
 option gateway '192.0.2.2'
 option metric '10'
config interface 'wwan'
 option proto 'static'
 option device 'wwan0'
 option ipaddr '198.51.100.2/24'
 option gateway '198.51.100.1'
 option metric '20'
EOF
cat >/etc/config/mwan3 <<'EOF'
config globals 'globals'
 option mmx_mask '0x3F00'
config interface 'wan'
 option enabled '1'
 option interval '5'
 option timeout '1'
 option down '2'
 list track_ip '192.0.2.2'
config interface 'wwan'
 option enabled '1'
 option interval '5'
 option timeout '1'
 option down '2'
 option up '3'
 list track_ip '198.51.100.1'
EOF
grep ' mwan3\.' /fixtures | uci batch
uci commit mwan3
uci export mwan3
netifd -h /bin/true -S -l 3 &
ubus -t 45 wait_for network.interface.wan network.interface.wwan
sleep 3
probe() {
  ip netns exec user curl -sf --max-time 8 --interface "192.168.1.$1" http://203.0.113.5:8080/check
}
# Baseline before policy routing. No procd in the initramfs, so initialize
# directly like the service and start the two trackers ourselves. The initial
# ifup checks for procd-managed trackers can log 'Command failed: Not found'.
[ "$(probe 55)" = primary ]
[ "$(probe 56)" = primary ]
(
 set +e
 . /lib/functions.sh
 . /lib/functions/network.sh
 . /lib/mwan3/mwan3.sh
 LOG() { if [ "$1" != debug ]; then echo "$*" > /dev/console; fi; }
 mwan3_init
 mwan3_update_iface_to_table
 mwan3_set_dynamic_ipset
 mwan3_set_connected_ipset
 mwan3_set_custom_ipset
 mwan3_set_general_rules
 mwan3_set_general_iptables
 config_foreach mwan3_ifup interface init
 wait $hotplug_pids
 mwan3_create_iface_route wan eth1
 mwan3_create_iface_route wwan wwan0
 mwan3_set_policies_iptables
 mwan3_set_user_rules
 true
)
ip rule show
ip route show table 1
ip route show table 2
iptables -t mangle -S mwan3_rules
status=/tmp/run/mwan3track
now() { cut -d. -f1 /proc/uptime; }
primary() {
  [ "$(probe 55)" = primary ]
  [ "$(probe 56)" = primary ]
  echo "Both on primary, t=$(now)"
}
denied() {
  # Require an actual packet marked unreachable, not just a failed curl.
  iptables -t mangle -Z "$2"
  if response=$(probe "$1"); then echo "Unexpected access to $response"; exit 1; fi
  counters=$(iptables -t mangle -nvxL "$2")
  echo "$counters" | grep -E '^[[:space:]]*[1-9][0-9]*[[:space:]].*unreachable'
}
backup() {
  [ "$(probe 55)" = reserve ]
  denied 56 mwan3_policy_mango_main
  echo "Selected only on reserve, t=$(now)"
}
wait_score() {
  for n in $(seq 1 35); do
    if [ "$(cat "$status/$1/SCORE")" = "$2" ]; then return; fi
    sleep 5
  done
  head "$status/$1"/*
  exit 1
}
# Suppress health check replies in just one upstream. Both HTTP endpoints
# stay live to expose accidental fall-through to the default route.
signal() { ip netns exec "$1" sh -c "echo $2 >/proc/sys/net/ipv4/icmp_echo_ignore_all"; }
stable() {
  sleep 90
  backup
  wait_score wan 27
  delay=$(($(cat "$status/wan/ONLINE") - started))
  echo "Online after $delay seconds"
  [ "$delay" -ge 120 ]
  primary
}
backup
/usr/sbin/mwan3track wwan &
mobile=$!
started=$(now)
/usr/sbin/mwan3track wan &
tracker=$!
stable
for cycle in $(seq 1 "$(cat /wan-cycles)"); do
  failed_at=$(now)
  signal primary 1
  wait_score wan 0
  detected=$(($(now) - failed_at))
  backup
  if [ "$cycle" = 1 ]; then
    echo "PASS mobile only for selected"
    # Remove this client's effective runtime rule for one new connection.
    # Other clients and the main-only fallback remain unchanged.
    selected_rule() {
      iptables -t mangle "$1" mwan3_rules -s 192.168.1.55/32 -m mark --mark 0x0/0x3f00 -j mwan3_policy_mango_auto
    }
    selected_rule -D
    denied 55 mwan3_policy_mango_main
    selected_rule -I
    backup
    echo "PASS revoked client denied and restored"
    signal reserve 1
    wait_score wwan 0
    denied 55 mwan3_policy_mango_auto
    denied 56 mwan3_policy_mango_main
    signal reserve 0
    wait_score wwan 5
    backup
    echo "PASS both uplinks unavailable and mobile restored"
    signal primary 0
    sleep 16
    echo "Interrupted recovery SCORE=$(cat "$status/wan/SCORE")"
    [ "$(cat "$status/wan/SCORE")" -gt 0 ]
    signal primary 1
    wait_score wan 0
    backup
  fi
  started=$(now)
  signal primary 0
  stable
  echo "PASS transition $cycle detected_s=$detected recovery_s=$delay"
done
echo "PASS stable failback"
kill "$tracker" "$mobile"
echo EOT
