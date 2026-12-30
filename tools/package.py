"""Create separate, integrity-checked archives from tested builds."""

from hashlib import sha256
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

root = Path(__file__).resolve().parents[1]
out = root / "out"
firmware = "mango-router-0.1.0-ax3600-sysupgrade.bin"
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
        if file.is_file() and "__pycache__" not in file.parts
    ]
report = (out / "ax3600-verification.txt").read_text()
if sha256((out / firmware).read_bytes()).hexdigest() not in report:
    raise RuntimeError("Rerun firmware verification before packaging")
third_party = {path: root / path for path in source if path.startswith("licenses/")}
reports = {"TESTS.md": root / "docs/TESTS.md", "tests.txt": out / "tests.txt"}
common = {**third_party, **reports}


def write_zip(name, mapping):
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


write_zip(
    "AX3600-Preview",
    {
        **common,
        "AX3600.md": root / "docs/AX3600.md",
        "GUEST.md": root / "docs/GUEST.md",
        **{
            name: out / name
            for name in [
                firmware,
                "ax3600.manifest",
                "ax3600-metadata.json",
                "ax3600-verification.txt",
            ]
        },
    },
)
write_zip(
    "BE7000-Lab",
    {
        **common,
        "BE7000.md": root / "docs/BE7000.md",
        "mango-be7000": out / "mango-be7000",
    },
)
write_zip("Source", {file: root / file for file in source})
(out / "SHA256SUMS").write_text(
    "".join(
        f"{sha256(file.read_bytes()).hexdigest()}  {file.name}\n"
        for file in sorted(out.iterdir())
        if file.is_file() and file.name != "SHA256SUMS"
    )
)
