"""Build only the demo and ARM64 companion from a freshly created source archive."""
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from zipfile import ZipFile

root=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(root/"tools"))
from source_bundle import source, write_zip

def missing(directory):
    return [name for name in source if not (directory/name).is_file()]

with TemporaryDirectory() as t:
    tmp=Path(t)
    write_zip("Source",{name:root/name for name in source},tmp)
    clean=tmp/"clean"
    clean.mkdir()
    assert "web/index.html" in missing(clean)
    with ZipFile(next(tmp.glob("*.zip"))) as z:
        assert not z.testzip()
        z.extractall(clean)
    absent=missing(clean)
    if absent:
        raise SystemExit("Не хватает файлов\n"+"\n".join(absent))
    doc=(clean/"README.md").read_text()
    for mode in ("demo","stock"):
        cmd=["bash","tools/build.sh",mode]
        assert " ".join(cmd) in doc
        subprocess.run(cmd,check=True,cwd=clean,env={**os.environ,"GOPROXY":"off","GOTOOLCHAIN":"local"})
    assert (clean/"out/mango-be7000").read_bytes()[:4]==b"\x7fELF"
    assert "connect-src 'none'" in (clean/"out/Mango-Router-Demo.html").read_text()
    subprocess.run(["bash","tools/build_beam.sh"],check=True,cwd=clean,env={**os.environ,"GOPROXY":"off","GOTOOLCHAIN":"local"})
    assert (clean/"out/beam-root/usr/sbin/mango-guard").read_bytes()[:4]==b"\x7fELF"
    assert not (clean/"out/beam-root/etc/mango-guard.json").exists()
    print("PASS clean source ZIP, demo, tests, BE7000 ARM64 cross-build")
