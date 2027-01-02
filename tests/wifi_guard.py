"""Run after tools/demo.py. No live router, network, accounts or passwords."""
import json
import os
from pathlib import Path
import re
import shutil
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]
ORIGIN = "https://router.test"
DEMO = ROOT / "out/Mango-Router-Demo.html"
SSID = "Private-home<img>"
MAC = "02:AA:BB:CC:DD:EE"
CANARIES = ("fixture-root-only", "fixture-psk-only", "fixture-station-only", "fixture-guest-only", "fixture-pin-only")
IDENTIFIERS = re.compile(
    r"(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}|(?:\d+\.){3}\d+|Mango Home|"
    r"MacBook|iPhone|Samsung TV|iPad Air|PlayStation|Pixel 9|Mi Speaker|Lenovo Laptop",
    re.I,
)


def click(page, name):
    page.locator(f'[data-action="{name}"]:visible').first.click()


def fits(page):
    assert page.evaluate("""() => {
        const el = document.getElementById("modal");
        return el.scrollWidth <= el.clientWidth + 1 &&
            document.documentElement.scrollWidth <= innerWidth + 1;
    }""")


def demo(browser, errors):
    page = browser.new_page(offline=True, service_workers="block", accept_downloads=True)
    page.set_default_timeout(5000)
    page.on("pageerror", lambda e: errors.append(str(e)))

    def local(route):
        if route.request.url == ORIGIN + "/":
            return route.fulfill(path=DEMO, content_type="text/html; charset=utf-8")
        errors.append("Unexpected request from the standalone demo")
        route.abort()

    page.route("**/*", local)
    page.goto(ORIGIN + "/")
    modal = page.locator("#modal")
    click(page, "wifi")
    # A fast WAN poll must not erase a previous full Wi-Fi reading.
    page.evaluate("async () => { await refresh(false, true) }")
    expect(page.locator("[data-action=wifiGuard]").locator("..")).not_to_contain_text("Нет свежих данных")
    for width in (1280, 320):
        page.set_viewport_size({"width": width, "height": 750})
        if width == 320:
            click(page, "theme")
        click(page, "wifiGuard")
        expect(modal).to_be_visible()
        expect(modal.locator("[data-action=guardNet]")).to_contain_text("Защита")
        for word in ("PMF", "WPA3", "Mango Home"):
            expect(modal).to_contain_text(word)
        fits(page)
        click(page, "guardGuest")
        for word in ("Гости A", "Гости B", "PMF", re.compile("изоляц", re.I)):
            expect(modal).to_contain_text(word)
        fits(page)
        click(page, "guardLog")
        expect(modal).to_contain_text("Отключились")
        expect(modal).to_contain_text("Вернулись")
        expect(modal).not_to_contain_text("Состав точек изменился")
        fits(page)
        if width == 320:
            with page.expect_download() as download:
                click(page, "guardExport")
            report = json.loads(download.value.path().read_text(encoding="utf-8"))
            events = report["events"] if isinstance(report, dict) else report
            assert isinstance(events, list) and events
            assert not IDENTIFIERS.search(json.dumps(report, ensure_ascii=False))
            click(page, "guardClear")
            click(page, "guardNet")
            click(page, "guardLog")
            if modal.locator("[data-action=guardExport]:enabled").count():
                expect(modal).to_contain_text(re.compile(r"пуст|нет (?:запис|событ|отключ)|\b0 (?:запис|событ|отключ)", re.I))
        click(page, "close")

    click(page, "be")
    page.wait_for_function("stock && !busy")
    click(page, "wifi")
    expect(page.locator("[data-action=wifiGuard]:enabled:visible")).to_have_count(0)
    page.close()


