"""All five sections, both model profiles and themes. No router is contacted."""
from pathlib import Path
import shutil
from playwright.sync_api import sync_playwright,expect

root=Path(__file__).resolve().parents[1]
with sync_playwright() as pw:
    browser=pw.chromium.launch(executable_path=shutil.which("chromium"))
    p=browser.new_page(viewport={"width":360,"height":780})
    p.route("**/*",lambda r:r.fulfill(path=root/"out/Mango-Router-Demo.html"))
    errors=[]
    p.on("pageerror",lambda e:errors.append(str(e)))
    cdp=p.context.new_cdp_session(p)
    cdp.send("Emulation.setEmulatedVisionDeficiency",{"type":"achromatopsia"})
    p.goto("http://localhost/demo")
    p.set_default_timeout(6500)
    q=p.locator
    def action(k):
        q(f"[data-action={k}]:visible").first.click()
    q(".graph").wait_for()
    p.evaluate("connected=false")
    # The accessible live region survives re-rendering of the complete panel.
    p.evaluate("""()=>{
       const region=document.querySelector("#wanStatus")
       window.anchor = document.querySelector("nav [aria-current]")
       window.anchor.focus()
       window.changes=[]
       new MutationObserver(()=>window.changes.push(region.textContent)).observe(region,{childList:true})
    }""")

    p.evaluate("()=>{for(const up of [false,true,false,null,false]){state.wan.up=up;render()}}")
    expect(q("#wanStatus")).to_have_text("WAN отключён")
    assert p.evaluate("changes")==["WAN отключён"]
    p.evaluate("changes=[]")
    for up,symbol,word in [(True,"✓","активен"),(False,"!","отключён"),(None,"?","неизвестен"),(True,"✓","активен")]:
        p.evaluate("x=>{state.wan.up=x; render()}",up)
        expect(q(".title .stateMark")).to_have_text(symbol)
        expect(q(".title .tag")).to_contain_text(word)
        expect(q("#wanStatus")).to_contain_text(word)
        p.evaluate("()=>{for(let i=0;i<5;i++){state.wan.rx+=1000;updateSamples();render()}}")
    assert p.evaluate("window.anchor === document.activeElement && window.anchor.isConnected")
    assert p.evaluate("changes")==["WAN активен","WAN отключён","Статус WAN неизвестен","WAN активен"]
    p.evaluate("connected=false")
    tree=cdp.send("Accessibility.getFullAXTree")["nodes"]
    live=[n for n in tree if n.get("role",{}).get("value")=="status"]
    assert any(any(prop["name"]=="live" and prop["value"]["value"]=="polite" for prop in n.get("properties",[])) for n in live)
    def wait_model(model):
        for _ in range(120):
            if p.evaluate("m=>stock===(m==='be')&&!busy",model):
                return
            p.wait_for_timeout(50)
        raise AssertionError(model)
    for model in ("ax","be"):
        action(model)
        wait_model(model)
        p.evaluate("connected=false")
        for dark in range(2):
            action("theme")
            for page in ("clients","wifi","net","system","home"):
                action(page)
                expect(q("nav [aria-current]")).to_have_attribute("data-action",page)
                assert "underline" in q("nav [aria-current]").evaluate("b=>getComputedStyle(b).textDecoration")
                assert p.evaluate("document.documentElement.scrollWidth<=innerWidth"), (model,dark,page)
                expect(q(".title .stateMark")).to_have_text("✓")
                if page=="home":
                    expect(q("[data-trace=up]")).to_have_attribute("stroke-dasharray","7 4")
                    assert not q("[data-trace=down]").get_attribute("stroke-dasharray")
                    assert q(".sampleLine.broken").evaluate("n=>getComputedStyle(n).borderTopStyle")=="dashed"
    action("ax")
    wait_model("ax")
    p.evaluate("""()=>{
       connected=false
       const a=Telemetry.demoSample(10,state.devices), b=Telemetry.demoSample(20,state.devices)
       b.stations[2].stats.sent=0
       b.channels[0].listening=true
       state.wifi[0].port="wifi0"
       state.telemetry=b
       Telemetry.reset()
       Telemetry.observe({...state,telemetry:a},50000)
       Telemetry.observe(state,60000)
       const d=state.devices[0]
       const shifted=Telemetry.merge([{mac:d.mac,ip:d.ip}],{stations:[{mac:d.mac,ap:"work-shop"}]})
       Guide.observe({...state,devices:shifted})
       state.devices[0].network=shifted[0].network
    }""")
    action("clients")
    p.click("#mapPorts")
    expect(q("#modal")).to_contain_text("wifi0")
    expect(q("#modal")).to_contain_text("→")
    expect(q("#modal")).to_contain_text("work-shop")
    action("close")
    action("wifi")
    expect(q(".network").first).to_contain_text("поиск радара")
    expect(q(".network").first).to_contain_text("Ожидание")
    action("net")
    action("meters")
    for word in ["⚠ Много повторов","✓ В норме","— Нет данных","DFS · Проверка"]:
        expect(q("#modal")).to_contain_text(word)
    assert not errors,errors
    browser.close()
print("PASS achromatopsia 20 views, line patterns, AX tree, deduplicated announcements, transitions, DFS and unknown counters")
