"""Exercise mwan3 on an isolated virtual LAN with two independently observable upstreams."""

import argparse
import hashlib
import json
import re
import shutil
import tempfile
from functools import partial
from pathlib import Path

import arm64_lab as base

WAN = {
    "kmod-nf-ipt-6.12.122-r1.apk": "779b89c04faa9f7d1fa2743ac30cbe0e3d88b080010e670dbaa7d201f32a1b41",
    "kmod-ipt-conntrack-6.12.122-r1.apk": "abe89da6133b6bea0be8e2b43dae1766ccd47ae6b63869621c512c8150317aa6",
    "kmod-ipt-conntrack-extra-6.12.122-r1.apk": "76f29c2661b9bf79f426f796650c1a92499b60e5560841e185f37ee35bdf9647",
    "kmod-ipt-core-6.12.122-r1.apk": "21b7fec7523f9c9953522b259fc4f0752c06a14abbd428bae8ddd958ec6dcd3c",
    "kmod-ipt-ipopt-6.12.122-r1.apk": "939cdaa4a4485542ea7d50e50ff57d1aa51983015675702f6446e5a29fff823c",
    "kmod-ipt-ipset-6.12.122-r1.apk": "b99a0acd7210f49695bb940a24f9d5ed4be8b4311cfe832ac3244f6755b1c2f8",
    "kmod-nf-conntrack-netlink-6.12.122-r1.apk": "02f69f133216014ef0014ce65e844fbf5a143dce04f5f3ce07d76a4bb958e794",
    "kmod-nft-compat-6.12.122-r1.apk": "a9a783828ce6a3200b2c6b5253beea7bbfc1491726a0d08c389938ab97e0c01b",
}


def prepare(fs, env, *, cycles=1):
    (fs / "wan-cycles").write_text(str(cycles))
    script = fs / "scenario"
    shutil.copyfile(Path(__file__).with_suffix(".sh"), script)
    script.chmod(0o755)
    # No other service hooks or their boot prerequisites run in this initramfs.
    for hook in (fs / "etc/hotplug.d/iface").iterdir():
        if hook.name != "15-mwan3":
            hook.unlink()


def verify(output, *, cycles=1):
    lines = output.splitlines()
    events = [
        tuple(map(int, match.groups()))
        for line in lines
        if (
            match := re.fullmatch(
                r"PASS transition (\d+) detected_s=(\d+) recovery_s=(\d+)", line
            )
        )
    ]
    if [n for n, _, _ in events] != list(range(1, cycles + 1)):
        raise SystemExit("Missing, duplicate or unordered WAN transition")
    if any(recovery < 120 for _, _, recovery in events):
        raise SystemExit("Premature failback")
    for case in (
        "PASS mobile only for selected",
        "PASS revoked client denied and restored",
        "PASS both uplinks unavailable and mobile restored",
        "PASS stable failback",
        "EOT",
    ):
        if case not in lines:
            raise SystemExit("Missing check " + case)
    print(
        json.dumps(
            {
                "clock": "qemu",
                "returns": len(events),
                "worst_detection_s": max(row[1] for row in events),
                "worst_recovery_s": max(row[2] for row in events),
            }
        )
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("image", type=Path)
    parser.add_argument("--cache", default=base.ROOT / "out/virt", type=Path)
    parser.add_argument(
        "--cycles",
        default=1,
        type=int,
        choices=range(1, 11),
        help="Number of WAN outages and recoveries, excluding cold boot (default 1)",
    )
    args = parser.parse_args()
    print("Image", hashlib.sha256(args.image.read_bytes()).hexdigest())
    args.config = None
    args.load = args.vpn = False
    base.DIGESTS.update(WAN)
    base.download(args.cache)
    with tempfile.TemporaryDirectory() as tmp:
        base.lab(
            args,
            Path(tmp),
            prepare=partial(prepare, cycles=args.cycles),
            verify=partial(verify, cycles=args.cycles),
            virtual_clock=True,
        )
