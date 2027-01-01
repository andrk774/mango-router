"""Browser checks. All router responses in this file are test fixtures."""

import json
import mimetypes
import os
from datetime import UTC, datetime, timedelta
from pathlib import Path
from urllib.parse import urlparse

from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[1]
web = root / "web"
origin = "https://router.test"
sid = "a" * 32
mac = "02:AA:BB:CC:DD:EE"
secret = "synthetic password"
wifi = {
    "radio0": {".type": "wifi-device", "band": "2g", "disabled": "1"},
    "default_radio0": {
        ".type": "wifi-iface",
        "device": "radio0",
        "mode": "ap",
        "ssid": "OpenWrt",
        "encryption": "none",
        "key": "never-render",
    },
}


class Fixture:
    def __init__(self):
        self.calls = []
        self.expired = False
        self.wrong = self.stock = self.conflict = self.broken = False

    def rpc(self, obj, method, args):
        if obj == "session":
            if method == "login":
                assert args["username"] == "root"
                if args["password"] != secret:
                    return [6]
                return [0, {"ubus_rpc_session": sid}]
            assert method == "destroy"
            return [0]
        if obj == "system":
            if method == "board":
                return [
                    0,
                    {
                        "board_name": "other" if self.wrong else "xiaomi,ax3600",
                        "model": "Xiaomi AX3600",
                        "release": {"distribution": "OpenWrt", "version": "25.12.7"},
                    },
                ]
            assert method == "info"
            return [
                0,
                {
                    "uptime": 40000,
                    "load": [32768],
                    "memory": {"total": 1024, "available": 256},
                },
            ]
        if obj == "network.interface":
            return [
                0,
                {
                    "interface": [
                        {
                            "interface": "wan",
                            "l3_device": "eth1",
                            "up": True,
                            "proto": "dhcp",
                            "ipv4-address": [{"address": "192.0.2.15"}],
                        }
                    ]
                },
            ]
        if obj == "network.device":
            assert args["name"] == "eth1"
            return [0, {"statistics": {"rx_bytes": 1234567890, "tx_bytes": 43210}}]
        if obj == "luci-rpc" and method == "getWirelessDevices":
            return [0, {"radio0": {"up": False,"interfaces":[{"section":"default_radio0","ifname":"phy0-ap0"}]}}]
        if obj == "hostapd.phy0-ap0" and method == "get_clients":
            return [0, {"clients":{mac.lower():{"assoc":True},"F0:34:44:55:66:77":{"assoc":False}}}]
        if obj == "luci-rpc":
            return [
                0,
                {
                    "dhcp_leases": [
                        {
                            "hostname": '<img onerror="alert(1)">',
                            "ipaddr": "192.168.1.4",
                            "macaddr": mac,
                        }
                    ]
                },
            ]
        if obj == "mango":
            if method == "telemetry":
                return [0, {"neighbors": [{"ip": "192.168.1.4", "mac": mac.upper()}]}]
            if method == "probe":
                return [0, {"route": True, "gateway": False}]
            assert method == "stay"
            return [0, {"problem": "setup"}]
        assert obj == "uci"
        if method == "get":
            return [0, {"values": wifi if args["config"] == "wireless" else {}}]
        if method == "changes":
            return [0, {"changes": {"system": [["set"]]} if self.conflict else {}}]
        if method == "apply":
            assert args == {"rollback": True, "timeout": 90}
        if method == "set" and self.broken:
            return [2]
        assert method in ("apply", "rollback", "confirm", "revert", "set", "add")
        return [0]

    def serve(self, route):
        req = route.request
        path = urlparse(req.url).path
        assert req.url.startswith(origin + "/")
        if path == "/ubus":
            assert not self.stock and req.method == "POST"
            payload = req.post_data_json
            token, obj, method, args = payload["params"]
            assert token == ("0" * 32 if method == "login" else sid)
            self.calls.append((obj, method, args))
            response = {
                "id": payload["id"],
                "jsonrpc": "2.0",
                "result": self.rpc(obj, method, args),
            }
            return route.fulfill(json=response)
        if self.stock and path == "/api/status":
            if self.expired:
                return route.fulfill(status=401)
            assert req.headers.get("authorization") == "Bearer " + secret
            return route.fulfill(
                json={
                    "model": "Xiaomi BE7000",
                    "uptime": 1,
                    "load": 0.6,
                    "ramTotal": 100,
                    "ramUsed": 50,
                    "wan": {},
                    "devices": None,
                    "os": "Xiaomi 1.0.0",
                }
            )
        if self.stock and path == "/platform.json":
            return route.fulfill(
                json={"platform": "stock", "model": "Xiaomi BE7000", "version": "test"}
            )
        if path == "/demo":
            return route.fulfill(
                path=root / "out/Mango-Router-Demo.html",
                content_type="text/html; charset=utf-8",
            )
        name = path.removeprefix("/mango/").lstrip("/") or "index.html"
        if not (web / name).is_file():
            return route.fulfill(status=404)
        return route.fulfill(
            path=web / name,
            content_type=mimetypes.guess_type(name)[0] or "application/octet-stream",
        )


