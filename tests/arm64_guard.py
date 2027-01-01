"""Validate the standalone fw4 include in an ARM64 guest without an external NIC."""
import argparse
import json
import subprocess
import tempfile
from pathlib import Path

import arm64_lab as base


def prepare(fs, env):
    data = {"device":"wwan0", "clients":[{"ipv4":"172.30.247.2","ipv6":"2001:db8:1::2"}]}
    (fs/"input.json").write_text(json.dumps(data))
    guard = subprocess.check_output(["python3", "-B", base.ROOT/"tools/backup_guard.py",fs/"input.json"])
    (fs/"guard").write_bytes(b"table inet fw4 {\n" + guard + b"}\n")
    # Reuse the isolated dual-stack fixture up to its positive controls.
    script = (base.ROOT/"tests/arm64_bench.sh").read_text()
    before, sep, _ = script.partition("  nft add table inet fw4")
    if not sep or "PASS IPv4 and IPv6 controls" not in before:
        raise ValueError("Проверьте состав сценария dual")
    scenario = fs/"scenario"
    scenario.write_text(before.replace("eth1", "wwan0") + """
  ip -n client addr add 172.30.247.3/24 dev peer
  ip -n client -6 addr add 2001:db8:1::3/64 dev peer nodad
  probe() {
    ip netns exec client curl -sf --interface "$1" --max-time 2 "http://$2:8080/check" | grep -q reachable
  }
  probe 172.30.247.3 "$addr4"
  probe 2001:db8:1::3 "$addr6"
  nft -f /guard
  probe 172.30.247.2 "$addr4"
  probe 2001:db8:1::2 "$addr6"
  if probe 172.30.247.3 "$addr4" || probe 2001:db8:1::3 "$addr6"; then exit 1; fi
  nft list chain inet fw4 mango_backup_guard | grep -E 'packets [1-9][0-9]* bytes [0-9]+ drop'
  nft delete table inet fw4
  probe 172.30.247.3 "$addr4"
  probe 2001:db8:1::3 "$addr6"
  echo 'PASS spare allowed and excluded clients on IPv4 and IPv6'
  echo EOT
  ;;
esac
""")
    scenario.chmod(0o755)
    (fs/"bench-mode").write_text("dual")


def verify(output):
    if not all(s in output for s in ("PASS IPv4 and IPv6 controls","PASS spare allowed and excluded clients on IPv4 and IPv6","EOT")):
        raise SystemExit("Не пройдены контроли доступа на резерве")


if __name__ == "__main__":
    cli=argparse.ArgumentParser(description=__doc__)
    cli.add_argument("image",type=Path)
    cli.add_argument("--cache",type=Path,default=base.ROOT/"out/virt")
    cli.set_defaults(load=False,vpn=False,config=None,bursts=False)
    args=cli.parse_args()
    base.download(args.cache)
    with tempfile.TemporaryDirectory() as tmp:
        base.lab(args,Path(tmp),prepare=prepare,verify=verify)
