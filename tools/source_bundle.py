"""Source and binary ZIP recipes. Importing this module never publishes a build."""
from pathlib import Path
from hashlib import sha256
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

root = Path(__file__).resolve().parents[1]
source = ["README.md", ".gitignore", "go.mod", "assets.go"]
for folder in [
    "web",
    "overlay",
    "stock",
    "guest",
    "licenses",
    "tools",
    "docs",
    "tests",
    "build",
]:
    source += [
        str(file.relative_to(root))
        for file in sorted((root / folder).rglob("*"))
        if file.is_file() and not file.is_symlink() and "__pycache__" not in file.parts and not file.name.startswith(".")
    ]

def write_zip(name, mapping, out=root / "out"):
    target = out / ("Mango-Router-0.1.0-" + name + ".zip")
    sums = []
    with ZipFile(target, "w", compression=ZIP_DEFLATED) as archive:
        for path, file in sorted(mapping.items()):
            data = file.read_bytes()
            info = ZipInfo.from_file(file, arcname=path)
            mode = (
                0o755
                if path
                in {
                    "mango-be7000",
                    "tools/build.sh",
                    "overlay/etc/init.d/mango-stay",
                    "overlay/etc/uci-defaults/99-mango-router",
                }
                else 0o644
            )
            info.external_attr = (0o100000 | mode) << 16
            archive.writestr(info, data, compress_type=ZIP_DEFLATED)
            sums.append(f"{sha256(data).hexdigest()}  {path}\n")
        archive.writestr("SHA256SUMS", "".join(sums))
    with ZipFile(target) as archive:
        assert archive.testzip() is None
        for line in archive.read("SHA256SUMS").decode().splitlines():
            digest, member = line.split("  ", 1)
            assert sha256(archive.read(member)).hexdigest() == digest
    print("Verified", target.name, target.stat().st_size)
