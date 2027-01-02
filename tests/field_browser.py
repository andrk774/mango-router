"""Exercise the real calculator controls in an offline Chromium tab."""
import json
import os
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

root = Path(__file__).resolve().parents[1]
with sync_playwright() as tool:
    browser = tool.chromium.launch(executable_path=os.getenv("CHROMIUM") or (
        "/usr/bin/chromium" if Path("/usr/bin/chromium").exists() else None))
    page = browser.new_page(offline=True)
    page.set_default_timeout(5000)
    page.set_content("""
      <select id="measureKind"></select><p id="measureHint"></p>
      <textarea id="measureInput"></textarea><section id="measureResult"></section>
      <button id="measureRun">Run</button><button id="measureExample">Example</button>
      <button id="measureSave">Save</button>""")
    for script in ("field.js", "measurements.js"):
        page.add_script_tag(path=root/"web"/script)
    page.evaluate("Measurements.mount(document)")
    kind = page.locator("#measureKind")
    editor = page.locator("#measureInput")
    output = page.locator("#measureResult")
    run = page.locator("#measureRun")
    kind.select_option("ipp")
    data = json.loads(editor.input_value())
    data.update(segments=["guest"], allowed=["home"], latency=[10,10,300])
    editor.fill(json.dumps(data))
    run.click()
    expect(output).to_contain_text("нет разрешённых сегментов")
    expect(output).not_to_contain_text("принято")
    expect(output).to_contain_text("Медиана, мс")
    expect(output).to_contain_text("Скачки, мс")
    kind.select_option("pppoe")
    data = json.loads(editor.input_value())
    data["events"].extend([{"code":"PADT","t":20},{"code":"IPCP","t":21}])
    editor.fill(json.dumps(data))
    run.click()
    expect(output).to_contain_text("сеанс завершён")
    expect(output).not_to_contain_text("IPv4 выдан")
    kind.select_option("thermal")
    run.click()
    labels = output.locator("svg").evaluate_all("s=>s.map(x=>x.getAttribute('aria-label'))")
    assert len(labels)==3 and any("soc/a" in x for x in labels)
    data = json.loads(editor.input_value())
    data["zones"].reverse()
    data["timeline"][1]["zones"].reverse()
    editor.fill(json.dumps(data))
    run.click()
    assert labels==output.locator("svg").evaluate_all("s=>s.map(x=>x.getAttribute('aria-label'))")
    kind.select_option("wake")
    data = json.loads(editor.input_value())
    button=output.get_by_role("button",name="Скопировать команду входа")
    for mode, ready, available in (("owner",None,False),("guest",12,False),("owner",12,True)):
        data.update(seen=5,ready=ready,mode=mode)
        editor.fill(json.dumps(data))
        run.click()
        expect(button).to_have_count(int(available))
    expect(output.get_by_role("textbox")).to_have_value("ssh -p 22 192.168.1.10")
    button.click()
    expect(button).to_have_count(0)
    editor.fill("{}")
    expect(output.get_by_role("textbox")).to_have_count(0)
    browser.close()
    print("PASS sensor plot names and readiness-gated command without network")
