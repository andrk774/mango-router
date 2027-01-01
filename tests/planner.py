"""Network planner acceptance tests, running locally with synthetic clients."""
import json
import os
import shutil
from pathlib import Path

from playwright.sync_api import sync_playwright, expect

root = Path(__file__).resolve().parents[1]
with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
    page = browser.new_page(viewport={"width": 390, "height": 820})
    page.set_default_timeout(4500)
    errors = []
    remote = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    def local(route):
        url=route.request.url
        if url == "http://localhost/?demo=1":
            return route.fulfill(path=os.getenv("PLAN_DEMO", str(root/"web/index.html")))
        name=url.removeprefix("http://localhost/")
        if "/" not in name and (root/"web"/name).is_file():
            return route.fulfill(path=root/"web"/name)
        remote.append(url)
        route.abort()

    page.route("**/*", local)
    page.goto("http://localhost/?demo=1")
    q = page.locator
    page.on("dialog", lambda d: d.accept())

    def tab(name):
        page.click(f'[data-planner="{name}"]')
        assert page.evaluate("() => modal.scrollWidth<=modal.clientWidth+1"),name

    def fill(key, text):
        q("#pl"+key).fill(text)

    def check(key, text):
        expect(q("#pl"+key)).to_contain_text(text,timeout=2500)

    def press(key):
        q("#pl"+key).click()

    def choose(key, value):
        q("#pl"+key).select_option(value)

    def enter():
        q('[data-action="net"]:visible').first.click()
        q('[data-action="planner"]').click()
        expect(q(".plan")).to_be_visible()

    enter()
    tab("measure")
    # The browser must expose every calculator exactly once, including field.js.
    expected = set("""
        bill wan cell ipv6 dns vlan cable apps call wifi iot power traffic
        building stock hotel change path compare proof pppoe iptv discovery
        ipp tcp conntrack flash wake nas matter powersave thermal optics bridge
    """.split())
    items = q("#measureKind option").evaluate_all("nodes=>nodes.map(n=>n.value)")
    assert len(items) == len(set(items)), items
    assert set(items) == expected, (expected - set(items), set(items) - expected)
    for item in items:
        q("#measureKind").select_option(item)
        q("#measureRun").click()
        result=json.loads(q("#measureResult pre").inner_text())
        assert result,item
        assert page.evaluate("modal.scrollWidth <= modal.clientWidth+1"),item
        if item=="iot":
            with page.expect_download() as saved:
                q("#measureSave").click()
            assert json.loads(saved.value.path().read_text())["trace"]["events"][0]["sent"]==2
        if item=="vlan":
            q(".port-diagram summary").first.click()
            assert "С тегом" in q(".port-diagram").inner_text()
        if item=="traffic":
            expect(q(".peak-label")).to_contain_text("Пик")
            q(".measureGrid span").first.click()
            expect(q(".inlineMeasure")).to_contain_text("ч")
            q(".measureGrid [role=button]").first.press("ArrowRight")
            expect(q(".inlineMeasure")).to_contain_text("1 ч")
            q(".inlineMeasure").evaluate("n=>n.remove()")
            assert q(".measureGrid span").count()==7*24
    q("#measureInput").fill("{")
    q("#measureRun").click()
    expect(q("#measureResult")).to_contain_text("JSON")
    assert q("#measureSave").is_disabled()
    q("#measureExample").click()
    q("#measureRun").click()
    assert q("#measureSave").is_enabled()
    tab("lan")
    check("capacity", "8 из 200")
    check("leases","ч")
    fill("res","192.168.1.21;Owen\n192.168.1.21;<svg onload=alert(1)>")
    check("capacity","Совпадение")
    check("capacity","<svg onload=alert(1)>")
    assert q("#plcapacity svg").count()==0
    fill("cand","192.168.1.21")
    assert q("#pladd").is_disabled()
    fill("cand","192.168.1.90")
    press("add")
    check("capacity","9 из 200")
    check("dnsresult","backup.home.arpa")
    choose("scope","public")
    check("dnsresult","Нет локального ответа")
    tab("access")
    check("service","Разрешено")
    fill("port","443")
    check("service","Запрещено")
    fill("from","192.168.20.12")
    fill("to","192.168.1.9")
    fill("port","8883")
    check("service","Разрешено")
    fill("begin","22:00")
    press("extend")
    check("access","Исключение до")
    choose("calendar","192.168.1.22")
    assert "Исключение" not in q("#placcess").inner_text()
    choose("calendar","192.168.1.21")
    check("access","22:00")
    press("stop")
    tab("radio")
    press("sample")
    check("rank","канал 6")
    choose("width","80")
    check("band","5170 — 5210 — 5250")
    choose("dfs","listen")
    press("cac")
    check("band","радара")
    press("rfexample")
    check("airtime","⚠")
    check("airtime","мало данных")
    tab("rooms")
    screenshot=page.screenshot()
    q("#plfloorfile").set_input_files(dict(name="local.png",mimeType="image/png",buffer=screenshot))
    expect(q("#plfloor")).to_have_js_property("height",800)
    q("#plfloor").click(position={"x":40,"y":75})
    choose("phase","1")
    fill("signal","-53")
    press("place")
    check("roomstats","+15 дБ")
    press("undo")
    assert "+15" not in q("#plroomstats").inner_text()
    q("#plfloorfile").set_input_files(dict(name="local.png",mimeType="image/png",buffer=page.screenshot()))
    expect(q("#plroomstats")).to_contain_text("Добавьте первое измерение")
    tab("mobile")
    fill("today","2026-02-21")
    press("historyExample")
    check("usageB","Полных суток · 6")
    check("usageB","34,3")
    q("#plnightB").check()
    check("usageB","23,8")
    fill("counterB","20")
    check("usageB","3,8")
    press("alert")
    check("alerts","50%")
    press("alert")
    expect(q("#pnotice")).to_contain_text("Новых событий · 0")
    choose("span","day")
    press("prev")
    check("series","2026-02-20")
    press("next")
    check("series","2026-02-21")
    choose("provider","down")
    check("switch","выбрать правило")
    choose("expense","cap")
    check("switch","резерв B")
    fill("tested","Дом")
    check("switch","Нет разрешённого выхода")
    fill("tested","NAS")
    choose("provider","up")
    q("#plactive").check()
    check("switch","60 с")
    fill("stable","60")
    check("switch","Основной канал A")
    tab("qos")
    choose("offload","hw")
    check("conflict","Ускорение")
    fill("cores","15 90 17 21")
    fill("downMeasured","95")
    fill("upMeasured","17")
    check("conflict","Ядро 2 · 90%")
    fill("idle","3 5 7")
    fill("stress","40 45 50")
    q("#plconsent").check()
    check("latency","+40 мс")
    press("qexample")
    fill("simulate","08:00")
    check("allocation","день")
    press("startmeeting")
    check("allocation","Встреча")
    press("finishmeeting")
    fill("simulate","00:01")
    check("allocation","ночь")
    choose("selected","B")
    choose("dir","up")
    check("allocation","Не хватает 9")
    fill("upB","18")
    expect(q("#pldownB")).to_have_value("20")
    tab("paths")
    press("tunnelExample")
    check("links","Интерфейс отключён")
    check("decision","правило №1")
    check("decision","№1, №2")
    press("swap")
    check("decision","После перехода")
    press("confirm")
    check("decision","Прямой WAN")
    choose("view","work")
    fill("dest","192.168.1.12")
    check("decision","Локально")
    press("remove")
    check("assigned","отсутствуют")
    fill("dest","203.0.113.51")
    fill("testtime","18:00")
    check("decision","Прямой WAN")
    page.click('[data-action=close]')
    page.click('[data-action=be]')
    enter()
    assert q("[data-planner=mobile]").count()==0
    expect(q(".plan")).to_contain_text("только чтение")
    expect(q("#plres")).to_have_value("")
    tab("paths")
    assert not errors,errors
    assert not remote,remote
    browser.close()
    print(f"AX3600 and BE7000 planner · eight sections and {len(items)} offline measurements, no requests, clear on switch OK")
