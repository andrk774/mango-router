"""Validate the actual sysupgrade archive, its fwtool trailer and SquashFS."""

import hashlib
from panel_pack import packed
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
from tempfile import TemporaryDirectory

root = Path(__file__).resolve().parents[1]
out = root / "out"
ib = Path(sys.argv[1]).resolve()
variant = sys.argv[2] if len(sys.argv)>2 else "ax3600"
if variant not in {"ax3600","ax3600-lite"}:
    raise SystemExit("Invalid profile")
lite = variant=="ax3600-lite"
host = ib / "staging_dir/host/bin"
folder = ib / "bin/targets/qualcommax/ipq807x"
profile = json.loads((folder / "profiles.json").read_text())["profiles"][
    "xiaomi_ax3600"
]
(description,) = [
    i
    for i in profile["images"]
    if i["type"] == "sysupgrade" and "-mango-router-0.1.0-" in i["name"]
]
image = folder / description["name"]
name = f"mango-router-0.1.0-{variant}-sysupgrade.bin"


def check(condition, message):
    if not condition:
        raise SystemExit(f"FAILED: {message}")
    print("OK", message)


def run(*args):
    return subprocess.check_output(args)


with TemporaryDirectory() as d:
    tmp = Path(d)
    meta = tmp / "meta.json"
    digest = hashlib.sha256(image.read_bytes()).hexdigest()
    check(
        digest == description["sha256"] and description["size"] == image.stat().st_size,
        f"ImageBuilder checksum {digest}",
    )
    run(host / "fwtool", "-i", meta, image)
    data = json.loads(meta.read_text())
    v = data["version"]
    check(
        data["supported_devices"] == ["xiaomi,ax3600"]
        and v["board"] == "xiaomi_ax3600"
        and v["target"] == "qualcommax/ipq807x"
        and v["version"] == "25.12.7",
        "fwtool target and version",
    )
    squash = tmp / "squashfs"
    prefix = "sysupgrade-xiaomi_ax3600/"
    with tarfile.open(image) as tf:
        kernel = tf.extractfile(prefix + "kernel").read()
        check(
            kernel[:4] == bytes.fromhex("d00dfeed")
            and 0 < len(kernel) <= profile["file_size_limits"]["kernel"],
            "FIT header and kernel size",
        )
        squash.write_bytes(tf.extractfile(prefix + "root").read())
    from release_audit import check_xz
    with squash.open("rb") as stream:
        check_xz(stream.read(32))
    print("OK AX3600 SquashFS v4 XZ")
    unsquash = host / "unsquashfs4"
    listing = run(unsquash, "-lln", squash).decode().splitlines()
    paths = {
        line.split()[5].removeprefix("squashfs-root/"): line.split()[:2]
        for line in listing
        if len(line.split()) >= 6
    }
    defaults = "etc/uci-defaults/99-mango-router"
    for path in [
        "etc/init.d/uhttpd",
        "etc/init.d/rpcd",
        "www/cgi-bin/luci",
        defaults,
        "usr/lib/uhttpd_ubus.so",
    ]:
        check(paths.get(path, ["", ""])[1] == "0/0", path)
    check(
        "x" in paths[defaults][0]
        and not any(p.startswith("etc/rc.d/S") and p.endswith("mwan3") for p in paths),
        "first boot script executable, mwan3 disabled",
    )
    check(
        not any(p.endswith(("local-private-key.pem", ".env", ".git")) for p in paths),
        "no build keys or .env",
    )
    for path in ["usr/libexec/rpcd/mango", "etc/init.d/mango-stay"]:
        check(paths.get(path)==["-rwxr-xr-x", "0/0"], path)
    check("etc/rc.d/S97mango-stay" in paths, "guest expiry watchdog enabled")
    for src in (root / "overlay").rglob("*"):
        if src.is_file():
            path = str(src.relative_to(root / "overlay"))
            check(run(unsquash, "-cat", squash, path) == src.read_bytes(), path)
    for parent in ["web", "licenses"]:
        for source in (root / parent).iterdir():
            path = (
                "www/mango/"
                + ("licenses/" if parent == "licenses" else "")
                + source.name
            )
            check(
                paths.get(path) == ["-rw-r--r--", "0/0"]
                and run(unsquash, "-cat", squash, path) == ((root / "build/platform-lite.json").read_bytes()
                     if lite and source.name=="platform.json" else packed(source)),
                path,
            )
    manifest = folder / (
        image.name.removesuffix("-squashfs-sysupgrade.bin") + ".manifest"
    )
    packages = {line.split(" - ")[0] for line in manifest.read_text().splitlines()}
    requested = (root / f"build/{variant}.packages").read_text().split()
    excluded = {p[1:] for p in requested if p.startswith("-")} | {"wpad-basic-mbedtls"}
    check(not packages.intersection(excluded), "excluded package absent from manifest")
    expected = {p for p in requested if not p.startswith("-")} | {
        "rpcd-mod-luci",
        "ath11k-firmware-ipq8074",
        "ipq-wifi-xiaomi_ax3600",
        "kmod-ath10k-ct-smallbuffers",
        "kernel",
        "uhttpd",
        "wpad-mbedtls",
    }
    check(
        packages >= expected,
        f"{len(packages)} packages, missing {sorted(expected - packages)}",
    )
    if lite:
        check(not packages.intersection({"luci-app-nlbwmon","nlbwmon"}), "no per-client statistics service")
    from panel_check import modules
    from image_policy import read_image, verify_tables
    endpoints, public = verify_tables(read_image(unsquash, squash), modules, lite=lite)
    check(endpoints == (12 if lite else 13), f"{endpoints} LuCI destinations including password setup")
    check(public == 3, "anonymous RPC restricted to login, access and feature checks")
    from release_audit import component_list
    bom = folder / (image.name.removesuffix("-squashfs-sysupgrade.bin")+".bom.cdx.json")
    info = component_list(bom)
    check(bool(info["packages"]), "CycloneDX inventory")
    (out / f"{variant}-licenses.json").write_text(json.dumps(info,indent=2)+"\n")
    guide = (root / "docs/AX3600.md").read_bytes()
    data["mango_bundle"] = {
        "version":"0.1.0 Preview",
        "board":"xiaomi_ax3600",
        "profile":variant,
        "image":digest,
        "guide":hashlib.sha256(guide).hexdigest(),
        "manifest":hashlib.sha256(manifest.read_bytes()).hexdigest(),
    }
    (out / f"{variant}-metadata.json").write_text(json.dumps(data,indent=2)+"\n")
    shutil.copyfile(manifest, out / f"{variant}.manifest")
    shutil.copyfile(image, out / name)
    print(image.stat().st_size, name)
