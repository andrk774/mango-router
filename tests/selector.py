from hashlib import sha256
from pathlib import Path
from playwright.sync_api import sync_playwright
import json
import tempfile
import sys
import os
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from selector import build, IMAGE, NAMES

with tempfile.TemporaryDirectory() as tmp:
    folder = Path(tmp)
    for i, filename in enumerate(NAMES):
        items = (
            {"BE7000.md": b"", "mango-be7000": b"demo"}
            if i
            else {
                "ax3600.manifest": b"kernel - 6.12.122~abc-r1\nbase-files - 1",
                "AX3600.md": (Path(__file__).resolve().parents[1]/"docs/AX3600.md").read_bytes(),
                IMAGE: b"fixture",
                "ax3600-verification.txt": sha256(b"fixture").hexdigest().encode(),
                "ax3600-metadata.json": json.dumps(
                    {
                        "version": {"board": "xiaomi_ax3600", "version": "25.12.7"},
                        "supported_devices": ["xiaomi,ax3600"],
                    }
                ).encode(),
            }
        )
        if not i:
            meta=json.loads(items["ax3600-metadata.json"])
            meta["mango_bundle"]={"version":"0.1.0 Preview","board":"xiaomi_ax3600","profile":"ax3600",
                "image":sha256(items[IMAGE]).hexdigest(),
                "guide":sha256(items["AX3600.md"]).hexdigest(),
                "manifest":sha256(items["ax3600.manifest"]).hexdigest()}
            items["ax3600-metadata.json"]=json.dumps(meta).encode()
            original=items.copy()
        with ZipFile(folder / filename, "w") as z:
            for name, raw in items.items():
                z.writestr(name, raw)
            z.writestr(
                "SHA256SUMS",
                "".join(
                    sha256(v).hexdigest() + "  " + k + "\n" for k, v in items.items()
                ),
            )
    build(folder)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(
            executable_path=os.getenv("CHROMIUM")
            or ("/usr/bin/chromium" if Path("/usr/bin/chromium").exists() else None)
        )
        page = browser.new_page()
        page.set_content((folder / "choose.html").read_text())
        for opt in ["0", "stock", "1", "other", ""]:
            page.select_option("#device", opt)
            if opt in ["0", "1"]:
                assert page.locator("a").count() == 1
                assert page.locator("a").get_attribute("href") == NAMES[int(opt)]
                assert ("sysupgrade" in page.locator("#choice").inner_text()) == (
                    opt == "0"
                )
                if opt == "0":
                    assert "6.12.122" in page.inner_text("#choice")
                    page.fill("#installed", "base-files - 1\nnew-package - 2")
                    assert page.inner_text("#missing").endswith("· new-package")
                else:
                    assert not page.locator("#installed").count()
            else:
                assert not page.locator("a").count()
        browser.close()
    for part in ("AX3600.md", "ax3600.manifest", IMAGE):
        wrong=original.copy()
        wrong[part]+=b"stale"
        with ZipFile(folder/NAMES[0],"w") as z:
            for k,v in wrong.items(): z.writestr(k,v)
            z.writestr("SHA256SUMS","".join(sha256(v).hexdigest()+"  "+k+"\n" for k,v in wrong.items()))
        try:
            build(folder)
        except ValueError as error:
            assert "Incompatible" in str(error)
        else:
            raise AssertionError(part)
    with ZipFile(folder / NAMES[0], "w") as z:
        for k,v in original.items(): z.writestr(k,v)
        z.writestr("SHA256SUMS","".join(sha256(v).hexdigest()+"  "+k+"\n" for k,v in original.items()))
    with ZipFile(folder / NAMES[1], "a") as z:
        z.writestr(IMAGE, b"bad")
    try:
        build(folder)
    except ValueError:
        print("PASS isolated model chooser, stock stop, modified ZIP")
    else:
        raise AssertionError("mixed package")
