"""Offline UBI assembly for the RC06 original layout only. No router I/O.

First reproduce the entire published factory image from the pinned upstream
sysupgrade. Then use the same volume recipe with Mango's verified SquashFS.
This file is NOT a Xiaomi update package or a means to gain device access.
"""
import hashlib
import os
from pathlib import Path
import struct
import subprocess
import tempfile
import zlib


# Pinned to the Slim variant of Beam WRT v1.6.13 for xiaomi,be7000.
BASE_DIGEST = "bcdb05c2febb38919898be61791382e26a88343de82b42d2a128dc3bc74625ff"
KERNEL_DIGEST = "f2bf8a3bd75a41389fb80a0352880c133fa3bc128902b2030fec214c2121d72e"
UPSTREAM_SEQ = 0x2361FE7E
PEB, PAGE, DATA = 131072, 2048, 4096
LEB = PEB - DATA
LAYOUT = 0x7FFFEFFF
MAX_BYTES = 32 * 1024 * 1024  # packaging limit, not a test of NAND capacity
VOLUME_NAMES = ("kernel", "ubi_rootfs", "rootfs_data")
CONFIG = """[kernel]
mode=ubi
image=kernel
vol_id=0
vol_type=dynamic
vol_name=kernel
[ubi_rootfs]
mode=ubi
image=root
vol_id=1
vol_type=dynamic
vol_name=ubi_rootfs
[rootfs_data]
mode=ubi
vol_id=2
vol_type=dynamic
vol_name=rootfs_data
vol_size=1MiB
vol_flags=autoresize
"""


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def blocks(n):
    return (n + LEB - 1) // LEB


def with_crc(data):
    # UBI media CRC-32, see Linux ubi-media.h.
    return data + struct.pack(">I", zlib.crc32(data) ^ 0xffffffff)


def table(counts):
    """The two redundant layout volumes must match in their entirety."""
    records = []
    for i in range(128):
        record = bytearray(168)
        if i < len(VOLUME_NAMES):
            name = VOLUME_NAMES[i].encode("ascii")
            struct.pack_into(">IIIBBH", record, 0, counts[i], 1, 0, 1, 0, len(name))
            record[16:16 + len(name)] = name
            record[144] = int(i == 2)
        records.append(with_crc(record))
    return b"".join(records).ljust(LEB, b"\xff")


def verify(image, kernel, root, seq):
    """Check each header, CRC, padding, payload and reservation independently."""
    require(0 < seq < 2**32 and len(kernel) and len(root), "Empty volume or sequence")
    counts = (blocks(len(kernel)), blocks(len(root)), blocks(1024 * 1024))
    total = 2 + counts[0] + counts[1]
    require(len(image) == total * PEB <= MAX_BYTES, "Incorrect UBI length")
    header = struct.pack(">4sB3xQIII32x", b"UBI#", 1, 0, PAGE, DATA, seq)
    ec = with_crc(header).ljust(PAGE, b"\xff")
    layout = table(counts)
    pos = 0
    for volume, payload in ((LAYOUT, layout * 2), (0, kernel), (1, root)):
        compat = 5 if volume == LAYOUT else 0
        for lnum in range(blocks(len(payload))):
            page = image[pos:pos + PEB]
            require(page[:PAGE] == ec, f"Bad erase counter header at block {pos // PEB}")
            vid = struct.pack(">4sBBBBII44x", b"UBI!", 1, 1, 0, compat, volume, lnum)
            require(page[PAGE:DATA] == with_crc(vid).ljust(PAGE, b"\xff"),
                    f"Bad volume header at block {pos // PEB}")
            data = payload[lnum * LEB:(lnum + 1) * LEB]
            require(page[DATA:] == data.ljust(LEB, b"\xff"),
                    f"Bad volume data or padding at block {pos // PEB}")
            pos += PEB
    return dict(zip(VOLUME_NAMES, counts))


def pack(tool, work, kernel, root, seq):
    work.mkdir()
    (work / "kernel").write_bytes(kernel)
    (work / "root").write_bytes(root)
    (work / "layout.ini").write_text(CONFIG, encoding="ascii")
    subprocess.run([str(tool.resolve(strict=True)), "-m", str(PAGE), "-p", str(PEB),
                    "-s", str(PAGE), "-Q", str(seq), "-o", "image.ubi", "layout.ini"],
                   cwd=work, check=True, stdout=subprocess.PIPE, timeout=90)
    path = work / "image.ubi"
    require(path.stat().st_size <= MAX_BYTES, "Factory image too large")
    return path.read_bytes()


def build(tool, tmp, kernel, original_root, root, output, verify_only):
    require(sha(kernel) == KERNEL_DIGEST, "Unexpected kernel")
    reference = pack(tool, tmp / "original-ubi", kernel, original_root, UPSTREAM_SEQ)
    require(sha(reference) == BASE_DIGEST, "Beam 1.6.13 factory reference mismatch")
    verify(reference, kernel, original_root, UPSTREAM_SEQ)
    del reference
    # Avoid mixing blocks of different images. The same root gives the same build.
    seq = int(sha(root)[:8], 16)
    require(seq not in (0, UPSTREAM_SEQ), "Unexpected factory sequence")
    require(output.name.endswith("-squashfs-factory.ubi") and not output.is_symlink(),
            "Expected separate -squashfs-factory.ubi output")
    if verify_only:
        require(output.is_file() and output.stat().st_size <= MAX_BYTES, "Wrong factory file")
        image = output.read_bytes()
    else:
        image = pack(tool, tmp / "mango-ubi", kernel, root, seq)
    counts = verify(image, kernel, root, seq)
    if not verify_only:
        output.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=output.parent, delete=False) as f:
            f.write(image)
        try:
            os.replace(f.name, output)
        finally:
            Path(f.name).unlink(missing_ok=True)
    return {
        "format": "UBI", "model": "RC06", "layout": "original dual slot only",
        "vendor_web_update": False, "signed_by_xiaomi": False, "hardware_tested": False,
        "bytes": len(image), "sha256": sha(image), "reference_sha256": BASE_DIGEST,
        "peb_bytes": PEB, "leb_bytes": LEB, "image_sequence": seq,
        "physical_blocks_in_image": len(image) // PEB, "volume_reserved_lebs": counts,
        "autoresize": "rootfs_data", "kernel_sha256": sha(kernel), "root_sha256": sha(root),
    }
