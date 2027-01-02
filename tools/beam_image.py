#!/usr/bin/env python3
"""Assemble and check a local, unsigned BE7000 RC06 derivative of Beam 1.6.13.

Only the pinned sysupgrade is accepted. Nothing is extracted to privileged
paths or executed from the firmware. See tools/beam_notes.md for provenance.
"""
import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import re
import stat
import struct
import subprocess
import tarfile
import tempfile


RELEASE = "https://github.com/timofey-maykov/be7000-openwrt/releases/download/v1.6.13/"
IMAGE = "openwrt-qualcommbe-ipq95xx-xiaomi_be7000-squashfs-sysupgrade.bin"
SHA = "ab0881fd87c9bbd4c7bb266019a82f0555a68109fb8972eb8b82e706ef28565a"
MANIFEST = "132458f619912ddcef77f9e62ffd42f8bf1ee34a586a3a28c5f45be50fc9a6b0"
BOARD = "xiaomi_be7000"
PREFIX = "sysupgrade-" + BOARD
START = b"#\n# START OF DATA - DO NOT MODIFY\n#\n"
# Local packaging limits, not a guarantee about the device's flash layout.
MAX_IMAGE = 32 * 1024**2
MAX_FILES = 512
MAX_DATA = 12 * 1024**2
PATH_PART = re.compile(r"[A-Za-z0-9_+@-][A-Za-z0-9_+@.-]{0,254}")
SCOPE = re.compile(
    r"www/mango/.+|usr/libexec/rpcd/mango[\w.-]*|usr/share/rpcd/acl.d/mango[\w.-]*\.json"
    r"|usr/sbin/mango-guard|lib/upgrade/keep\.d/mango-guard|etc/hotplug\.d/iface/96-mango-guard"
    r"|etc/(?:uci-defaults|init.d|nftables.d)/(?:[0-9]+[-_]?)?mango[\w.-]*"
)


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def digest(blob):
    return hashlib.sha256(blob).hexdigest()


def canonical(obj):
    return json.dumps(obj, sort_keys=True, separators=(",", ":")).encode()


def read_overlay(folder):
    require(folder.is_dir() and not folder.is_symlink(), "Overlay must be a real directory")
    result, total = {}, 0
    for path in sorted(folder.rglob("*")):
        name = path.relative_to(folder).as_posix()
        mode = path.lstat().st_mode
        require(all(PATH_PART.fullmatch(p) for p in name.split("/")), f"Invalid path: {name}")
        if stat.S_ISDIR(mode):
            continue
        require(stat.S_ISREG(mode) and not mode & 0o7000, f"Not a plain file: {name}")
        require(SCOPE.fullmatch(name), f"Outside Mango application paths: {name}")
        total += path.stat().st_size
        require(total <= MAX_DATA and len(result) < MAX_FILES, "Overlay too large")
        result[name] = ("755" if mode & 0o111 else "644", path.read_bytes())
    require(result, "Empty overlay")
    return result


def pseudo(data):
    """Parse the restricted squashfs-tools 4.7 pseudo format used by this base.

    Only data, symlinks, directories and char devices are accepted. In
    particular no command-producing pseudo definitions can reach mksquashfs.
    """
    header, sep, body = data.partition(START)
    require(sep and header.endswith(b"\n"), "Missing squashfs data separator")
    records = {}
    for line in header.decode("ascii").splitlines():
        name, *fields = line.split(" ")
        require(name and fields, "Invalid pseudo record")
        kind = fields[0]
        require(len(fields) == {"D": 5, "R": 8, "S": 6, "C": 7}.get(kind),
                "Unsupported pseudo record")
        require(name not in records and fields[3:5] == ["0", "0"], "Duplicate or non-root entry")
        if kind == "R":
            size, offset = map(int, fields[5:7])
            require(size >= 0 and offset >= 0 and offset + size <= len(body) and fields[7] == "0",
                    "Invalid pseudo file extent")
            # Offsets can change during compression. Compare content instead.
            fields[6] = digest(memoryview(body)[offset:offset + size])
        records[name] = tuple(fields)
    return header, body, records


def extend(data, files, epoch):
    header, body, original = pseudo(data)
    additions, payload = [], bytearray()
    created = set()
    for name, (mode, content) in sorted(files.items()):
        require(name not in original, f"Would overwrite {name}")
        parts = name.split("/")
        for index in range(1, len(parts)):
            parent = "/".join(parts[:index])
            if parent in original:
                require(original[parent][0] == "D", f"Parent is not a directory: {parent}")
            elif parent not in created:
                additions.append(f"{parent} D {epoch} 755 0 0\n")
                created.add(parent)
        offset = len(body) + len(payload)
        additions.append(f"{name} R {epoch} {mode} 0 0 {len(content)} {offset} 0\n")
        payload.extend(content)
    return header + "".join(additions).encode("ascii") + START + body + payload


