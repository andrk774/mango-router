"""Check the guest set in a disposable Linux network namespace only."""

from pathlib import Path
import os
import subprocess
import sys
import socket
import time

root = Path(__file__).resolve().parents[1]
if len(sys.argv) == 1:
    # If unshare fails we stop. Never fall back to the host's namespace.
    subprocess.run(
        [
            "unshare", "--user", "--map-root-user", "--net", "--",
            sys.executable, __file__, str(os.stat("/proc/self/ns/net").st_ino),
        ],
        check=True,
    )
    sys.exit(0)

if os.stat("/proc/self/ns/net").st_ino == int(sys.argv[1]):
    sys.exit("Network namespace isolation failed")
mapping = Path("/proc/self/uid_map").read_text().split()
if (len(mapping) != 3 or mapping[0] != "0" or mapping[1] == "0" or
        mapping[2] != "1" or socket.if_nameindex() != [(1, "lo")]):
    sys.exit("A private network namespace is required")
nft = os.environ.get("NFT", "nft")


def submit(text):
    subprocess.run([nft, "--check", "-f", "-"], input=text, text=True, check=True)
    subprocess.run([nft, "-f", "-"], input=text, text=True, check=True)


def enabled(name='mango_wan'):
    return '"eth1"' in subprocess.check_output(
        [nft, "list", "set", "inet", "fw4", name], text=True
    )


rules = (root / "overlay/etc/nftables.d/92-mango-stay.nft").read_text()
submit("table inet fw4 {\n" + rules + "}\n")
assert not enabled()
flush = "flush set inet fw4 mango_wan\n"
permit = 'add element inet fw4 mango_wan { "eth1" timeout %ds }\n'
submit(flush + permit % 1)
assert enabled()
submit((permit % 20).replace("mango_wan","mango_wan2"))
assert enabled("mango_wan2")
submit(flush)
assert enabled("mango_wan2") and not enabled()
submit(flush.replace("mango_wan","mango_wan2"))
assert not enabled("mango_wan2")
submit(flush + permit % 20)
time.sleep(1.25)
assert enabled()
submit(flush)
assert not enabled()
submit(flush + permit % 1)
time.sleep(1.25)
assert not enabled()
print("PASS isolated nftables table, initial deny, renewal, checkout and kernel expiry")
