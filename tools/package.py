"""Create separate, integrity-checked archives from tested builds."""

from hashlib import sha256
from selector import build
from source_bundle import source, write_zip
from pathlib import Path

root = Path(__file__).resolve().parents[1]
out = root / "out"
firmware = "mango-router-0.1.0-ax3600-sysupgrade.bin"
report = (out / "ax3600-verification.txt").read_text()
if sha256((out / firmware).read_bytes()).hexdigest() not in report:
    raise RuntimeError("Rerun firmware verification before packaging")
third_party = {path: root / path for path in source if path.startswith("licenses/")}
reports = {"TESTS.md": root / "docs/TESTS.md", "tests.txt": out / "tests.txt"}
common = {**third_party, **reports}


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
build(out)
(out / "SHA256SUMS").write_text(
    "".join(
        f"{sha256(file.read_bytes()).hexdigest()}  {file.name}\n"
        for file in sorted(out.iterdir())
        if file.is_file() and file.name != "SHA256SUMS"
    )
)