def packages(text):
    result = {}
    for entry in text.strip().split("\n\n"):
        fields = {s[0]: s[2:] for s in entry.splitlines() if s.startswith(("P:", "V:", "L:"))}
        name = fields["P"] + "-" + fields["V"]
        require(name not in result, "Duplicate package")
        result[name] = fields.get("L", "")
    require(len(result) == 260 and digest(("\n".join(sorted(result)) + "\n").encode()) == MANIFEST,
            "Installed packages differ from the release manifest")
    return result


def unpack(raw):
    """No filesystem extraction. Preserve original order, modes and timestamps."""
    entries = []
    with tarfile.open(fileobj=io.BytesIO(raw), mode="r:") as archive:
        for index, info in enumerate(archive):
            names = [PREFIX, PREFIX + "/CONTROL", PREFIX + "/kernel", PREFIX + "/root"]
            require(index < len(names) and info.name == names[index] and
                    (info.isdir() if index == 0 else info.isreg()), "Unexpected sysupgrade layout")
            require(0 <= info.size <= MAX_IMAGE, "Invalid member size")
            entries.append((info, archive.extractfile(info).read() if index else b""))
    require(len(entries) == 4 and entries[1][1] == b"BOARD=xiaomi_be7000\n", "Invalid BOARD")
    require(entries[2][1].startswith(b"\xd0\r\xfe\xed"), "Missing kernel FIT")
    root = entries[3][1]
    require(root.startswith(b"hsqs") and struct.unpack_from("<I", root, 12)[0] == 262144
            and struct.unpack_from("<H", root, 20)[0] == 4, "Expected xz squashfs, 256 KiB blocks")
    return entries


def pack(entries, root):
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w", format=tarfile.GNU_FORMAT) as archive:
        for index, (info, blob) in enumerate(entries):
            if index == 3:
                blob = root
            info.size = len(blob)
            archive.addfile(info, io.BytesIO(blob))
    return buf.getvalue()


