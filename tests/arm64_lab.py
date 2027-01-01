"""Exercise AX3600 userspace in an offline ARM64 guest with OpenWrt's virtual kernel."""

import argparse
import sys
import hashlib
import os
import re
import shutil
import subprocess as sp
import tarfile
import tempfile
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/"tools"))
from panel_pack import packed
BASE = "https://downloads.openwrt.org/releases/25.12.7/targets/armsr/armv8/"
KMOD = "kmods/6.12.122-1-a239bdf48854e0057928df5473b82f3c/"
KERNEL = "openwrt-25.12.7-armsr-armv8-generic-kernel.bin"
ROOTFS = "openwrt-25.12.7-armsr-armv8-rootfs.tar.gz"
DIGESTS = {
    KERNEL: "10380bc7e628ab16c5a946894b42739d8ed00eebdb41b963776e14e689ece711",
    ROOTFS: "ed4cf6fe00c0984c58f589e7f9588fcd91deff4dd354fb91610c19e962755472",
    "kmod-dummy-6.12.122-r1.apk": "5f5b5d8d2dfa5453324266dbcea57d78449a8ccb75606c47bcf2be62cebd59d7",
    "kmod-ifb-6.12.122-r1.apk": "ee50325c3f0197297801deef4393c0e6cd4bb0cd51fab07a6dc7cf2178f850f0",
    "kmod-sched-cake-6.12.122-r1.apk": "6260a695547067c81dc6b9414bee924ff551b3b02639902b2ad353e63e25879f",
    "kmod-sched-core-6.12.122-r1.apk": "b6a630dad69290d43b9ca58445ef27335244065e926bffeaaf157acb98824f6a",
    "kmod-veth-6.12.122-r1.apk": "6a8166d70b3d9593df42feab48850de2336ed649d2201b3d531b6ae732af5ce8",
}
VPN = {
    "kmod-crypto-lib-chacha20-6.12.122-r1.apk": "f297cf195bcc30a6265c910ae4394c6b6082dca07f098e70fb982495b2fdced3",
    "kmod-crypto-lib-chacha20poly1305-6.12.122-r1.apk": "f04fab628088c12918e7e18ff8f254ee2d323423a21b77efc5b9c25ea720c3c2",
    "kmod-crypto-lib-curve25519-6.12.122-r1.apk": "3a9369e6ac7dfeb91d2afa68acd4e038604ea250b160ebfeb35d0f6aa85ea581",
    "kmod-crypto-lib-poly1305-6.12.122-r1.apk": "ff6f53108d32a480c852452a41d059be5b60ab70bd84dd7e8851d00daab3cb54",
    "kmod-udptunnel4-6.12.122-r1.apk": "0f42700ddb53fa5c356be22aeca6caf42e4adddd4369a8675131142e28aa4e8e",
    "kmod-udptunnel6-6.12.122-r1.apk": "e0264b92552b29b21ec05a55b67269c5ec0fd5026d4084018ad1bebdd30b9a02",
    "kmod-wireguard-6.12.122-r1.apk": "80af3de79bfbb37cc750dea6ba49ec0075eede13051103c9f12de7d2a90ce1ef",
}
CONFIGS = {"network", "dhcp", "wireless", "firewall", "pbr", "mwan3", "sqm"}


def download(cache):
    cache.mkdir(mode=0o700, parents=True, exist_ok=True)
    for name, digest in DIGESTS.items():
        file = cache / name
        if not file.exists():
            url = BASE + (KMOD if name.endswith(".apk") else "") + name
            with urllib.request.urlopen(url, timeout=120) as reply:
                data = reply.read(32 << 20)
            if hashlib.sha256(data).hexdigest() != digest:
                raise ValueError(name)
            file.write_bytes(data)
        if hashlib.sha256(file.read_bytes()).hexdigest() != digest:
            raise ValueError(name)


