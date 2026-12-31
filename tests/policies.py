"""Offline UI contract with Super Bot and AX3600 profiles."""
import json
import shutil
import time
from pathlib import Path

from playwright.sync_api import sync_playwright, expect

root = Path(__file__).resolve().parents[1]
with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
    p = browser.new_page(viewport={"width": 350,"height": 790})
    p.set_default_timeout(4800)
    errors, remote = [], []
    p.on("pageerror",lambda e: errors.append(str(e)))
    def local(route):
        if route.request.url=="http://localhost/demo":
            return route.fulfill(path=root/"out/Mango-Router-Demo.html")
        remote.append(route.request.url)
        return route.abort()
    p.route("**/*",local)
    p.goto("http://localhost/demo")
    q = p.locator
    def action(name):
        q(f"[data-action={name}]:visible").first.click()
    def record(value):
        p.fill("#botRecord",json.dumps(value))
        p.click("#botImport")
    action("net")
    action("accounting")
    p.click("#statOn")
    p.fill("#statLimit","500")
    p.click("#statPlan button")
    p.select_option("#statName","wwan0")
    p.fill("#statLimit","80")
    p.check("#statNight")
    p.click("#statPlan button")
    expect(q("#statBalance")).to_contain_text("500.000")
    expect(q("#statBalance")).to_contain_text("80.000")
    p.select_option("#statSpan","month")
    p.click("#olderStat")
    p.click("#laterStat")
    action("close")
    action("clients")
    action("details")
    expect(q("dialog")).to_contain_text("wg-home")
    p.click("#rmClient")
    expect(q("#routeWarning")).to_contain_text("wg-home")
    action("close")
    action("net")
    action("bot")
    now=int(time.time())
    record(dict(type="mango-outage-v1",start=now-65,end=None))
    expect(q("#botIncident")).to_contain_text("окончание неизвестно")
    record(dict(type="mango-plan-v1",up=50,down=100))
    p.fill("#botSheet","2025-01-01;90;45\n2025-01-02;95;46")
    p.click("#botRun")
    expect(q("#botStats")).to_contain_text("92.50")
    action("close")
    action("home")
    expect(q(".botMark")).to_have_count(1)
    action("wifi")
    action("stay")
    p.click("#stayForm button")
    secret=q("#stayKey").inner_text()
    p.click("#botGuest")
    plain=q("#botGuestText").inner_text()
    assert secret not in plain and "192.168." not in plain
    assert json.loads(plain.splitlines()[-1])["type"]=="mango-guest-v1"
    action("close")
    action("net")
    action("meters")
    expect(q("#modal")).to_contain_text("wg-home")
    action("close")
    action("profiles")
    assert not q("#axApply").count()
    for kind,label in [("dns","home.arpa"),("family","dhcp_option"),("things","8883"),
                       ("printer","631"),("guest","br-mguest"),("speed","dual-srchost"),("vpn","wg-home"),
                       ("reserve","mango_main")]:
        p.select_option("#axProfile [name=kind]",kind)
        if kind=="printer":
            p.fill("#axProfile [name=target]","192.168.5.99")
        if kind=="reserve":
            p.click("#axPreview")
            expect(q("#axProfile [role=alert]")).to_contain_text("расходы")
            p.check("#axProfile [name=cost]")
        p.click("#axPreview")
        expect(q("#axSummary")).to_contain_text(label)
    action("close")
    action("wifi")
    action("stayB")
    p.click("#stayForm button")
    keyB=q("#stayKey").inner_text()
    assert secret!=keyB
    expect(q("#secondBytes")).to_contain_text("МиБ")
    expect(q("#capacity")).to_contain_text("Достигнут лимит")
    p.click("#checkout")
    p.click("#revoke")
    expect(q("#stayStatus")).to_contain_text("отозван")
    action("close")
    action("stay")
    expect(q("#checkout")).to_be_visible()
    action("close")
    action("be")
    action("net")
    assert not q("[data-action=profiles]").count()
    action("bot")
    expect(q("#botPlan")).to_contain_text("не загружен")
    assert not errors and not remote,(errors,remote)
    browser.close()
print("PASS bridge messages, tariff, chart overlay, privacy and all AX3600 policy previews")
