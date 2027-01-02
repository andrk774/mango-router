"""Validate the Arduino build layout and prepare a portable, source-included ZIP."""
from hashlib import sha256
from pathlib import Path
from sys import argv
from zipfile import ZipFile, ZIP_DEFLATED
import json

root = Path(__file__).resolve().parent
artifacts, dest = map(Path, argv[1:])
image = (artifacts / "MangoGuard.ino.merged.bin").read_bytes()
if len(image) != 4 * 1024 * 1024:
    raise ValueError("Expected a 4 MiB merged image")
metadata = {}
for suffix, offset in (("bootloader.bin", 0x2000), ("partitions.bin", 0x8000), ("bin", 0x10000)):
    part = (artifacts / ("MangoGuard.ino." + suffix)).read_bytes()
    if not part or image[offset:offset + len(part)] != part:
        raise ValueError("Unexpected flash layout")
    if suffix == "partitions.bin":
        if part[:2] != bytes.fromhex("aa50"):
            raise ValueError("Missing partition table")
    elif (part[0] != 0xE9 or part[2:4] != bytes.fromhex("022f")
          or int.from_bytes(part[12:14], "little") != 23 or part[23] != 1
          or sha256(part[:-32]).digest() != part[-32:]):
        raise ValueError("Unexpected ESP32-C5 header or image hash")
    metadata[suffix] = dict(offset=hex(offset), size=len(part), sha256=sha256(part).hexdigest())
if any(byte != 255 for byte in image[0x9000:0xE000]):
    raise ValueError("Expected an empty NVS partition")
content = {
    "MangoGuard-ESP32-C5.bin": image,
    "layout.json": (json.dumps(metadata, indent=2) + "\n").encode(),
}
for name in ("README.md", "NOTICES.md", "BUILD.md", "package.py", "provision.py",
             "MangoGuard/MangoGuard.ino", "MangoGuard/guard.h",
             "tests/contract.cpp", "tests/test_provision.py",
             "licenses/Arduino-LGPL-2.1.md", "licenses/Apache-2.0.txt",
             "licenses/FreeRTOS-MIT.md", "licenses/lwIP-COPYING.txt"):
    content[name] = (root / name).read_bytes()
content["SHA256SUMS.txt"] = "".join(
    f"{sha256(data).hexdigest()}  {name}\n" for name, data in sorted(content.items())
).encode()
with ZipFile(dest, "w", ZIP_DEFLATED, compresslevel=9) as out:
    for name, data in sorted(content.items()):
        out.writestr(name, data)
with ZipFile(dest) as out:
    if out.testzip() or any(out.read(name) != data for name, data in content.items()):
        raise ValueError("ZIP verification failed")
print("Verified C5 archive", sha256(dest.read_bytes()).hexdigest())
