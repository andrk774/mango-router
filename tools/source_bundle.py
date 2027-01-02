"""Source and binary ZIP recipes. Importing this module never publishes a build."""
from pathlib import Path
from tempfile import TemporaryDirectory
from hashlib import sha256
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

root = Path(__file__).resolve().parents[1]
source = [".github/workflows/check.yml", "README.md", ".gitignore", "go.mod", "assets.go"]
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
    # Publish only after closing and validating the complete archive.
    with TemporaryDirectory(dir=out) as tmp:
        pending = Path(tmp) / target.name
        _write(pending, mapping)
        pending.replace(target)
    return target

def _write(target, mapping):
    sums = []
    with ZipFile(target, "w", compression=ZIP_DEFLATED) as archive:
        for path, file in sorted(mapping.items()):
            data = file.read_bytes()
            info = ZipInfo(path)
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
        archive.writestr(ZipInfo("SHA256SUMS"), "".join(sums))
    with ZipFile(target) as archive:
        if archive.testzip() is not None:
            raise ValueError("Нарушена целостность архива")
        for line in archive.read("SHA256SUMS").decode().splitlines():
            digest, member = line.split("  ", 1)
            if sha256(archive.read(member)).hexdigest() != digest:
                raise ValueError("Файл архива изменился")
    print("Verified", target.name, target.stat().st_size)
