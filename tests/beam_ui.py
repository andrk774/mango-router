"""Browser regression for the BE7000 OpenWrt panel. Every request is intercepted offline."""
import json
import os
import shutil
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
BEAM = ROOT / "beam/web"
SHARED = {"wifi-guard.js", "icons.js", "icon.svg", "latin.woff2", "cyrillic.woff2"}
ORIGIN = "https://router.test"
BASE = ORIGIN + "/mango/"
COOKIE = "a" * 32
AT = int(datetime(2027, 1, 2, 17, 8, 32, tzinfo=timezone.utc).timestamp())
OUT = os.environ.get("BEAM_SCREENSHOTS")
MARKERS = ["root-test-only", "fake-psk-hidden", "station-private", "bot-private", COOKIE]


class Fixture:
    def __init__(self):
        self.board = "xiaomi,be7000"
        self.paused = False
        self.mode = "ready"
        self.fail = False
        self.clients = True
        self.log = []
        self.unexpected = []

    def rpc(self, obj, method, args):
        self.log.append((obj, method))
        if (obj, method) == ("session", "login"):
            assert args["username"] == "root" and args["timeout"] == 600
            return [0, {"ubus_rpc_session": COOKIE}] if args["password"] == MARKERS[0] else [6]
        if (obj, method) == ("session", "destroy"):
            return [0]
        if (obj, method) == ("system", "board"):
            return [0, {"board_name": self.board, "release": {"distribution": "OpenWrt", "version": "25.12.6"}}]
        if (obj, method) == ("system", "info"):
            if self.fail:
                return [4]
            return [0, {"uptime": 192340, "memory": {"total": 1000000, "available": 560000}}]
        if (obj, method) == ("network.interface", "dump"):
            return [0, {"interface": [
                {"interface": "wan", "up": True, "proto": "dhcp"},
                {"interface": "lan", "up": True, "ipv4-address": [{"address": "192.168.1.1", "mask": 24}]},
            ]}]
        if (obj, method) == ("uci", "get"):
            assert args == {"config": "wireless"}
            w = {}
            for i in range(2):
                w["radio" + str(i)] = {".type": "wifi-device", "band": ["2g", "5g"][i]}
                w["ap" + str(i)] = {
                    ".type": "wifi-iface", "device": "radio" + str(i), "mode": "ap",
                    "ssid": "Дом " + ["2,4 ГГц", "5 ГГц"][i] if self.mode != "inject" else "<img src=x>",
                    "encryption": ["sae-mixed", "sae"][i], "key": MARKERS[1], "ieee80211w": str(i + 1),
                }
            return [0, {"values": w}]
        if (obj, method) == ("luci-rpc", "getWirelessDevices"):
            return [0, {"radio" + str(i): {"up": True, "interfaces": [{
                "section": "ap" + str(i), "ifname": "phy" + str(i) + "-ap0", "iwinfo": {"channel": [6, 36][i]},
            }]} for i in range(2)}]
        if obj in ("hostapd.phy0-ap0", "hostapd.phy1-ap0") and method == "get_clients":
            if self.mode == "no-ap":
                return [4]
            faster = "phy1" in obj
            rows = {"02:00:00:00:00:0" + ("1" if faster else "2"): {
                "assoc": True, "authorized": True, "akm": "SAE" if faster else "WPA-PSK",
                "mfp": faster, "key": MARKERS[2],
            }}
            return [0, {"clients": rows if self.clients or faster else {}}]
        if (obj, method) == ("mango_guard", "status"):
            if self.mode == "expired":
                return [6]
            if self.mode == "missing":
                return [4]
            raw = {
                "configured": True, "running": True, "telegram": self.mode != "not-set",
                "paused": self.paused, "alerts": not self.paused, "online": self.mode != "old",
                "token": MARKERS[3], "events": [
                    {"kind": "recovered", "at": AT - 40},
                    {"kind": "weak", "at": AT - 490},
                    {"kind": "drops", "count": 2, "at": AT - 780},
                ],
            }
            if self.mode != "pending":
                raw["last"] = {"id": "guard1", "rssi": -63, "ch": 36, "drops": 2, "uptime": 30204, "at": AT - 15}
            return [0, raw]
        if (obj, method) == ("mango_guard", "alerts"):
            assert args == {"enabled": self.paused}
            if self.mode == "reject":
                return [0, {"ok": False}]
            self.paused = not args["enabled"]
            return [0, {"ok": True}]
        self.unexpected.append((obj, method))
        return [4]

    def serve(self, route):
        req = route.request
        parsed = urlsplit(req.url)
        if parsed.hostname == "router.test":
            if parsed.scheme == "https" and parsed.path == "/ubus" and req.method == "POST":
                call = req.post_data_json
                token, obj, method, args = call["params"]
                assert call["method"] == "call"
                assert token == ("0" * 32 if method == "login" else COOKIE)
                return route.fulfill(json={"jsonrpc": "2.0", "id": call["id"], "result": self.rpc(obj, method, args)})
            if req.method == "GET" and parsed.path.startswith("/mango/"):
                item = parsed.path.removeprefix("/mango/") or "index.html"
                file = (ROOT / "web" if item in SHARED else BEAM) / item
                if "/" not in item and file.is_file():
                    return route.fulfill(path=file)
        self.unexpected.append(req.method)
        route.abort()


