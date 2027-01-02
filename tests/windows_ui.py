"""Use a Go test wizard with synthetic data. Never contact a real LAN."""
from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright, expect
import os
import tempfile

url = os.environ["WIZARD_URL"]
assert urlparse(url).hostname == "127.0.0.1"
root = Path(__file__).resolve().parents[1]
images = os.environ.get("MANGO_WINDOWS_IMAGES")

with sync_playwright() as p, tempfile.TemporaryDirectory() as tmp:
    browser = p.chromium.launch(executable_path=os.getenv("CHROMIUM"))
    ctx = browser.new_context(viewport={"width": 1270, "height": 970})
    errors = []
    ctx.on("page", lambda page: page.on("pageerror", lambda err: errors.append(str(err))))
    external = []

    def internal_only(route):
        if urlparse(route.request.url).netloc == urlparse(url).netloc:
            route.continue_()
        else:
            external.append(urlparse(route.request.url).netloc)
            route.abort()

    ctx.route("**/*", internal_only)
    page = ctx.new_page()
    page.set_default_timeout(6000)
    el = lambda name: page.locator("#" + name)
    page.goto(url)
    expect(el("rom")).to_have_text("1.1.41")
    expect(el("device")).to_contain_text("RC06")
    expect(el("firmware")).to_contain_text("1.1.41")
    assert not urlparse(page.url).fragment
    for width in (375, 819, 824, 1270):
        page.set_viewport_size({"width": width, "height": 970})
        page.evaluate("document.fonts.ready")
        assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")
        if images:
            page.screenshot(path=images + "/wizard-" + str(width) + ".png", full_page=True)
    el("watch").click()
    expect(el("health")).to_contain_text("1 из 1")
    el("watch").click()
    with page.expect_download() as download:
        el("save").click()
    report = Path(download.value.path()).read_text(encoding="utf-8-sig")
    assert "1.1.41" in report and "192.168." not in report
    page.locator("summary").click()
    el("image").set_input_files({"name":"unknown.bin", "mimeType":"application/octet-stream","buffer":b"abc"})
    expect(el("match")).to_contain_text("не соответствует")
    bad = Path(tmp)/"damaged.ubi"
    with bad.open("wb") as f:
        f.truncate(31981568)
    el("image").set_input_files(bad)
    expect(el("match")).to_contain_text("не совпал")
    count = 0
    for file in ["Mango-Router-BE7000-sysupgrade.bin", "Mango-Router-BE7000-squashfs-factory.ubi"]:
        path = root / "out" / file
        if os.getenv("MANGO_REFERENCE_CHECK") == "1":
            el("image").set_input_files(path)
            expect(el("match")).to_contain_text("Совпадение с эталоном")
            count += 1
    el("user").fill("admin;invalid")
    el("run").click()
    expect(el("notice")).to_contain_text("имя")
    el("user").fill("admin")
    el("run").click()
    expect(el("connected")).to_be_visible()
    with ctx.expect_page() as panel:
        el("open").click()
    live = panel.value
    expect(live.locator("h1")).to_have_text("Обзор сети", timeout=6000)
    assert not urlparse(live.url).fragment
    live.get_by_text("Устройства", exact=True).first.click()
    expect(live.locator("body")).to_contain_text("Test-PC")
    live.close()
    el("stop").click()
    expect(el("module")).to_be_visible()
    page.route("**/api/networks",lambda r:r.fulfill(json={"gateways":["10.0.0.1","192.168.31.1"]}))
    el("retry").click()
    expect(el("gateway")).to_be_visible()
    expect(el("module")).to_be_hidden()
    el("gateway").select_option("192.168.31.1")
    expect(el("module")).to_be_visible()
    page.route("**/api/detect",lambda r:r.fulfill(json={"state":"different","message":"Другая модель"}))
    el("gateway").select_option("10.0.0.1")
    expect(el("module")).to_be_hidden()
    page.route("**/api/networks",lambda r:r.fulfill(json={"gateways":[]}))
    el("retry").click()
    expect(el("info")).to_contain_text("Нет подходящего шлюза")
    el("quit").click()
    expect(page.locator("h1")).to_contain_text("Сеанс завершён")
    assert not errors and not external, (errors,external)
    browser.close()
    print("PASS wizard, local monitoring, reports, files, SSH simulation, stock dashboard, stop, multiple networks, offline, exit. Reference files:",count)
