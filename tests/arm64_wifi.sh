#!/bin/sh
[ "$$" = 1 ] && [ "$(cat /proc/device-tree/model)" = linux,dummy-virt ] || exit 77
set -eu
trap 'if [ "$?" != 0 ]; then grep -E "CTRL-EVENT-" /tmp/sta4.log | tail -10; fi; poweroff -f' EXIT
printf '%s\n' "cmac" "hmac" "mac80211_hwsim radios=10" >/tmp/kmods/02
kmodloader /tmp/kmods/
mkdir -p /var/run/hostapd /var/run/mango-stay /var/run/mango-stay2
ap() {
    local id=$1 ap=$2 n=$3
    iw phy "phy$id" interface add "$ap" type managed
    cat >"/var/run/hostapd-phy$id.conf" <<EOF
interface=$ap
ctrl_interface=/var/run/hostapd
driver=nl80211
ssid=$ap
hw_mode=g
channel=$n
EOF
    if [ "$#" -gt 3 ]; then
        local bridge=$4 psk=$5
        ip link add "$bridge" type bridge
        ip link set "$bridge" up
        echo "00:00:00:00:00:00 test-key-$ap" >"$psk"
        cat >>"/var/run/hostapd-phy$id.conf" <<EOF
bridge=$bridge
max_num_sta=9
max_num_sta=$6
wpa=2
wpa_pairwise=CCMP
wpa_key_mgmt=WPA-PSK
wpa_psk_file=$psk
ap_isolate=1
EOF
    fi
    hostapd -B "/var/run/hostapd-phy$id.conf"
}
client() {
    local id=$1 ap=$2
    local key
    key=$(cut -d " " -f2 "$3")
    iw phy "phy$id" interface add "client$id" type managed
    cat >"/tmp/sta$id.conf" <<EOF
network={
    ssid="$ap"
    key_mgmt=WPA-PSK
    scan_freq=2412
    psk="$key"
}
EOF
    wpa_supplicant -i "client$id" -c "/tmp/sta$id.conf" >"/tmp/sta$id.log" 2>&1 &
}
ap 0 mgshop 1
ap 1 primary 11
ap 2 mgstay 1 br-mguest /var/run/mango-stay.psk 1
ap 3 mgstay2 1 br-mguest2 /var/run/mango-stay2.psk 2
sleep 1
export MANGO_GUEST=wifi
/schedule -test.v -test.run '^TestVirtualWorkshop$'
{ echo 'table inet fw4 {'; cat /etc/nftables.d/92-mango-stay.nft; echo '}'; } | nft -f -
PHASE=issue /booking -test.v -test.run '^TestVirtualBookings$'
client 4 mgstay /var/run/mango-stay.psk
client 5 mgstay2 /var/run/mango-stay2.psk
wait_for() {
    local attempts=0
    until "$@"; do
        attempts=$((attempts + 1))
        [ "$attempts" -le 10 ] || { echo "Timeout: $*"; exit 1; }
        sleep 1
    done
}
connected() { iw dev "$1" link | grep -q 'Connected to'; }
wait_for connected client4
wait_for connected client5
client 6 mgstay /var/run/mango-stay.psk
wait_for grep -q 'CTRL-EVENT-.*-REJECT .*status_code=17' /tmp/sta6.log
iw dev client6 link | grep -q 'Not connected'
echo 'PASS limit reached status_code=17'
PHASE=checkout /booking -test.v -test.run '^TestVirtualBookings$'
wait_for grep -q 'CTRL-EVENT-DISCONNECTED' /tmp/sta4.log
wait_for grep -q 'reason=WRONG_KEY' /tmp/sta4.log || exit 1
grep -E 'CTRL-EVENT-' /tmp/sta4.log | tail -9
iw dev client4 link | grep -q 'Not connected'
connected client5
if grep -q 'CTRL-EVENT-DISCONNECTED' /tmp/sta5.log; then echo "B lost association"; exit 1; fi
echo 'PASS checkout A, B connected'
# Real TLS-protected MQTT between a simulated sensor and a controller on LAN.
ip netns add controller
ip link add ctrl type veth peer name peer netns controller
ip link set ctrl up
ip addr add 192.168.1.1/24 dev ctrl
ip -n controller link set peer up
ip -n controller link set lo up
ip -n controller addr add 192.168.1.55/24 dev peer
ip -n controller route add default via 192.168.1.1
echo 1 >/proc/sys/net/ipv4/ip_forward
ap 7 sensorAP 1 iot0 /tmp/iot.psk 4
ip addr add 192.168.3.1/24 dev iot0
sensor() {
    local ns=$1 id=$2 end=$3
    ip netns add "$ns"
    iw phy "phy$id" set netns name "$ns"
    ip netns exec "$ns" iw phy "phy$id" interface add sta type managed
    ip -n "$ns" link set sta address "02:00:00:00:00:$end"
    ip -n "$ns" link set lo up
    ip -n "$ns" link set sta up
    ip -n "$ns" addr add "192.168.3.$end/24" dev sta
    ip -n "$ns" route add default via 192.168.3.1
    ip netns exec "$ns" wpa_supplicant -B -i sta -c /tmp/sensor.conf
}
cat >/tmp/sensor.conf <<'EOF'
network={
    ssid="sensorAP"
    key_mgmt=WPA-PSK
    scan_freq=2412
    psk="test-key-sensorAP"
}
EOF
sensor sensor 8 32
sensor additional 9 33
cat >/etc/config/firewall <<'EOF'
config defaults
 option input 'REJECT'
 option output 'ACCEPT'
 option forward 'DROP'
config zone 'lan'
 option name 'lan'
 list device 'ctrl'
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
uci batch </fixtures
uci commit
fw4 print >/tmp/fw
nft -f /tmp/fw
# Observe SYNs before the generated forward rules, never bypass them.
nft add chain inet fw4 observe '{ type filter hook forward priority -20; policy accept; }'
nft add rule inet fw4 observe ether saddr 02:00:00:00:00:33 ip daddr 192.168.1.55 tcp dport 8883 counter
cat >/tmp/mqtt.conf <<'EOF'
user nobody
listener 8883 192.168.1.55
allow_anonymous true
certfile /server.pem
keyfile /server.key
EOF
chmod 644 /server.pem
chown nobody /server.key
chmod 600 /server.key
ip netns exec controller mosquitto -c /tmp/mqtt.conf &
sleep 3
sensor_up() { ip netns exec "$1" iw dev sta link | grep -q 'Connected to'; }
wait_for sensor_up sensor
wait_for sensor_up additional
ip netns exec sensor mosquitto_pub -h 192.168.1.55 -p 8883 --cafile /server.pem -q 1 -t device/temp -m 23 -r
# The second client is on the same SSID, but must not be able to overwrite the retained value.
ip netns exec additional mosquitto_pub -h 192.168.1.55 -p 8883 --cafile /server.pem -q 1 -t device/temp -m 99 -r &
pid=$!
sleep 3
if kill -0 "$pid" 2>/dev/null; then kill "$pid"; fi
if wait "$pid"; then echo "Unexpected MQTT write"; exit 1; fi
nft list chain inet fw4 observe | grep -Eq 'counter packets [1-9]'
value=$(ip netns exec controller mosquitto_sub -h 192.168.1.55 -p 8883 --cafile /server.pem -t device/temp -C 1 -W 10)
[ "$value" = 23 ]
echo 'PASS MQTT TLS retained value 23, other station blocked'
echo 'PASS virtual wifi'