def wait_for_rpc(tab):
    for _ in range(100):
        if tab.evaluate("!busy && !pending"):
            return
        tab.wait_for_timeout(50)
    raise AssertionError("RPC timeout")


def check_observers(browser, count):
    """Independent visible browser sessions. Advance timers without sleeping."""
    start = datetime(2026, 12, 1, 11, tzinfo=UTC)
    sessions, errors = [], []
    try:
        for _ in range(count):
            tab = browser.new_page(service_workers="block")
            fix = Fixture()
            sessions.append((tab, fix))
            tab.on("pageerror", lambda e: errors.append(str(e)))
            tab.route("**/*", fix.serve)
            tab.clock.install(time=start)
            tab.clock.pause_at(start + timedelta(minutes=1))
            tab.goto(origin + "/mango/")
            tab.locator("#login").wait_for()
            tab.fill("input[name=secret]", secret)
            tab.evaluate("document.querySelector('#login').requestSubmit()")
            tab.locator(".graph").first.wait_for()
            wait_for_rpc(tab)
            assert not tab.evaluate("document.hidden")
            assert sum(m == "login" for _, m, _ in fix.calls) == 1
        for tab, fix in sessions:
            fix.calls.clear()
            tab.clock.fast_forward(5000)
            wait_for_rpc(tab)
            assert sorted((obj, m) for obj, m, _ in fix.calls) == [
                ("network.device", "status"), ("network.interface", "dump"), ("system", "info")
            ], fix.calls
            fix.calls.clear()
            tab.clock.fast_forward(605000)
            tab.locator("#login").wait_for()
            tab.clock.fast_forward(30000)
            assert [(obj, m) for obj, m, _ in fix.calls] == [("session", "destroy")]
        assert not errors, errors
        print("PASS independent observers, 5s polling and idle timeout", count)
    finally:
        for tab, _ in sessions:
            tab.close()


