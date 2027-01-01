"""Offline tests for voice-control targets, addresses, magnification and the WAN display."""

import argparse
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

web = Path(__file__).resolve().parents[1] / "web"
origin = "https://mango.invalid/"
command = "Проверить подключение"


def page_for(browser, width=1280, height=800, dpr=1):
    p = browser.new_page(
        viewport={"width": width, "height": height},
        device_scale_factor=dpr,
        service_workers="block",
    )
    p.set_default_timeout(12000)
    errors = []

    def local(r):
        u = r.request.url
        name = "index.html" if u == origin + "?demo=1" else u.removeprefix(origin)
        if not u.startswith(origin) or "/" in name or not (web / name).is_file():
            errors.append(u)
            return r.abort()
        return r.fulfill(path=web / name)

    p.on("pageerror", lambda e: errors.append(str(e)))
    p.route("**/*", local)
    p.goto(origin + "?demo=1")
    p.locator(".graph").wait_for()
    # Keep the demo's real snapshot, probe and dialog implementation. Stop only auto-refresh.
    p.evaluate("""()=>{
      slowPoll=true;window.probes=[]
      const call=backend.local.bind(backend)
      backend.local=(action,args,...rest)=>{
        if(action==='probe') window.probes.push(args)
        return call(action,args,...rest)
      }
    }""")
    return p, errors


