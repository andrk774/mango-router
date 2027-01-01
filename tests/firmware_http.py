"""Serve the actual SquashFS panel with its ARM64 uHTTPd in user-mode QEMU."""

import sys
import os
from pathlib import Path
import socket
import subprocess
import tarfile
from tempfile import TemporaryDirectory
import time
from urllib.request import build_opener, ProxyHandler
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root / "tools"))
from panel_pack import packed
ib = Path(os.environ["IB_DIR"])
qemu = os.getenv("QEMU", "qemu-aarch64")
with TemporaryDirectory() as temp:
    sq = Path(temp) / "sq"
    fs = Path(temp) / "target"
    image = Path(os.getenv("MANGO_TEST_IMAGE", root / "out/mango-router-0.1.0-ax3600-sysupgrade.bin"))
    with tarfile.open(image) as archive:
        sq.write_bytes(archive.extractfile("sysupgrade-xiaomi_ax3600/root").read())
    subprocess.run(
        [
            ib / "staging_dir/host/bin/unsquashfs4",
            "-no-progress",
            "-d",
            fs,
            sq,
            "lib",
            "usr",
            "www",
        ],
        check=True,
        # Preserve the image's world-readable static files within a private
        # temporary directory even if the invoking shell uses umask 077.
        umask=0o022,
        stdout=subprocess.DEVNULL,
    )
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        address = "127.0.0.1:" + str(sock.getsockname()[1])
    base = f"http://{address}/mango/"
    server = subprocess.Popen(
        [
            qemu,
            "-L",
            fs,
            fs / "usr/sbin/uhttpd",
            "-f",
            "-D",
            "-p",
            address,
            "-h",
            fs / "www",
        ],
        cwd=fs,
    )
    try:
        opener = build_opener(ProxyHandler({}))
        for i in range(60):
            try:
                response = opener.open(base, timeout=2)
                break
            except OSError:
                if server.poll() is not None or i == 59:
                    raise
                time.sleep(0.05)
        assert response.read() == (root / "web/index.html").read_bytes()
        for src in (root / "web").iterdir():
            with opener.open(base + src.name, timeout=2) as response:
                if src.name == "platform.json" and image.name.endswith("-lite-sysupgrade.bin"):
                    src = root / "build/platform-lite.json"
                assert packed(src) == response.read(), src.name
        with sync_playwright() as pw:
            browser = pw.chromium.launch(
                executable_path=os.getenv("CHROMIUM", "/usr/bin/chromium")
            )
            page = browser.new_page()
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.goto(base)
            page.locator("#login").wait_for(timeout=4000)
            assert "Xiaomi AX3600" in page.locator("h1").inner_text()
            page.goto(base + "?demo=1")
            page.locator(".graph").wait_for(timeout=4000)
            assert not errors, errors
            browser.close()
        print(
            "PASS ARM64 uHTTPd in QEMU, embedded assets, Chromium login page and local demo"
        )
    finally:
        server.terminate()
        server.wait(timeout=5)
