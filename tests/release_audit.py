"""Offline packaging guard tests. Run with optional path to verified Full/Lite output."""
import base64
import io
import json
from pathlib import Path
import re
import sys
import subprocess
from tempfile import TemporaryDirectory
from unittest.mock import patch
from zipfile import ZipFile

root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root / "tools"))
from daily_log import rotate
from release_audit import check_xz, compare, impacted, verify_pair, component_list, size_report, provenance
from source_bundle import write_zip


def refused(fn, *args):
    try:
        fn(*args)
    except ValueError:
        return
    raise AssertionError(f"{fn.__name__} unexpectedly accepted input")


def demo_check(html):
    index = (root / "web/index.html").read_text()
    scripts = re.findall(r'<script src="([a-z-]+\.js)">', index)
    assert len(scripts) >= 10
    icon=base64.b64encode((root / "web/icon.svg").read_bytes()).decode()
    html=html.replace("data:image/svg+xml;base64,"+icon, "icon.svg")
    for name in scripts:
        src = (root / "web" / name).read_text()
        if html.count("<script>\n"+src+"\n</script>") != 1:
            raise ValueError(name)


with TemporaryDirectory() as tmp:
    base = Path(tmp)
    dest = base / "series"
    raw = b'{"time":86399}\n{"time":86400}\n{"time":86401}\n'
    rotate(io.BytesIO(raw), dest)
    files = sorted(dest.glob("*.jsonl"))
    assert len(files) == 2 and b"".join(x.read_bytes() for x in files) == raw
    refused(rotate, io.BytesIO(raw + raw), base / "repeat")
    input_file = base / "config"
    input_file.write_text("valid")
    bundle = write_zip("test", {"config":input_file}, base)
    good = bundle.read_bytes()
    assert write_zip("test", {"config":input_file}, base).read_bytes() == good
    input_file.write_text("updated")
    with patch.object(ZipFile, "writestr", side_effect=OSError(28, "disk full")):
        try:
            write_zip("test", {"config":input_file}, base)
        except OSError as exc:
            assert exc.errno == 28
        else:
            raise AssertionError("ENOSPC was ignored")
    assert bundle.read_bytes() == good and sorted(base.glob("*.zip")) == [bundle]
    with ZipFile(bundle) as z:
        assert set(z.namelist()) == {"config", "SHA256SUMS"}
    bom=base/"bom"
    bom.write_text(json.dumps({"components":[{"name":"example","version":"2"}]}))
    assert component_list(bom)["missing_licenses"] == ["example"]

for method in (1, 4, 6):
    header = bytearray(32)
    header[:4] = b"hsqs"
    header[20] = method
    header[28] = 4
    if method == 4:
        check_xz(header)
    else:
        refused(check_xz, header)
diff = compare({}, {"www/mango/font.woff2":["fingerprint",125]})
assert diff["delta_bytes"] == {"fonts":125} and diff["first"]=="www/mango/font.woff2"
assert {"guest A", "guest B"} <= set(impacted(["www/mango/stay.js"]))
demo = (root / "out/Mango-Router-Demo.html").read_text()
demo_check(demo)
refused(demo_check, demo.replace("Проверить подключение", "x"))
if len(sys.argv) > 1:
    out = Path(sys.argv[1])
    for variant, other in (("ax3600", "ax3600-lite"), ("ax3600-lite", "ax3600")):
        img = out / f"mango-router-0.1.0-{variant}-sysupgrade.bin"
        meta = out / f"{variant}-metadata.json"
        verify_pair(img, out / f"{variant}.manifest", meta, variant)
        refused(verify_pair, img, out / f"{other}.manifest", meta, variant)
        refused(verify_pair, img, out / f"{variant}.manifest", meta, other)
    print("PASS both real image pairs and cross-profile rejection")
print("PASS day rotation, atomic ENOSPC, deterministic archive, XZ, demo scripts, licensing and diffs")