def until(page, test, timeout=4500):
    # Keep the actual script-src policy. Playwright's wait_for_function uses eval.
    for _ in range(timeout // 50):
        if page.evaluate(test):
            return
        page.wait_for_timeout(50)
    raise AssertionError(test)


def check_commands(browser, linux):
    p, errors = page_for(browser)
    q = p.locator
    p.get_by_role("button", name="Интернет", exact=True).press("Enter")
    button = p.get_by_role("button", name=command, exact=True)
    expect(button).to_have_count(1)
    if linux:
        from linux_reader import invoke

        invoke(p, command)
    else:
        button.press("Enter")
    expect(q("#probeResult")).to_contain_text("Не запрашивался")
    assert p.evaluate("probes") == [{"consent": False}]
    p.keyboard.press("Escape")
    p.keyboard.press("Alt+Shift+L")
    expect(q("[name=consent]")).not_to_be_checked()
    p.keyboard.press("Escape")
    expect(q("[data-action=read]")).to_have_count(1)
    # Capture exactly the local utterance text; simulated voices are never used as evidence of sound.
    p.evaluate("""()=>{
      window.said=[];window.stops=0
      speechSynthesis.getVoices=()=>[{lang:'ru-RU',localService:false},{lang:'ru-RU',localService:true}]
      window.SpeechSynthesisUtterance=class{constructor(text){this.text=text}}
      speechSynthesis.speak=u=>said.push([u.text,u.voice.localService])
      speechSynthesis.cancel=()=>stops++
    }""")
    q("[data-action=read]").press("Enter")
    text = q("#spoken").inner_text()
    assert p.evaluate("said") == [[text, True]]
    assert (
        text
        == "192 точка 0 точка 2 точка 28. Маска локальной сети 255 точка 255 точка 255 точка 0"
    ), text
    if linux:
        from linux_reader import synthesize

        synthesize(text)
    p.keyboard.press("Escape")
    until(p, "stops===1")
    assert p.evaluate("""()=>{
       const bad=['192.168.1','255.0.0.256','001.0.0.0','1.2.3.4<svg>','2001:db8::1','x']
       return bad.every(ip=>!octets(ip)&&!readButton(ip))
    }""")
    for n in range(33):
        from ipaddress import IPv4Network

        mask = str(IPv4Network(f"0.0.0.0/{n}").netmask)
        html = p.evaluate("n=>readButton('','192.168.1.0/'+n)", n)
        assert mask in html and mask.replace(".", " точка ") in html
    p.evaluate("speechSynthesis.getVoices=()=>[{lang:'ru-RU',localService:false}]")
    q("[data-action=clients]").first.press("Enter")
    first = q("[data-action=details]").first
    first.focus()
    hint = q(".client").first.locator(".device-hint")
    expect(hint).to_be_visible()
    expect(first).to_have_accessible_description(hint.inner_text())
    first.press("Enter")
    q("#modal [data-action=read]").press("Enter")
    assert q("#spoken").inner_text().count("точка") == 3
    assert p.evaluate("said.length") == 1
    p.keyboard.press("Escape")
    p.evaluate("Guide.privacy(true)")
    assert q("[data-action=read],[data-action=details]").count() == 0
    assert not errors, errors
    p.close()
    print(
        "PASS command by accessible name, no balance, independent consent, 33 subnet masks, local voice only"
    )


def check_zoom(browser, pinch):
    p, errors = page_for(
        browser, 1280 if pinch else 320, 800 if pinch else 200, 1 if pinch else 4
    )
    q = p.locator
    for selector in [
        "[data-action=net]",
        "[data-action=planner]",
        "[data-planner=measure]",
    ]:
        q(selector).first.press("Enter")
    q("#measureKind").select_option("traffic")
    q("#measureRun").press("Enter")
    if pinch:
        session = p.context.new_cdp_session(p)
        session.send("Emulation.setPageScaleFactor", {"pageScaleFactor": 4})
    first = q(".measureGrid [role=button]").first
    first.focus()
    first.press("Enter")
    assert p.evaluate("visualViewport.width") == 320
    # Exercise all four corners, the middle and a wrap to the next row.
    for index in [0, 11, 23, 24, 95, 144, 167]:
        node = q(".measureGrid [role=button]").nth(index)
        node.focus()
        node.press("Space")
        expect(q(".inlineMeasure")).to_have_text(node.get_attribute("aria-label"))
        until(
            p,
            """()=>{
          const v=visualViewport
          const [a,b]=['.measureGrid [tabindex="0"]','.inlineMeasure'].map(s=>document.querySelector(s).getBoundingClientRect())
          return Math.abs(a.bottom-b.top)<=4&&[a,b].every(r=>r.left>=v.offsetLeft-1&&r.right<=v.offsetLeft+v.width+1&&r.top>=v.offsetTop-1&&r.bottom<=v.offsetTop+v.height+1)
        }""",
            timeout=2200,
        )
    p.keyboard.press("ArrowLeft")
    expect(q(".inlineMeasure")).to_contain_text("22 ч")
    assert not errors, errors
    p.close()
    print(
        "PASS selected row and label in 320x200 visual viewport",
        "400% pinch" if pinch else "reflow at DPR 4",
    )


def check_wall(browser):
    p, errors = page_for(browser)
    q = p.locator
    q("[data-action=net]").first.press("Enter")
    p.evaluate("""()=>{
      backend.state.devices[0].name='Client-private'
      toast('Client-private')
    }""")
    q("[data-action=wall]").press("Enter")
    expect(q(".wall p")).to_have_count(3)
    expect(q(".wall")).to_contain_text("Резерв · есть маршрут")
    clock = q(".wall time")
    expect(clock).not_to_have_text(clock.inner_text())
    assert p.evaluate("document.documentElement.scrollHeight<=innerHeight")
    p.evaluate("""()=>{
      window.back=document.activeElement
      state.profileNet.externalNames=['wan'];render()
      toast('Client-private')
    }""")
    expect(q(".wall")).to_contain_text("Резерв · маршрут не виден")
    assert p.evaluate("back===document.activeElement")
    p.evaluate('failure="Client-private";render()')
    expect(q(".wall")).to_contain_text("Нет связи с роутером")
    expect(q(".wall")).to_contain_text("Резерв · нет данных")
    expect(q(".wall")).to_contain_text("Питание · неизвестно")
    for text in [q("body").inner_text(), q("body").aria_snapshot()]:
        assert "Client-private" not in text and not re.search(
            r"\d+\.\d+\.\d+\.\d+|(?:[A-F0-9]{2}:){5}", text
        )
    p.evaluate("failure=''")
    q("[data-action=wall]").press("Enter")
    expect(q("[data-action=wall]")).to_be_focused()
    q("[data-action=be]").first.press("Enter")
    until(p, "stock&&!busy")
    q("[data-action=wall]").press("Enter")
    expect(q(".wall")).to_contain_text("Резерв · нет данных")
    assert not errors, errors
    p.close()
    print("PASS AX/BE wall, privacy, clock, focus, missing data and link loss")


def main():
    args = argparse.ArgumentParser()
    args.add_argument("--linux", action="store_true")
    args.add_argument("--private", action="store_true", help=argparse.SUPPRESS)
    opts = args.parse_args()
    if opts.linux:
        with TemporaryDirectory() as cache:
            subprocess.run(
                ["dbus-run-session", "--", sys.executable, __file__, "--private"],
                env={
                    **os.environ,
                    "XDG_CACHE_HOME": cache,
                    "ACCESSIBILITY_ENABLED": "1",
                    "NO_AT_BRIDGE": "0",
                },
                check=True,
            )
        return
    with sync_playwright() as pw:
        browser = pw.chromium.launch(
            executable_path=shutil.which("chromium"),
            args=["--force-renderer-accessibility=complete"],
        )
        check_commands(browser, opts.private)
        check_wall(browser)
        check_zoom(browser, True)
        check_zoom(browser, False)
        browser.close()


if __name__ == "__main__":
    main()
