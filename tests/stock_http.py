"""Smoke-test the shipped binary using a synthetic Xiaomi filesystem under QEMU."""

import os
import pty
import re
import socket
import subprocess
import time
from pathlib import Path
from tempfile import TemporaryDirectory
from playwright.sync_api import sync_playwright

binary = Path(os.getenv("MANGO_STOCK_BINARY", Path(__file__).resolve().parents[1] / "out/mango-be7000"))
qemu = os.getenv("QEMU", "qemu-aarch64")
with TemporaryDirectory() as tmp:
    fs = Path(tmp)
    for name, value in {
        "etc/config/xiaoqiang": "option HARDWARE 'RC06'\noption ROM '1.1.22'\n",
        "proc/xiaoqiang/model": "RC06",
        "proc/uptime": "9000.22 1911.2",
        "proc/loadavg": "0.22 0.10 0.12 1/121 664",
        "proc/meminfo": "MemTotal: 1000 kB\nMemAvailable: 400 kB",
        "proc/net/route": "Iface Destination Gateway Flags RefCnt Use Metric Mask\nwan0 00000000 01234567 0003 0 0 20 00000000",
        "proc/net/dev": "Inter-| Receive | Transmit\nwan0: 392 0 0 0 0 0 0 0 492 0 0 0 0 0 0 0",
        "tmp/dhcp.leases": "0 02:aa:bb:cc:00:01 192.168.1.2 Test-PC *\n",
    }.items():
        file = fs / name
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(value)
    cmd = [qemu, "-L", fs, binary]
    subprocess.run([*cmd, "check"], check=True, timeout=10)
    with socket.socket() as test:
        test.bind(("127.0.0.1", 8787))
    master, slave = pty.openpty()
    server = subprocess.Popen([*cmd, "serve"], stdout=slave, text=True)
    os.close(slave)
    terminal = os.fdopen(master)
    try:
        for _ in range(3):
            line = terminal.readline()
        token = line.strip().split()[-1]
        assert re.fullmatch("[0-9a-f]{48}", token)
        time.sleep(0.25)
        assert server.poll() is None
        with sync_playwright() as pw:
            browser = pw.chromium.launch(
                executable_path=os.getenv("CHROMIUM", "/usr/bin/chromium")
            )
            page = browser.new_page()
            page.set_default_timeout(5000)
            page.goto("http://127.0.0.1:8787/")
            page.fill("[name=secret]", token)
            page.click("#login button")
            page.locator(".graph").wait_for()
            assert page.locator(".device b").inner_text() == "Test-PC"
            assert "60 %" in page.locator(".meters").inner_text()
            assert page.locator(".network").count() == 0
            assert page.locator('[data-action="logout"]').count() == 1
            page.click('[data-action="logout"]')
            page.locator("#login").wait_for()
            browser.close()
    finally:
        terminal.close()
        server.terminate()
        server.wait(timeout=5)
    (fs / "proc/xiaoqiang/model").write_text("R3600")
    bad = subprocess.run([*cmd, "serve"], capture_output=True, timeout=5)
    assert bad.returncode == 1 and "Проверка не пройдена" in bad.stderr.decode()
    print(
        "PASS ARM64 BE7000 fixture, local token, actual HTTP service and browser, wrong hardware refused"
    )