def run(browser):
    fix = Fixture()
    errors = []
    page = browser.new_page(offline=True, accept_downloads=True, service_workers="block", timezone_id="Europe/Moscow", color_scheme="light")
    page.set_default_timeout(4000)
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.route("**/*", fix.serve)
    page.clock.install(time=datetime.fromtimestamp(AT, tz=timezone.utc))
    page.clock.pause_at(datetime.fromtimestamp(AT + 1, tz=timezone.utc))
    q = page.locator

    def login(pw=MARKERS[0]):
        q("#password").fill(pw)
        q("#login button").click()

    def refresh():
        page.click("#refresh")
        expect(q("#refresh")).to_be_enabled()

    def show(name):
        page.click(f'nav [data-tab="{name}"]')
        expect(q(f'nav [data-tab="{name}"]')).to_have_attribute("aria-current", "page")

    def privacy():
        result = page.evaluate("JSON.stringify([document.documentElement.outerHTML,localStorage,sessionStorage])")
        assert not any(s in result for s in MARKERS)

    def screenshot(name):
        if OUT:
            path = Path(OUT)
            path.mkdir(exist_ok=True, parents=True)
            page.evaluate("document.fonts.ready")
            page.mouse.move(0, 0)
            page.screenshot(path=path / (name + ".png"), full_page=True)

    page.goto(BASE.replace("https:", "http:"))
    expect(q("#password")).to_be_disabled()
    expect(q("#loginError")).to_contain_text("HTTPS")
    assert not fix.log
    page.goto(BASE)
    login("not-valid")
    expect(q("#loginError")).to_contain_text("пароль")
    fix.board = "xiaomi,ax3600"
    login()
    expect(q("#loginError")).to_contain_text("BE7000")
    assert all(obj in ("session", "system") for obj, _ in fix.log)
    fix.board = "xiaomi,be7000"
    login()
    expect(q("#panel")).to_be_visible()
    expect(q("#cards")).to_contain_text("WAN подключён")
    expect(q("#cards")).to_contain_text("44 %")
    expect(q("#cards")).to_contain_text("192.168.1.1/24")
    expect(q("#cards")).to_contain_text("В сети")
    for width in (1340, 393, 320, 768, 970):
        page.set_viewport_size({"width": width, "height": 870})
        for section in ("overview", "wifi", "sensor", "logs"):
            show(section)
            assert page.evaluate("document.documentElement.scrollWidth<=innerWidth"), (section, width)
            if width in (1340, 393):
                screenshot(section + str(width))
            if section == "wifi":
                expect(q("#cards")).to_contain_text("PMF включена")
                expect(q("#cards")).to_contain_text("PMF выключена")
                expect(q("#cards")).to_contain_text("WPA3 · SAE")
            if section == "sensor":
                expect(q("#cards")).to_contain_text("-63 дБм")
                expect(q("#cards")).to_contain_text("Сигнал восстановлен")
            privacy()
    assert not fix.paused and ("mango_guard", "alerts") not in fix.log
    page.click("#theme")
    fix.clients = False
    page.clock.fast_forward(30000)
    expect(q("#cards")).to_contain_text("Отключились · 1")
    with page.expect_download() as dl:
        q("#export").click()
    data = dl.value.path().read_text(encoding="utf-8")
    assert not any(marker in data for marker in MARKERS + ["02:00:", "guard1", "192.168.", "Дом"])
    rows = json.loads(data)["events"]
    assert len(rows) == 1 and rows[0]["kind"] == "lost"
    q("#clear").click()
    expect(q("#export")).to_be_disabled()
    show("sensor")
    q("#alerts").click()
    expect(q("#alerts")).to_contain_text("Возобновить")
    assert fix.paused
    q("#alerts").click()
    expect(q("#alerts")).to_contain_text("Поставить на паузу")
    assert not fix.paused
    fix.mode = "reject"
    q("#alerts").click()
    expect(q("#notice")).to_contain_text("Не удалось")
    assert not fix.paused
    for mode, word in [("missing", "Нет ответа"), ("pending", "Ждём отчёт"), ("not-set", "Не настроены"), ("old", "Нет связи")]:
        fix.mode = mode
        refresh()
        expect(q("#cards")).to_contain_text(word)
        if mode in ("not-set", "missing"):
            assert not q("#alerts").count()
    assert fix.log.count(("mango_guard", "alerts")) == 3
    fix.fail = True
    refresh()
    expect(q("#cards")).to_contain_text("устарели")
    assert not q("#alerts").count()
    fix.fail = False
    fix.mode = "inject"
    refresh()
    show("wifi")
    expect(q("#cards")).to_contain_text("<img src=x>")
    assert not q("#cards img").count()
    fix.mode = "no-ap"
    refresh()
    expect(q("#cards")).to_contain_text("Сравнение подключений приостановлено")
    privacy()
    q("#logout").click()
    expect(q("#login")).to_be_visible()
    expect(q("#cards")).to_be_empty()
    assert fix.log[-1] == ("session", "destroy")
    fix.mode = "ready"
    login()
    expect(q("#panel")).to_be_visible()
    show("logs")
    expect(q("#export")).to_be_disabled()
    fix.mode = "expired"
    page.click("#refresh")
    expect(q("#login")).to_be_visible()
    expect(q("#loginError")).to_contain_text("Войдите заново")
    privacy()
    assert not errors, errors
    assert not fix.unexpected, fix.unexpected
    page.close()
    print("PASS BE7000 panel, 5 widths × 4 sections, HTTPS, board, session, privacy, stale sensor, alerts and journal")


if __name__ == "__main__":
    with sync_playwright() as tool:
        browser = tool.chromium.launch(executable_path=os.getenv("CHROMIUM") or shutil.which("chromium"))
        run(browser)
        browser.close()
