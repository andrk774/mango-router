"""Test AX3600 userspace with simulated 802.11 radios on an offline OpenWrt kernel."""

import argparse
import hashlib
import os
import shutil
import tempfile
import urllib.request
from functools import partial
from http.client import IncompleteRead
from pathlib import Path

import arm64_lab as base

WIFI = {
    "kmod-cfg80211-6.12.122.6.18.67-r1.apk": "9e57f8e9f4a4f707f57d20601adc205247c3f4ff870d3846a093b9f64377d2c4",
    "kmod-crypto-aead-6.12.122-r1.apk": "55ae93bff8a1d3b94c5326a6be32e94c7e62ab5f63dbd644dc52897379b4c6c5",
    "kmod-crypto-ccm-6.12.122-r1.apk": "4def17187f358f4f0c2daef2eabf83c5b0887d601e3f8a0e791a9065146af752",
    "kmod-crypto-cmac-6.12.122-r1.apk": "a8e15742d14c698cc6084351d88f84af336c6877b6b781b2258e23e3a629328f",
    "kmod-crypto-ctr-6.12.122-r1.apk": "347f1efc54df18bfdf819295b7df981b8f4f039ff145a909b57739c04330fb4e",
    "kmod-crypto-gcm-6.12.122-r1.apk": "cc2cb2a91a3a3181643cd9a7fb23d8f524ca3cbe7d6955256a76df956a749fd0",
    "kmod-crypto-ghash-6.12.122-r1.apk": "a88b5d7f38aeeb037364efaa4e12482d1bced920e6e3469cc06b78698236f2ea",
    "kmod-crypto-hmac-6.12.122-r1.apk": "351e4e6aec8ab99059c2fcef2563dc431364832e186b41cde9222711e4ec8a66",
    "kmod-crypto-sha1-6.12.122-r1.apk": "d68186372efaf9f60626908325704ecefaab93ffafefd34859c1aff6d520ded3",
    "kmod-crypto-sha256-6.12.122-r1.apk": "a2754e94c849366abf2d353299a671b694c086ea5b125ae2773c5dd83058d749",
    "kmod-mac80211-6.12.122.6.18.67-r1.apk": "1e4c19767b557234884bc8e744cd890183a63578cc62bd08ec67c72d2abc52cb",
    "kmod-mac80211-hwsim-6.12.122.6.18.67-r1.apk": "566edb2125055afa4f423cabd4cee3a43e4dbe16d775e481f90cf5ec7bf28ea4",
}


PACKAGES = "https://downloads.openwrt.org/releases/25.12.7/packages/aarch64_cortex-a53/"
MQTT = {
    "packages/cJSON-1.7.19-r1.apk": "edd58d914c70aa4dc3e3760dff3ab1414cda1123c00b5d24360269ebdf192774",
    "base/libcap-2.69-r1.apk": "73b997ced8352bc65466c3de1a106cba1cf97150b0c1dcd6c3df9b6c25393c1b",
    "packages/libcares-1.34.9-r1.apk": "ee9af9a63d7cce8318b96b51224816f3dcc499001f3a8f44b323069dd1abc16a",
    "packages/libmosquitto-ssl-2.0.23-r2.apk": "da3148e7c8a1f9ce369fd77e0faa3dda3b15be7ce8ca9457a23492c0a1e86749",
    "base/libopenssl3-3.5.10-r1.apk": "9abc902f75427933eca496fd400dad4b7f752fb60678eae8403b7169d728d4d3",
    "packages/libwebsockets-openssl-4.4.1-r1.apk": "a93c4aacc603af949313181c934d1014ea5c2a8eec80a6b5a403961677aec64a",
    "packages/mosquitto-client-ssl-2.0.23-r2.apk": "43e6380e8402d411979c6c27033f68a2e0d3e16c4f8e7d76a27f4b1a05649767",
    "packages/mosquitto-ssl-2.0.23-r2.apk": "b11db2f70727c347e3ad7aa02f397a1ba979265fb39f7d7815fa3c528b93d328",
}


def mqtt(fs, cache):
    cache.mkdir(exist_ok=True, mode=0o700)
    files = []
    for path, digest in MQTT.items():
        f = cache / Path(path).name
        if not f.is_file():
            for attempt in range(3):
                try:
                    with urllib.request.urlopen(PACKAGES + path, timeout=100) as stream:
                        raw = stream.read(8 << 20)
                    if hashlib.sha256(raw).hexdigest() != digest:
                        raise ValueError(path)
                    break
                except (OSError, IncompleteRead, ValueError):
                    if attempt == 2:
                        raise
            f.write_bytes(raw)
        if hashlib.sha256(f.read_bytes()).hexdigest() != digest:
            raise ValueError(path)
        files.append(f)
    target = fs.parent / "mqtt"
    target.mkdir()
    base.run(
        [
            Path(os.environ["IB_DIR"]) / "staging_dir/host/bin/apk",
            "extract",
            "--allow-untrusted",
            "--no-chown",
            "--destination",
            target,
            *files,
        ]
    )
    for name in ("usr/lib", "usr/sbin", "usr/bin"):
        shutil.copytree(target / name, fs / name, dirs_exist_ok=True, symlinks=True)
    # Self-signed test certificate for the isolated test controller only.
    base.run(
        [
            "openssl",
            "req",
            "-x509",
            "-newkey",
            "ec",
            "-pkeyopt",
            "ec_paramgen_curve:P-256",
            "-nodes",
            "-days",
            "2",
            "-subj",
            "/CN=controller",
            "-addext",
            "subjectAltName=IP:192.168.1.55",
            "-keyout",
            fs / "server.key",
            "-out",
            fs / "server.pem",
        ]
    )


def prepare(fs, env, *, cache):
    mqtt(fs, cache / "packages")

    for package, name in [("./tools/timetable", "schedule"), ("./guest", "booking")]:
        base.run(
            [
                "go",
                "test",
                "-c",
                "-tags",
                "mango_wifi",
                "-ldflags=-s -w",
                "-o",
                fs / name,
                package,
            ],
            cwd=base.ROOT,
            env=env,
        )

    shutil.copyfile(base.ROOT / "tests/arm64_wifi.sh", fs / "scenario")
    (fs / "scenario").chmod(0o755)


def verify(output):
    for marker in (
        "--- PASS: TestVirtualWorkshop",
        "PASS limit reached status_code=17",
        "PASS checkout A, B connected",
        "PASS MQTT TLS retained value 23, other station blocked",
        "PASS virtual wifi",
    ):
        if marker not in output:
            raise SystemExit(f"Missing wireless check: {marker}")
    if output.count("--- PASS: TestVirtualBookings") != 2:
        raise SystemExit("Missing booking or checkout")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("image", type=Path)
    parser.add_argument("--cache", default=base.ROOT / "out/virt", type=Path)
    parser.set_defaults(vpn=False, config=None, load=False, bursts=False)
    args = parser.parse_args()
    base.DIGESTS.update(WIFI)
    base.download(args.cache)
    with tempfile.TemporaryDirectory() as tmp:
        base.lab(
            args, Path(tmp), prepare=partial(prepare, cache=args.cache), verify=verify
        )