def imported(fs, folder):
    # Load only regular, bounded UCI text files into an inactive directory.
    # No archive paths, scripts, services or symlinks are executed.
    dest = fs / "imports"
    dest.mkdir()
    if folder is None:
        shutil.copyfile(fs / "etc/config/firewall", dest / "firewall")
        return
    for name in sorted(CONFIGS):
        source = folder / name
        if source.is_symlink():
            raise ValueError(name)
        if not source.exists():
            continue
        if not source.is_file() or not 0 < source.stat().st_size <= 262144:
            raise ValueError(name)
        (dest / name).write_text(source.read_text(encoding="utf-8"), encoding="utf-8")
    if not any(dest.iterdir()):
        raise ValueError("No supported UCI files")


def run(cmd, **kwargs):
    sp.run(cmd, check=True, **kwargs)


def lab(args, tmp, *, prepare=None, verify=None, virtual_clock=False):
    host = Path(os.environ["IB_DIR"]).resolve() / "staging_dir/host/bin"
    fs, sq = tmp / "guest", tmp / "squash"
    with tarfile.open(args.image) as archive:
        sq.write_bytes(archive.extractfile("sysupgrade-xiaomi_ax3600/root").read())
    run(
        [
            host / "unsquashfs4",
            "-no-progress",
            "-d",
            fs,
            sq,
            "bin",
            "etc",
            "lib",
            "sbin",
            "usr",
            "www",
        ],
        umask=0o022,
    )
    if (fs / "www/mango/policies.js").read_bytes() != packed(ROOT / "web/policies.js"):
        raise ValueError("Rebuild the image with the current policy builder")
    for path in ("sys", "proc", "dev", "run", "tmp", "root", "mnt"):
        (fs / path).mkdir(exist_ok=True)
    (fs / "var").symlink_to("tmp")
    shutil.rmtree(fs / "lib/modules")
    with tarfile.open(args.cache / ROOTFS) as archive:
        for file in archive:
            if file.isfile() and file.name.startswith("./lib/modules/"):
                archive.extract(file, fs, filter="data")
    # Standalone OpenWrt APKs are authenticated here by pinned SHA256 above.
    mods = tmp / "modules"
    mods.mkdir()
    run(
        [
            host / "apk",
            "extract",
            "--allow-untrusted",
            "--no-chown",
            "--destination",
            mods,
            *(args.cache / n for n in DIGESTS if n.endswith(".apk")),
        ]
    )
    shutil.copytree(mods / "lib/modules", fs / "lib/modules", dirs_exist_ok=True)
    imported(fs, args.config)
    shutil.copyfile(ROOT / "tests/arm64_init.sh", fs / "init")
    (fs / "init").chmod(0o755)
    if args.vpn:
        shutil.copyfile(ROOT / "tests/arm64_vpn.sh", fs / "vpn")
        (fs / "vpn").chmod(0o755)
    if args.load:
        shutil.copyfile(ROOT / "tests/arm64_load.sh", fs / "load")
        (fs / "load").chmod(0o755)
        if args.bursts:
            (fs / "bursts").touch()
    with (fs / "fixtures").open("wb") as out:
        run(
            ["node", "tests/arm64_profiles.cjs"]
            + (["--load"] if args.load else ["--vpn"] if args.vpn else []),
            cwd=ROOT,
            stdout=out,
        )
    env = dict(os.environ, CGO_ENABLED="0", GOOS="linux", GOARCH="arm64")
    run(
        [
            "go",
            "test",
            "-c",
            "-tags",
            "mango_qemu",
            "-ldflags=-s -w",
            "-o",
            fs / "probe",
            "./tools/timetable",
        ],
        cwd=ROOT,
        env=env,
    )
    run(
        [
            "go",
            "test",
            "-c",
            "-tags",
            "mango_qemu",
            "-ldflags=-s -w",
            "-o",
            fs / "watch",
            "./tools",
        ],
        cwd=ROOT,
        env=env,
    )
    if prepare is not None:
        prepare(fs, env)
    names = sp.check_output(["find", ".", "-print0"], cwd=fs)
    with (tmp / "initrd").open("wb") as out:
        run(
            ["cpio", "-o", "-0", "-H", "newc", "-R", "0:0"],
            input=names,
            cwd=fs,
            stdout=out,
        )
    result = sp.check_output(
        [
            "qemu-system-aarch64",
            "-M",
            "virt",
            "-cpu",
            "cortex-a53",
            "-m",
            "256",
            # A fixed TCG instruction clock removes host scheduling pauses from
            # the guest's queue timers. Rates below are in guest time.
            *(["-icount", "shift=3,sleep=off"] if args.load or virtual_clock else []),
            "-nic",
            "none",
            "-nographic",
            "-nodefaults",
            "-serial",
            "stdio",
            "-no-reboot",
            "-kernel",
            args.cache / KERNEL,
            "-initrd",
            tmp / "initrd",
            "-append",
            "console=ttyAMA0 panic=1 quiet",
        ],
        timeout=480,
        stdin=sp.DEVNULL,
    )
    output = re.sub(r"\x1b\[[0-9;]*m", "", result.decode(errors="replace")).replace(
        "\r", ""
    )
    print(output)
    if "FAIL imported syntax" in output:
        raise SystemExit("Ошибка чтения конфигурации UCI")
    if verify is not None:
        return verify(output)
    if args.vpn:
        for key in (
            "PASS connected VPN",
            "PASS strict VPN",
            "PASS direct fallback",
            "EOT",
        ):
            if key not in output:
                raise SystemExit("Missing check " + key)
        return
    for queue in output.splitlines():
        if queue.startswith("qdisc cake ") and " ingress " in queue:
            raise SystemExit("CAKE charged dropped packets to the cap")
    if args.load:
        if "--- PASS: TestVirtualLoad (" not in output or "EOT" not in output:
            raise SystemExit("Failed virtual traffic tests")
        return
    for key in (
        "PASS UCI import and revert",
        "PASS imported syntax",
        "PASS local DNS",
        "PASS DHCP DNS",
        "PASS unrelated client",
        "PASS IPP permitted",
        "PASS MQTT permitted",
        "PASS other sensor",
        "PASS isolation survives policy reload",
        "PASS independent checkout",
        "PASS kernel expiry",
        "--- PASS: TestVirtual (",
        "--- PASS: TestVirtualRoutes (",
        "EOT",
    ):
        if key not in output:
            raise SystemExit("Missing check " + key)
    for iface, rate, mode in (
        ("eth1", 22, "src"),
        ("wwan0", 7, "src"),
        ("br-mguest", 85, "dst"),
        ("ifb4eth1", 90, "dst"),
        ("ifb4wwan0", 20, "dst"),
        ("ifb4br-mguest", 42, "src"),
    ):
        if not re.search(
            f"qdisc cake .* dev {iface} .*bandwidth {rate}Mbit .*dual-{mode}host",
            output,
        ):
            raise SystemExit("Missing CAKE queue " + iface)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("image", type=Path)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument(
        "--vpn", action="store_true", help="Run an offline WireGuard and PBR test"
    )
    modes.add_argument(
        "--load", action="store_true", help="Run isolated SQM and HTB traffic tests"
    )
    parser.add_argument("--config", type=Path, help="Local OpenWrt etc/config folder")
    parser.add_argument("--cache", default=ROOT / "out/virt", type=Path)
    parser.add_argument(
        "--bursts", action="store_true", help="Synchronize UDP sends to stress queues"
    )
    args = parser.parse_args()
    if args.bursts and not args.load:
        parser.error("--bursts requires --load")
    if args.vpn:
        DIGESTS.update(VPN)
    download(args.cache)
    with tempfile.TemporaryDirectory() as temp:
        lab(args, Path(temp))
