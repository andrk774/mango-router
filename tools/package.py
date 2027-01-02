"""Create separate, integrity-checked archives from tested builds."""

from hashlib import sha256
from selector import build
from release_audit import verify_pair
from source_bundle import source, write_zip
from pathlib import Path

root = Path(__file__).resolve().parents[1]
out = root / "out"
firmware = "mango-router-0.1.0-ax3600-sysupgrade.bin"
report = (out / "ax3600-verification.txt").read_text()
if sha256((out / firmware).read_bytes()).hexdigest() not in report:
    raise RuntimeError("Rerun firmware verification before packaging")
verify_pair(out/firmware,out/"ax3600.manifest",out/"ax3600-metadata.json")
third_party = {path: root / path for path in source if path.startswith("licenses/")}
reports = {"WIFI.md": root / "docs/WIFI.md", "TESTS.md": root / "docs/TESTS.md", "tests.txt": out / "tests.txt"}
common = {**third_party, **reports}


ax = write_zip(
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
                "ax3600-licenses.json",
                "ax3600-metadata.json",
                "ax3600-verification.txt",
            ]
        },
    },
)
be = write_zip(
    "BE7000-Lab",
    {
        **common,
        "BE7000.md": root / "docs/BE7000.md",
        "mango-be7000": out / "mango-be7000",
    },
)
src = write_zip("Source", {file: root / file for file in source})
build(out)
(out / "SHA256SUMS").write_text(
    "".join(
        f"{sha256(file.read_bytes()).hexdigest()}  {file.name}\n"
        for file in sorted([ax, be, src, out/"choose.html"])
    )
)