def run(args, tmp):
    env = dict(os.environ, LC_ALL="C", TZ="UTC")
    env.pop("SOURCE_DATE_EPOCH", None)

    def tool(name, *params):
        return subprocess.check_output([args.tools / name, *params], env=env)

    def inspect(image):
        status = subprocess.run([args.tools / "fwtool", "-q", "-s", os.devnull, image], env=env)
        require(status.returncode == 1, "Signed or unsupported image, refusing to repack")
        metadata = json.loads(tool("fwtool", "-q", "-i", "-", image))
        raw = tool("fwtool", "-q", "-i", os.devnull, "-T", image)
        return metadata, raw

    def export(squash, name):
        path = tmp / name
        tool("unsquashfs4", "-processors", "2", "-no-progress", "-pf", path, squash)
        return path.read_bytes()

    require(args.base.is_file() and args.base.stat().st_size == 28313861, "Wrong base image size")
    base = tmp / "upstream.bin"
    base.write_bytes(args.base.read_bytes())
    require(digest(base.read_bytes()) == SHA, "Wrong base SHA-256")
    files = read_overlay(args.overlay)
    inventory = {key: {"mode": mode, "sha256": digest(blob), "size": len(blob)}
                 for key, (mode, blob) in files.items()}
    metadata, raw = inspect(base)
    require(metadata["supported_devices"] == ["xiaomi,be7000"] and
            metadata["version"]["version"] == "1.6.13" and metadata["version"]["board"] == BOARD,
            "Incompatible base metadata")
    entries = unpack(raw)
    old = tmp / "old.squashfs"
    old.write_bytes(entries[3][1])
    require(pack(entries, entries[3][1]) == raw, "Base tar would lose information")
    epoch = struct.unpack_from("<I", entries[3][1], 8)[0]
    installed = packages(tool("unsquashfs4", "-cat", old, "lib/apk/db/installed").decode())
    original = export(old, "original.pf")
    records = pseudo(original)[2]
    require(len(records) == 2209, "Unexpected baseline inode count")
    combined = extend(original, files, epoch)
    wanted = pseudo(combined)[2]
    require(all(wanted[k] == v for k, v in records.items()), "Changed upstream content")
    require(all(wanted[k][6] == v["sha256"] for k, v in inventory.items()), "Incorrect overlay")
    metadata["mango"] = {
        "name": "Mango Router", "base_dist": metadata["version"]["dist"],
        "base_sha256": SHA, "overlay_sha256": digest(canonical(inventory)), "signed": False,
    }
    metadata["version"]["dist"] = "Mango Router"
    image = tmp / "mango.bin"
    if args.verify_only:
        require(args.out.stat().st_size <= MAX_IMAGE, "Image too large")
        image.write_bytes(args.out.read_bytes())
    else:
        (tmp / "source").mkdir()
        (tmp / "combined.pf").write_bytes(combined)
        new = tmp / "new.squashfs"
        tool("mksquashfs4", tmp / "source", new, "-pf", tmp / "combined.pf",
             "-noappend", "-no-xattrs", "-comp", "xz", "-b", "262144", "-no-progress",
             "-quiet", "-processors", "2", "-mkfs-time", str(epoch), "-root-time", records["/"][1],
             "-root-mode", records["/"][2], "-root-uid", "0", "-root-gid", "0")
        image.write_bytes(pack(entries, new.read_bytes()))
        (tmp / "meta.json").write_bytes(canonical(metadata))
        tool("fwtool", "-I", tmp / "meta.json", image)

    require(image.stat().st_size <= MAX_IMAGE, "Image exceeds local size policy")
    actual, payload = inspect(image)
    require(actual == metadata and image.stat().st_size == len(payload) + len(canonical(metadata)) + 24,
            "fwtool metadata mismatch or unexpected trailer")
    root = unpack(payload)[3][1]
    require(pack(entries, root) == payload, "Kernel, CONTROL, tar header or padding changed")
    require(struct.unpack_from("<I", root, 8)[0] == epoch, "Unexpected squashfs timestamp")
    checked = tmp / "checked.squashfs"
    checked.write_bytes(root)
    found = pseudo(export(checked, "checked.pf"))[2]
    require(found == wanted, "Squashfs contents, ownership, mode or timestamps differ")
    report = {
        "source": RELEASE + IMAGE, "metadata": actual, "sha256": digest(image.read_bytes()),
        "bytes": image.stat().st_size, "kernel_sha256": digest(entries[2][1]),
        "root_sha256": digest(root), "original_nodes_preserved": len(records),
        "verified_nodes": len(found), "overlay": inventory, "base_packages": installed,
        "base_manifest_sha256": MANIFEST, "hardware_tested": False,
    }
    if args.factory:
        from beam_factory import build
        dest = args.out.with_name("Mango-Router-BE7000-squashfs-factory.ubi")
        factory = build(args.tools / "ubinize", tmp, entries[2][1], entries[3][1],
                        root, dest, args.verify_only)
        report["factory"] = factory
        if not args.verify_only:
            with tempfile.NamedTemporaryFile(dir=dest.parent, delete=False, mode="w") as writer:
                writer.write(json.dumps(factory, indent=2, sort_keys=True) + "\n")
            os.replace(writer.name, dest.with_suffix(".json"))
        else:
            require(json.loads(dest.with_suffix(".json").read_text()) == factory,
                    "Factory report differs from the image")
    if not args.verify_only:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=args.out.parent, delete=False) as writer:
            writer.write(image.read_bytes())
        os.replace(writer.name, args.out)
        with tempfile.NamedTemporaryFile(dir=args.out.parent, delete=False, mode="w") as writer:
            writer.write(json.dumps(report, indent=2, sort_keys=True) + "\n")
        os.replace(writer.name, args.out.with_suffix(".json"))
    print(json.dumps({k: v for k, v in report.items() if k not in ("overlay", "base_packages")},
                     sort_keys=True))


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    for key in ("base", "overlay", "out", "tools"):
        cli.add_argument("--" + key, required=True, type=Path)
    cli.add_argument("--factory", action="store_true",
                     help="also reproduce and verify the original-layout RC06 UBI format")
    cli.add_argument("--verify-only", action="store_true")
    args = cli.parse_args()
    require(args.out.suffix == ".bin" and args.out.resolve() != args.base.resolve() and
            args.overlay.resolve() not in args.out.resolve().parents, "Unsafe output path")
    with tempfile.TemporaryDirectory(prefix="mango-be7000-") as temp:
        run(args, Path(temp))


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, tarfile.TarError, subprocess.CalledProcessError) as exc:
        raise SystemExit(f"BE7000: {exc}") from None