with sync_playwright() as pw:
    browser = pw.chromium.launch(
        executable_path=os.getenv("CHROMIUM") or ("/usr/bin/chromium" if Path("/usr/bin/chromium").exists() else None)
    )
    page = browser.new_page(service_workers="block", accept_downloads=True)
    page.set_default_timeout(3500)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    fix = Fixture()
    page.route("**/*", fix.serve)

    def action(name):
        page.locator(f'[data-action="{name}"]').first.click()

    def visible(selector):
        return page.locator(selector).first.wait_for(state="visible")

    def login(pw=secret):
        page.fill("input[name=secret]", pw)
        page.click("#login button")

    def check_overflow():
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), (
            page.viewport_size,
            page.locator("h1").first.inner_text(),
        )

    def settled():
        wait_for_rpc(page)

    def edit():
        action("edit")
        page.fill("[name=ssid]", "Дом")
        page.check("[name=enabled]")
        page.fill("[name=key]", "12345678")
        page.click("#edit button")

    page.goto(origin + "/demo")
    visible(".graph")
    for width in [320, 360, 390, 768, 790, 941, 1024, 1440]:
        page.set_viewport_size({"width": width, "height": 880})
        for section in ["clients", "wifi", "net", "system", "home"]:
            action(section)
            check_overflow()
    page.set_viewport_size({"width": 320, "height": 700})
    action("freeze")
    action("units")
    assert "МБ/с" in page.locator(".rates").inner_text()
    action("history")
    visible("table td")
    action("close")
    action("units")
    action("freeze")
    action("traffic")
    assert "покрытие 100" in page.inner_text("#analysis")
    page.fill("#trafficTools [name=top]","1")
    page.click("#trafficTools button")
    assert "выше шкалы" in page.inner_text(".graph")
    assert page.evaluate("""() => {
        const a=summarize([{t:1000,r:[8,2],duration:1000},{t:2000,r:null},{t:3000,r:[16,6],duration:1000}],500,3000);
        return a.coverage===0.6 && a.mb[0]===2.5 && a.avg[0]===20/1.5;
    }""")
    action("edit")
    assert "MacBook Pro" in page.locator("#affected").inner_text()
    assert "iPhone" not in page.locator("#affected").inner_text()
    page.fill("[name=ssid]", " А🐈")
    assert "7 из 32 байт" in page.locator("#countSsid").inner_text()
    assert "пробелы" in page.locator("#countSsid").inner_text()
    action("close")
    action("clients")
    page.fill("#search", "0b01")
    assert page.locator(".client").count() == 1
    action("details")
    page.fill("#household [name=nickname]", "<img> Телефон")
    page.fill("#household [name=room]","Кухня")
    page.check("#household [name=pinClient]")
    page.select_option("#household [name=linked]","02:AC:F1:29:0B:00")
    page.click("#household button")
    assert "Кухня" in page.inner_text(".clients")
    assert page.locator(".pair img").count()==0
    assert page.evaluate("household.notes.get('02:AC:F1:29:0B:00').linked.endsWith(':01')")
    action("refresh")
    visible(".pair")
    assert "<img> Телефон" in page.locator("#speedCompare").inner_text()
    page.fill("#search","")
    action("unseen")
    assert not page.locator(".client").count()
    action("unseen")
    action("net")
    action("incident")
    check_overflow()
    with page.expect_download() as incident:
        page.click("#incident button")
    raw=incident.value.path().read_text()
    assert raw==page.text_content("#incidentFile")
    assert "MacBook" not in raw and "192.168" not in raw
    example=json.loads(raw)
    assert example["events"] and example["rates"]
    example["events"][0]["ms"]=-1
    page.set_input_files("#compareWan",{"name": "incident.json", "mimeType": "application/json", "buffer": json.dumps(example).encode()})
    page.wait_for_selector('#readWan:has-text("Отклонено записей · 1")')
    action("close")
    action("report")
    check_overflow()
    with page.expect_download() as saved:
        page.click("#saveReport")
    assert saved.value.suggested_filename == "router-report.json"
    body = json.loads(saved.value.path().read_text())
    if os.environ.get("ROUTER_TEST_REPORT"):
        Path(os.environ["ROUTER_TEST_REPORT"]).write_text(json.dumps(body))
    assert body == json.loads(page.locator("#modal pre").inner_text())
    assert body.keys() == {"model","wan","client_count","uptime_minutes","schema","memory_percent"}
    assert body["schema"] == "mango-router-report-v1" and body["client_count"] == 8
    assert page.evaluate("supportReport({ramTotal:0,ssid:'secret'}, true)") == {
        "schema":"mango-router-report-v1","model":"BE7000","wan":"unknown",
        "uptime_minutes":None,"memory_percent":None,"client_count":None}
    action("close")
    action("wall")
    visible("main.wall time")
    assert "Резерв" in page.locator(".wall").inner_text() and not page.locator("[data-device]").count()
    action("wall")
    page.keyboard.press("Alt+Shift+L")
    assert not page.locator("[name=consent]").is_checked()
    page.click("#diagnose button")
    assert "Не запрашивался" in page.locator("#probeResult").inner_text()
    action("close")
    action("probe")
    page.check("[name=consent]")
    page.click("#diagnose button")
    assert "250,3 ₽" in page.locator("#probeResult").inner_text()
    check_overflow()
    action("close")
    # Closing the dialog during a snapshot must cancel the opt-in read.
    action("probe")
    page.check("[name=consent]")
    page.evaluate("""() => {
        window.probeCount = 0;
        backend.local = (...args) => {
            probeCount++;
            return Demo.prototype.local.call(backend, ...args);
        };
        backend.snapshot = () => new Promise(resolve => window.finishSnapshot = resolve);
    }""")
    page.click("#diagnose button")
    visible("#localWait")
    action("close")
    page.evaluate("""() => {
        finishSnapshot({wan: {up:true}});
        delete backend.snapshot;
    }""")
    assert page.evaluate("probeCount") == 0
    page.evaluate("delete backend.local")
    for sample in ["{observed:Math.floor(Date.now()/1000)+60,kopecks:300}",
                   "{observed:Math.floor(Date.now()/1000),kopecks:1e12+1}"]:
        action("probe")
        page.check("[name=consent]")
        page.evaluate("backend.local = async () => ({balance:" + sample + "})")
        page.click("#diagnose button")
        assert "Неизвестен" in page.locator("#probeResult").inner_text()
        action("close")
        page.evaluate("delete backend.local")
    print("PASS cancelled consent, future and invalid billing samples")
    action("wifi")
    action("stay")
    assert page.evaluate("""() => {
      const z="Europe/Berlin",d=Date.parse("2026-03-28T12:00:00Z");
      return propertyCheckout(d,z,1,12)===Date.parse("2026-03-29T10:00:00Z")
        &&propertyCheckout(d,z,1,2)===null&&propertyCheckout(Date.parse("2026-10-24T12:00Z"),z,1,2)===null;
    }""")
    page.click("#stayForm summary")
    page.select_option("#stayForm [name=zone]","Europe/Berlin")
    assert "Europe/Berlin" in page.inner_text("#propertyPreview")
    page.evaluate("""() => {
      document.querySelector("#stayForm [name=until]").value=propertyTime(Date.now()+1800000,Intl.DateTimeFormat().resolvedOptions().timeZone);
    }""")
    page.once("dialog",lambda d: d.dismiss())
    page.click("#stayForm button")
    assert not page.locator("#stayKey").count()
    page.select_option("#stayForm [name=zone]","Asia/Tokyo")
    page.click("#stayForm button")
    first_key = page.locator("#stayKey").inner_text()
    assert len(first_key) == 32
    check_overflow()
    assert first_key not in page.evaluate("JSON.stringify([state,backend,localStorage,sessionStorage])")
    first_until = page.evaluate("backend.lease.until")
    page.click("#stayForm button")
    page.get_by_text("Выезд по брони", exact=False).wait_for()
    assert page.evaluate("backend.lease.until") > first_until
    assert not page.locator("#stayKey").count()
    page.click("#checkout")
    page.click("#revoke")
    page.get_by_text("Доступ отозван.", exact=True).wait_for()
    assert page.evaluate("backend.lease.until") == 0
    action("close")
    # Run only the guest revalidation timer early, simulating another tab.
    page.evaluate("""() => {
        window.nativeTimeout = window.setTimeout;
        window.setTimeout = (fn,ms,...args) => {
            if(ms===10000) { window.checkLease = fn; return 1; }
            return nativeTimeout(fn,ms,...args);
        };
    }""")
    action("stay")
    page.click("#stayForm button")
    visible("#stayKey")
    assert page.evaluate("""async () => {
        const saved = {...backend.lease};
        const overlap = await backend.local('issue',{...saved, until:saved.until+3600});
        if (overlap.problem !== 'date') return false;
        await backend.local('checkout',saved);
        window.setTimeout = nativeTimeout;
        await checkLease();
        return true;
    }""")
    assert not page.locator("#stayKey").count()
    assert not page.locator("#stayForm").count()
    action("close")
    action("home")
    print("PASS guest credential, renewal and checkout, opt-in diagnostics, 320px")
    action("theme")
    assert page.locator("html").get_attribute("class") == "dark"
    page.click('[data-action="period"][data-id="15"]')
    assert "15 мин" in page.locator(".plot svg").get_attribute("aria-label")
    action("clients")
    page.fill("#search", "iPhone")
    assert page.locator(".client").count() == 1
    with page.expect_download() as downloaded:
        action("csv")
    csv = downloaded.value.path().read_text()
    assert "iPhone" in csv and "MacBook" not in csv
    action("details")
    page.click("#block")
    page.click('[data-choice="yes"]')
    visible(".client .muted")
    action("details")
    page.click("#block")
    page.click('[data-choice="no"]')
    visible(".client .muted")
    action("home")
    edit()
    page.click('[data-choice="yes"]')
    assert page.locator(".ssid b").first.inner_text() == "Дом"
    action("be")
    assert page.locator(".hardware h2").inner_text() == "Xiaomi BE7000"
    assert not page.locator('[data-action="edit"]').count()
    action("details")
    assert not page.locator("#block").count()
    action("close")
    assert not fix.calls
    print(
        "PASS standalone demo, 8 widths × 5 screens, theme, CSV, filtering, edit and rollback, BE read-only"
    )

    page.goto(origin + "/mango/")
    login("wrong")
    visible("#login [role=alert]")
    fix.wrong = True
    login()
    page.get_by_text("Эта сборка требует", exact=False).wait_for()
    assert not page.locator(".graph").count()
    assert not any(c[0] == "uci" for c in fix.calls)
    fix.wrong = False
    login()
    visible(".graph")
    action("net")
    action("probe")
    page.click("#diagnose button")
    visible("#probeResult")
    assert fix.calls[-1] == ("mango", "probe", {"consent": False})
    action("close")
    action("probe")
    page.check("[name=consent]")
    page.click("#diagnose button")
    assert "Неизвестен" in page.locator("#probeResult").inner_text()
    assert fix.calls[-1] == ("mango", "probe", {"consent": True})
    action("close")
    action("wifi")
    action("stay")
    page.get_by_text("Для выдачи нужен", exact=False).wait_for()
    assert not page.locator("#stayForm").count()
    action("close")
    action("home")
    action("system")
    page.click("#restoreLab")
    with page.expect_download() as card:
        page.click("#printRoute")
    html = card.value.path().read_text()
    assert origin in html and secret not in html and "443" in html and "LAN" in html
    action("close")
    action("home")
    page.evaluate("""()=>{last={...state.wan,t:Date.now()-3000};window.dispatchEvent(new Event('resume'));updateSamples()}""")
    assert page.evaluate("last!==null && !samples.at(-1)?.r")
    print("PASS billing unavailable, isolated network missing, authenticated RPC")
    assert "75 %" in page.locator(".meters").inner_text()
    assert page.locator(".device img").count() == 0
    assert "<img" in page.locator(".device").inner_text()
    assert "never-render" not in page.content()
    assert page.evaluate("JSON.stringify(state).includes('never-render')") is False
    assert (
        page.evaluate(
            "JSON.stringify([localStorage,sessionStorage]).includes('synthetic')"
        )
        is False
    )
    action("edit")
    page.wait_for_selector('#affected:has-text("1 устр.")')
    assert "<img" in page.inner_text("#affected") and page.locator("#affected img").count()==0
    page.check("[name=enabled]")
    page.click("#edit button")
    visible("#edit [role=alert]")
    assert not any(c[1] == "set" for c in fix.calls)
    action("close")
    fix.conflict = True
    edit()
    visible("#edit [role=alert]")
    assert not any(c[1] == "set" for c in fix.calls)
    action("close")
    fix.conflict = False
    fix.broken = True
    edit()
    visible("#edit [role=alert]")
    assert fix.calls[-1][1] == "revert"
    action("close")
    fix.broken = False
    edit()
    visible("#countdown")
    old_viewport=page.viewport_size
    page.set_viewport_size({"width":320,"height":290})
    for selector in ("#countdown",'[data-choice="no"]'):
        bounds=page.locator(selector).bounding_box()
        assert bounds and bounds["y"]>=0 and bounds["y"]+bounds["height"]<=290, bounds
    page.set_viewport_size(old_viewport)
    assert fix.calls[-3][2]["values"] == {
        "ssid": "Дом",
        "disabled": "0",
        "key": "12345678",
        "encryption": "psk2",
    }
    assert fix.calls[-2][2]["section"] == "radio0" and fix.calls[-2][2]["values"] == {
        "disabled": "0"
    }
    assert fix.calls[-1][1] == "apply"
    page.click('[data-choice="yes"]')
    settled()
    assert any(m == "confirm" for _, m, _ in fix.calls)
    action("details")
    page.click("#block")
    visible("#countdown")
    assert fix.calls[-2][1] == "add" and fix.calls[-2][2]["values"]["src_mac"] == mac
    page.click('[data-choice="no"]')
    settled()
    idx = next(i for i, c in enumerate(fix.calls) if c[1] == "rollback")
    assert fix.calls[idx + 1] == ("uci", "revert", {"config": "firewall"})
    # Simulate a lost response to confirm. Never retry the write. On login
    # the stored non-secret projection is checked against a fresh UCI read.
    page.evaluate("""()=>{
      const send=backend.rpc.bind(backend);
      backend.rpc=async(o,m,a)=>{if(m==='confirm')throw Error('network');return send(o,m,a)}
    }""")
    edit()
    visible("#countdown")
    assert page.evaluate("!JSON.stringify(backend.review).includes('12345678')")
    page.click('[data-choice="yes"]')
    visible("#login")
    assert "потерян" in page.inner_text("#login [role=alert]")
    assert page.evaluate("unresolvedChange.rows.length>0")
    page.evaluate("unresolvedChange.after=Date.now()-1")
    login()
    visible(".graph")
    assert page.evaluate("unresolvedChange===null")
    assert "прежним" in page.inner_text("#toast")
    page.evaluate("()=>{const apply=backend.apply.bind(backend);backend.apply=async(...a)=>{await apply(...a);backend.deadline=Date.now()-1}}")
    edit()
    visible("#login")
    assert origin in page.inner_text("#login [role=alert]")
    assert "ответила" in page.inner_text("#login [role=alert]")
    assert fix.calls[-1][1] == "destroy"
    print(
        "PASS simulated OpenWrt, auth, board guard, XSS, memory, password, staging conflict, revert, timed apply, confirm, firewall and rollback"
    )
    fix.stock = True
    page.goto(origin + "/")
    login()
    visible(".graph")
    action("wifi")
    assert not page.locator('[data-action="stay"]').count()
    action("net")
    action("probe")
    assert not page.locator("[name=consent]").count()
    page.click("#diagnose button")
    visible("#probeResult")
    action("close")
    action("home")
    assert not page.locator(".network").count()
    for section in ["wifi", "net", "system"]:
        action(section)
        assert not page.locator('a[href*="luci"]').count()
    fix.expired=True
    page.evaluate("()=>refresh()")
    visible("#login")
    assert not page.input_value("input[name=secret]")
    assert not page.evaluate("JSON.stringify([backend,localStorage,sessionStorage]).includes('synthetic')")
    fix.expired=False
    login()
    visible(".graph")
    action("logout")
    visible("#login")
    assert not errors, errors
    for count in (1, 5):
        check_observers(browser, count)
    browser.close()
    print("PASS simulated BE7000 token, missing route & leases, no LuCI or writes")