def run_report(*args):
    output = subprocess.check_output([sys.executable, root / "tools/release_audit.py", *args], text=True)
    return json.loads(output)


with TemporaryDirectory() as tmp:
    base = Path(tmp)
    before, after = base / "before", base / "after"
    for folder in (before, after):
        for path in ("lib/apk/packages", "usr/lib/opkg/info", "usr/bin", "www/mango"):
            (folder / path).mkdir(parents=True)
        (folder / "lib/apk/packages/demo.list").write_text("/usr/bin/run\n/usr/bin/shared\n/www/mango/demo.WOFF2\n")
        (folder / "usr/lib/opkg/info/legacy.list").write_text("/usr/bin/shared\n/usr/bin/gone\n")
        (folder / "usr/bin/run").write_bytes(b"A")
    (before / "usr/bin/gone").write_bytes(b"old")
    (after / "usr/bin/run").write_bytes(b"ABC")
    (after / "usr/bin/shared").write_bytes(b"123")
    (after / "www/mango/demo.WOFF2").write_bytes(b"x" * 51)
    (after / "www/mango/style.css").write_bytes(b"body{}")
    (after / "alias").symlink_to("/outside")
    report = run_report("size", before, after)
    assert report["categories"] == {"fonts": 51, "resources": 6, "packages": -1, "shared": 3, "unowned": 8}
    assert report["logical_delta_bytes"] == 67 and report["packages"] == {"demo": 2, "legacy": -3}
    assert report["files"]["www/mango/demo.WOFF2"]["delta_bytes"] == 51
    assert report["files"]["usr/bin/shared"]["after"]["owners"] == ["demo", "legacy"]
    assert size_report(after, after)["files"] == {}
    assert size_report(after, before)["logical_delta_bytes"] == -67
    (after / "lib/apk/packages/demo.list").write_text("../bad\n")
    refused(size_report, before, after)
    print("PASS APK and opkg size accounting, additions, removals, fonts, shared files and symlinks")

    bom, info, index = base / "bom.json", base / ".packageinfo", base / "index"
    package = {"name":"busybox", "version":"1.37.0"}
    bom.write_text(json.dumps({"components":[package]}))
    info.write_text("Package: busybox\nVersion: 1.37.0-r8\nSource: busybox-1.37.0.tar.bz2\nURL: http://busybox.net/\n@@\n")
    url = "https://busybox.net/downloads/busybox-1.37.0.tar.bz2"
    index.write_text(url + "\n")
    result, = run_report("source", bom, "busybox", "--packageinfo", info, "--archives", index)
    assert result["sources"][0]["url"] == url and result["sources"][0]["revision"] == "1.37.0"
    assert result["projects"] == ["http://busybox.net/"] and result["package_release"] == "1.37.0-r8"
    assert provenance(bom, "busybox", info)[0]["missing_source"]
    refused(provenance, bom, "absent", info, index)
    index.write_text(url + "\n" + url.replace("https:", "http:"))
    refused(provenance, bom, "busybox", info, index)
    index.write_text("file:///not-allowed")
    refused(provenance, bom, "busybox", info, index)
    index.write_text(url)
    info.write_text(info.read_text().replace("1.37.0-r8", "1.36.0-r8"))
    assert provenance(bom, "busybox", info, index)[0]["missing_source"]
    info.write_text(info.read_text().replace("1.36.0", "1.37.0") + info.read_text().replace("1.36.0-r8", "1.37.0-r9"))
    ambiguous, = provenance(bom, "busybox", info, index)
    assert ambiguous["ambiguous_metadata"] and ambiguous["missing_source"]
    package["pedigree"] = {"commits":[{"uid":"abcde", "url":"https://example.org/commit/abcde"}]}
    bom.write_text(json.dumps({"components":[package]}))
    assert provenance(bom, "busybox")[0]["sources"][0]["revision"] == "abcde"
    print("PASS CycloneDX and OpenWrt source links, version mismatch, unavailable and ambiguous metadata")
