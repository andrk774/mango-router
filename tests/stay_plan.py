"""Read-only booking preview. All data are held in the offline demo."""
import os
from pathlib import Path
import shutil
from playwright.sync_api import sync_playwright, expect

root = Path(__file__).resolve().parents[1]
demo = root / "out/Mango-Router-Demo.html"
with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.getenv("CHROMIUM") or shutil.which("chromium"))
    page = browser.new_page(offline=True, timezone_id="UTC", viewport={"width": 360, "height": 800})
    page.set_default_timeout(5000)
    page.route("**/*", lambda route: route.fulfill(path=demo, content_type="text/html")
               if route.request.url == "https://router.test/" else route.abort())
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.clock.install(time="2026-10-24T12:00:00Z")
    page.goto("https://router.test/")
    page.locator('[data-action="wifi"]').first.click()
    page.evaluate("""()=>{
      window.calls=[];
      window.times=[Date.parse("2026-10-25T00:30:00Z")/1000, Date.parse("2026-10-25T05:00:00Z")/1000];
      backend.local=async (action,args)=>{
        calls.push(action);
        if(window.frozenDesk) throw Error("offline");
        return {room:args.room||"A", revision:"demo", until:times[args.room==="B"?1:0], key:"not-for-display"};
      };
    }""")
    page.click('[data-action="stayPlan"]')
    q=page.locator
    expect(q("#planUsage")).to_contain_text("2 из 2")
    expect(q("#planResult")).to_contain_text("Конфликт")
    assert q("#stayPlan .planTrack").count() == 3
    assert "not-for-display" not in q("#modal").inner_text()
    q("#planZone").select_option("Europe/Berlin")
    q("#planStart").fill("2026-10-25T02:30")
    q("#planEnd").fill("2026-10-25T04:30")
    expect(q("#planResult")).to_contain_text("дважды")
    q("#planFoldStart").select_option(index=1)
    expect(q("#planResult")).to_contain_text("Свободна сеть A")
    assert page.evaluate("times[0]===Date.parse('2026-10-25T00:30:00Z')/1000 && times[1]===Date.parse('2026-10-25T05:00:00Z')/1000")
    page.evaluate("times[1]=0")
    page.clock.fast_forward(11000)
    expect(q("#planUsage")).to_contain_text("1 из 2 (50 %)")
    page.evaluate("window.frozenDesk=true")
    page.clock.fast_forward(31000)
    expect(q("#planAge")).to_contain_text("устарели")
    expect(q("#planResult")).not_to_contain_text("Свободна")
    assert page.evaluate("calls.every(c=>c==='stay')")
    assert page.evaluate("modal.scrollWidth<=modal.clientWidth+1")
    page.click('[data-action="close"]')
    n=page.evaluate("calls.length")
    page.clock.fast_forward(20000)
    assert page.evaluate("calls.length")==n
    assert not errors,errors
    browser.close()
    print("PASS 2 active stays, overlap, ambiguous date, 50%, stale, no writes or poll after close")