class Router:
    """Read-only allowlist. A call outside the fixture fails even if the UI catches it."""

    def __init__(self):
        self.round = 0
        self.calls = []
        self.unexpected = []

    def rpc(self, obj, method, args):
        self.calls.append((obj, method))
        if (obj, method) == ("session", "login"):
            assert args["password"] == CANARIES[0]
            self.round += 1
            return [0, {"ubus_rpc_session": f"{self.round:032x}"}]
        if (obj, method) == ("session", "destroy"):
            return [0]
        if (obj, method) == ("uci", "get"):
            values = {
                "radio0": {".type": "wifi-device", "band": "2g"},
                "home": {
                    ".type": "wifi-iface", "mode": "ap", "network": "lan",
                    "device": "radio0", "key": CANARIES[1], "ieee80211w": "1", "wps_pin": "fixture-pin-only",
                    "ssid": SSID if self.round == 1 else "New-home", "encryption": "sae-mixed",
                },
                "mguest_ap": {
                    ".type": "wifi-iface", "mode": "ap", "network": "mguest",
                    "device": "radio0", "ifname": "mgstay", "ssid": "Guest-test",
                    "key": CANARIES[3], "isolate": "0", "encryption": "psk2",
                },
            }
            return [0, {"values": values if args["config"] == "wireless" else {}}]
        if obj in ("hostapd.phy0-ap0", "hostapd.mgstay") and method == "get_clients":
            if self.round > 1:
                return [4]  # Optional station counters unavailable.
            return [0, {"clients": {MAC.lower(): {
                "assoc": True, "authorized": True, "mfp": True, "key": CANARIES[2],
            }}}]
        values = {
            ("system", "board"): {
                "board_name": "xiaomi,ax3600", "model": "Xiaomi AX3600",
                "release": {"distribution": "OpenWrt", "version": "25.12.7"},
            },
            ("system", "info"): {"uptime": 3600, "load": [0], "memory": {"total": 512, "free": 256}},
            ("network.interface", "dump"): {"interface": []},
            ("luci-rpc", "getWirelessDevices"): {"radio0": {"up": True, "interfaces": [
                {"section": "home", "ifname": "phy0-ap0"},
                {"section": "mguest_ap", "ifname": "mgstay"},
            ]}},
            ("luci-rpc", "getDHCPLeases"): {"dhcp_leases": [
                {"macaddr": MAC, "hostname": "Private-phone", "ipaddr": "192.0.2.5"},
            ]},
            ("mango", "telemetry"): {"neighbors": []},
            ("mango", "stay"): {"problem": "setup"},
        }
        if (obj, method) not in values:
            self.unexpected.append((obj, method))
            return [4]
        return [0, values[obj, method]]

    def serve(self, route):
        req = route.request
        path = urlsplit(req.url).path
        if req.url.startswith(ORIGIN + "/"):
            if path == "/ubus" and req.method == "POST":
                data = req.post_data_json
                token, obj, method, args = data["params"]
                assert token == ("0" * 32 if method == "login" else f"{self.round:032x}")
                return route.fulfill(json={
                    "jsonrpc": "2.0", "id": data["id"], "result": self.rpc(obj, method, args)
                })
            if req.method == "GET" and path.startswith("/mango/"):
                name = path.removeprefix("/mango/") or "index.html"
                file = ROOT / "web" / name
                if "/" not in name and file.is_file():
                    return route.fulfill(path=file)
        self.unexpected.append(("request", req.method))
        route.abort()


def no_secrets(page):
    snapshot = page.evaluate("""() => JSON.stringify([
        state, localStorage, sessionStorage, document.documentElement.outerHTML
    ])""")
    assert not any(marker in snapshot for marker in CANARIES)


def openwrt(browser, errors):
    router = Router()
    page = browser.new_page(offline=True, service_workers="block")
    page.set_default_timeout(5000)
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.route("**/*", router.serve)
    page.goto(ORIGIN + "/mango/")
    modal = page.locator("#modal")
    for attempt in (1, 2):
        router.calls.clear()
        page.fill("input[name=secret]", CANARIES[0])
        page.click("#login button")
        click(page, "wifi")
        click(page, "wifiGuard")
        expect(modal).to_contain_text("PMF")
        expect(modal).to_contain_text(SSID if attempt == 1 else "New-home")
        assert ("hostapd.phy0-ap0", "get_clients") in router.calls
        expect(modal.locator("img")).to_have_count(0)
        if attempt == 1:
            expect(modal).to_contain_text("WPS")
            expect(modal).to_contain_text("Private-phone")
            expect(modal).to_contain_text("Включена")
            expect(modal).not_to_contain_text("Подтверждён · SAE")
            click(page, "guardRefresh")
            expect(modal.locator("[data-action=guardRefresh]")).to_be_enabled()
            click(page, "guardGuest")
            expect(modal).to_contain_text("Проверить")
            click(page, "guardNet")
        if attempt == 2:
            expect(modal).not_to_contain_text(SSID)
            expect(modal).to_contain_text(re.compile("недоступ|неизвест|нет данных|не удалось", re.I))
        no_secrets(page)
        for tab in ("guardGuest", "guardLog"):
            click(page, tab)
            no_secrets(page)
        click(page, "close")
        click(page, "logout")
        expect(page.locator("#login")).to_be_visible()
        assert ("session", "destroy") in router.calls
        assert not router.unexpected, router.unexpected
        assert SSID not in page.locator("body").inner_text()
        no_secrets(page)
    page.close()


if __name__ == "__main__":
    with sync_playwright() as tool:
        browser = tool.chromium.launch(executable_path=os.getenv("CHROMIUM") or shutil.which("chromium"))
        errors = []
        demo(browser, errors)
        openwrt(browser, errors)
        assert not errors, errors
        browser.close()
        print("PASS Wi-Fi guard, mobile and desktop, guest isolation, anonymous log, BE and read-only AX re-login")
