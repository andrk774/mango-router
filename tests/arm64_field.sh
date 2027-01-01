# Runs after the topology in arm64_load.sh, exclusively in a NIC-less guest.
[ "$$" = 1 ] && [ "$(cat /proc/device-tree/model)" = linux,dummy-virt ] || exit 77
export MANGO_GUEST=disposable
nft add table inet lesson
nft 'add chain inet lesson policies { type filter hook forward priority 0; policy accept; }'
nft add rule inet lesson policies iifname br-mguest tcp dport 631 counter drop
ip route add 239.12.12.12 dev br-lan
ip netns exec uplink /probe -test.run '^TestFieldService$' &
service=$!
sleep 2
FIELD=owner ip netns exec owner /probe -test.run '^TestFieldPrint$'
FIELD=guest ip netns exec visitors /probe -test.run '^TestFieldPrint$'
test "$(cat /tmp/accepted)" = 1
FIELD=owner ip netns exec owner /probe -test.run '^TestFieldReceive$' &
ok=$!
FIELD=visitors ip netns exec visitors /probe -test.run '^TestFieldReceive$' &
isolated=$!
sleep 1
/probe -test.run '^TestFieldTV$'
wait "$ok"
wait "$isolated"
for mode in quiet busy; do
  nft add rule inet lesson policies tcp dport 9918 tcp flags ack counter
  ip netns exec uplink nft add table inet lesson
  ip netns exec uplink nft 'add chain inet lesson input { type filter hook input priority 0; policy accept; }'
  ip netns exec uplink nft add rule inet lesson input tcp dport 9918 tcp flags ack counter
  FIELD=$mode ip netns exec owner /probe -test.run '^TestFieldTransfer$'
  sleep 2
  sent=$(nft list chain inet lesson policies | awk '/9918/{for(i=1;i<=NF;i++)if($i=="packets")print $(i+1)}')
  seen=$(ip netns exec uplink nft list chain inet lesson input | awk '/9918/{for(i=1;i<=NF;i++)if($i=="packets")print $(i+1)}')
  test "$sent" -gt 0 && test "$seen" -le "$sent" || exit 1
  echo "ACK $mode sent=$sent seen=$seen lost=$((sent-seen))"
  ip netns exec uplink nft delete table inet lesson
  nft flush chain inet lesson policies
done
# Delay larger IPv4 segments in a slower HTB class on the virtual sender.
traffic() { ip netns exec uplink tc "$@"; }
traffic qdisc add dev peer root handle 1: htb default 20
traffic class add dev peer parent 1: classid 1:10 htb rate 192kbit burst 1600
traffic class add dev peer parent 1: classid 1:20 htb rate 5mbit burst 8000
traffic filter add dev peer parent 1: protocol ip prio 1 u32 match u16 0x0400 0xfc00 at 2 flowid 1:10
out_of_order() {
 ip netns exec owner awk '/^TcpExt:/{if(!n){for(i=1;i<=NF;i++)if($i=="TCPOFOQueue")n=i} else if(n){print $n;exit}}' /proc/net/netstat
}
before=$(out_of_order)
touch /tmp/interleave
FIELD=reordered ip netns exec owner /probe -test.run '^TestFieldTransfer$'
after=$(out_of_order)
traffic -s class show dev peer
echo "TCP out-of-order count before=$before after=$after"
test "$after" -gt "$before"
kill "$service"
ip netns add classroom
ip -n classroom link set lo up
ip netns exec classroom nft add table inet seats
ip netns exec classroom nft 'add chain inet seats input { type filter hook input priority 0; policy accept; }'
ip netns exec classroom nft add rule inet seats input ct state invalid drop
echo 1 >/proc/sys/net/netfilter/nf_conntrack_max
ip netns exec classroom /probe -test.run '^TestFieldConnections$'
echo EOT
poweroff -f
