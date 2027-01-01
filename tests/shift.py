"""Exercise preview, safe paper copy and UCI submission without any router connection."""
import shutil
import subprocess
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
    p = browser.new_page(viewport={"width":360,"height":790})
    p.set_default_timeout(3000)
    errors = []
    p.on("pageerror",lambda e:errors.append(str(e)))
    # Allow swapping between the demo and a stubbed live RPC session in this page only.
    html=(ROOT/"out/Mango-Router-Demo.html").read_text().replace("const demo =", "let demo =",1)
    p.route("**/*",lambda r:r.fulfill(content_type="text/html",body=html) if r.request.url=="http://localhost/test" else r.abort())
    p.goto("http://localhost/test")
    q = p.locator
    q('[data-action=net]:visible').first.click()
    q('[data-action=profiles]:visible').first.click()
    q('[name=kind]').select_option("family")
    q('[name=macs]').fill("02:00:00:00:01:01 02:00:00:00:01:02")
    q("#axPreview").click()
    rows = q("#axChoices input")
    expect(rows).to_have_count(2)
    expect(q("#axSummary")).to_contain_text("Секций UCI · 3")
    rows.first.uncheck()
    expect(q("#axSummary")).to_contain_text("Секций UCI · 2")
    assert "01:01" not in q("#axSummary").inner_text()
    assert "01:02" in q("#axSummary").inner_text()
    q("#axOwner").select_option(index=1)
    p.evaluate("""() => {
      window.print=()=>window.didPrint=true
      document.querySelector('#root').append('PRIVATE_PASSWORD')
      document.querySelector('#axSummary').append('TOKEN_DO_NOT_PRINT')
    }""")
    q("#axPrint").click()
    assert p.evaluate("!!window.didPrint")
    p.emulate_media(media="print")
    expect(q("#axSheet")).to_be_visible()
    expect(q("#axSummary")).to_be_hidden()
    expect(q("#root")).to_be_hidden()
    if shutil.which("pdftotext"):
        text = subprocess.check_output(["pdftotext","-","-"],input=p.pdf(format="A4")).decode()
        assert all(s not in text for s in ("TOKEN_DO_NOT_PRINT","PRIVATE_PASSWORD","01:02","192.168."))
        assert "Ответственный" in text and "Проверить" in text and text.count("dnsmasq")==1, text
    p.emulate_media(media="screen")
    rows.last.uncheck()
    expect(q("#axPrint")).to_be_disabled()
    expect(q("#axSummary")).to_have_text("")
    rows.first.check()
    q("[name=resolver]").fill("192.168.1.8")
    expect(rows).to_have_count(0)
    expect(q("#axSheet")).to_have_text("")
    q('[data-action=close]:visible').first.click()
    # Simulate a writable AX3600. Use the real profile builder and transaction handler.
    p.evaluate("""() => {
      demo=false; pending=false; busy=false; failure=false
      window.calls=[]
      backend = new OpenWrt()
      Object.assign(backend,{verified:true,sid:"simulation",
        board:async()=>({}),snapshot:async()=>state,
        config:async pkg=>Policies.demoConfig(pkg),
        rpc:async (obj,cmd,args)=>{calls.push([cmd,args]);return {}}})
      Policies.open()
    }""")
    q('[name=kind]').select_option("reserve")
    q('[name=ips]').fill('192.168.1.33 192.168.1.77')
    q('[name=mobile]').fill('wwan')
    q('[name=cost]').check()
    q('#axPreview').click()
    expect(rows).to_have_count(2)
    rows.last.uncheck()
    expect(q('#axApply')).to_be_enabled()
    q('#axApply').click()
    expect(q('#countdown')).to_be_visible()
    calls=p.evaluate("window.calls")
    assert "192.168.1.77" not in str(calls) and "192.168.1.33/32" in str(calls)
    assert "mango_main" in str(calls) and "mango_base" in str(calls)
    assert calls[-1][0]=="apply" and calls[-1][1]["rollback"] is True
    assert not errors,errors
    browser.close()
print("PASS independent client edits, shared dependencies, actual PDF redaction and writable simulated UCI")
