"""Isolated WPA3/PMF integration using only mac80211_hwsim radios, no NIC."""
import argparse
import json
import subprocess
from pathlib import Path
import tempfile

import arm64_lab as base
from arm64_wifi import WIFI

SCENARIO = r'''#!/bin/sh
[ "$$" = 1 ] && [ "$(cat /proc/device-tree/model)" = linux,dummy-virt ] || exit 77
set -eu
trap 'poweroff -f' EXIT
printf '%s\n' cmac hmac 'mac80211_hwsim radios=3' >/tmp/kmods/02
kmodloader /tmp/kmods/
mkdir -p /var/run/hostapd /tmp/sysinfo
echo xiaomi,ax3600 >/tmp/sysinfo/board_name
ip link add br-lan type bridge
ip link set br-lan up
iw phy phy0 interface add wlan0 type managed
cat >/tmp/ap <<'EOF'
interface=wlan0
ctrl_interface=/var/run/hostapd
bridge=br-lan
driver=nl80211
ssid=IsolatedLab
hw_mode=g
channel=1
wpa=2
wpa_passphrase=offline-test-only
wpa_key_mgmt=WPA-PSK SAE
rsn_pairwise=CCMP
ieee80211w=1
sae_require_mfp=1
EOF
hostapd -B /tmp/ap
station(){
  iw phy "phy$1" interface add "sta$1" type managed
  ip link set "sta$1" address "02:00:00:00:00:0$1"
  cat >"/tmp/net$1" <<EOF
network={
    ssid="IsolatedLab"
    key_mgmt=$2
    ieee80211w=$3
    scan_freq=2412
    psk="offline-test-only"
}
EOF
  wpa_supplicant -B -i "sta$1" -c "/tmp/net$1"
  for n in $(seq 1 20); do
    if iw dev "sta$1" link | grep -q "Connected to"; then return; fi
    sleep 1
  done
  exit 1
}
station 1 SAE 2
station 2 WPA-PSK 0
sleep 2
echo HOSTAPD
ubus call hostapd.wlan0 get_clients
for sample in 1 2 3 4 5 6; do
echo TELEMETRY
echo '{}' | /usr/libexec/rpcd/mango call telemetry
done
# The second simulated device goes offline voluntarily. Observe the AP again.
ip link set sta2 down
sleep 2
echo ONECLIENT
ubus call hostapd.wlan0 get_clients
echo FINISHED
'''

# Data here come from the real hostapd and the Mango program inside the image.
CHECK_PANEL = r"""
const fs = require("node:fs"), vm = require("node:vm"), assert = require("node:assert/strict");
const [all,extra,one] = JSON.parse(fs.readFileSync(0,"utf8"));
const src = ["api","wifi-guard"].map(n=>fs.readFileSync("web/"+n+".js","utf8")).join("\n");
const panel = vm.runInNewContext(src+"\nWifiGuard");
const clients = panel.clients(all,extra.stations,"wlan0").sort((a,b)=>a.mac.localeCompare(b.mac));
assert.equal(clients.length,2);
assert.equal(clients[0].wpa3,true);
assert.equal(clients[0].pmf,true);
assert.equal(clients[1].wpa3,false);
assert.equal(clients[1].pmf,false);
const journal = panel.createJournal();
const sample = (t,rows)=>journal.observe({at:t*1000,uptime:t,aps:[{id:"radio",clients:rows}]});
sample(30,clients);
sample(60,panel.clients(one,[],"wlan0"));
assert.equal(journal.events().length,1);
assert.equal(journal.events()[0].kind,"lost");
assert.equal(journal.events()[0].count,1);
console.log("PASS hostapd + telemetry to UI, voluntary departure recorded once");
"""

def prepare(fs, env):
    path = fs / "scenario"
    path.write_text(SCENARIO)
    path.chmod(0o755)


def verify(output):
    if "FINISHED" not in output:
        raise SystemExit("No sample from virtual AP")
    radio = json.JSONDecoder().raw_decode(output.split("HOSTAPD\n")[-1].lstrip())[0]
    samples = output.split("TELEMETRY\n")[1:]
    assert len(samples) == 6
    for sample in samples:
        raw = json.JSONDecoder().raw_decode(sample.lstrip())[0]
        assert len(raw["stations"]) == 2
        for item in raw["stations"]:
            assert item.get("sae") is item["mac"].endswith(":01")
    print("PASS all 12 readings")
    clients = radio["clients"]
    stations = {s["mac"]: s for s in raw["stations"]}
    assert len(clients) == len(stations) == 2
    for i in (1, 2):
        ident = "02:00:00:00:00:0" + str(i)
        sta = clients[ident]
        assert sta["assoc"] and sta["authorized"]
        assert bool(sta["mfp"]) == (i == 1)
        assert stations[ident]["signal"] < 0
        assert stations[ident].get("sae") is (i == 1)
    remaining = json.JSONDecoder().raw_decode(output.split("ONECLIENT\n")[-1].lstrip())[0]
    subprocess.run(
        ["node", "-e", CHECK_PANEL],
        cwd=base.ROOT,
        input=json.dumps([radio, raw, remaining]),
        text=True,
        check=True,
    )
    print("PASS isolated virtual AP, mixed WPA3 with PMF and WPA2 without PMF")

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("image", type=Path)
    parser.add_argument("--cache", default=base.ROOT / "out/virt", type=Path)
    parser.set_defaults(vpn=False, config=None, load=False, bursts=False)
    args = parser.parse_args()
    base.DIGESTS.update(WIFI)
    base.download(args.cache)
    with tempfile.TemporaryDirectory() as tmp:
        base.lab(args, Path(tmp), prepare=prepare, verify=verify)
