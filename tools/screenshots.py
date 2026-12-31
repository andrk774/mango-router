"""Capture the real panel with Playwright. Never connect to an actual router."""

import json
import mimetypes
import os
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / "web"
DEST = ROOT / "docs/screenshots"
ORIGIN = "https://router.test"
SECTIONS = {
    "home": "Обзор",
    "clients": "Устройства",
    "wifi": "Wi-Fi",
    "net": "Интернет и VPN",
    "system": "Система",
}
TITLES = {
    "home": "Обзор сети",
    "clients": "Список устройств",
    "wifi": "Сети Wi-Fi",
    "net": "Подключение и сетевые модули",
    "system": "Сведения о роутере и обслуживание",
}


def capture(browser, model, mobile):
    stock = model == "BE7000"
    device = "mobile" if mobile else "desktop"
    width = 390 if mobile else 1320
    normal = {"width": width, "height": 844 if mobile else 800}
    page = browser.new_page(
        locale="ru-RU",
        timezone_id="Europe/Moscow",
        service_workers="block",
        viewport=normal,
        is_mobile=mobile,
        has_touch=mobile,
        device_scale_factor=2 if mobile else 1,
        reduced_motion="reduce",
    )
    page.set_default_timeout(7000)
    page.clock.set_fixed_time(datetime(2026, 7, 15, 9, 30, tzinfo=timezone.utc))
    errors = []
    records = []
    page.on("pageerror", lambda err: errors.append(str(err)))

    def serve(route):
        # Restrict all requests to the static panel assets in this checkout.
        url = urlsplit(route.request.url)
        file = url.path.rsplit("/", 1)[-1] or "index.html"
        path = WEB / file
        if (
            route.request.method != "GET"
            or url.netloc != "router.test"
            or file.startswith(".")
            or not path.is_file()
        ):
            errors.append(url.path)
            return route.abort()
        if file == "platform.json" and stock:
            return route.fulfill(
                json={
                    "platform": "stock",
                    "model": "Xiaomi BE7000",
                    "version": "0.1.0 Preview",
                }
            )
        return route.fulfill(
            path=path,
            content_type=mimetypes.guess_type(file)[0] or "application/octet-stream",
        )

    page.route("**/*", serve)

    def action(key):
        page.locator(f'[data-action="{key}"]').first.click()

    def section(key):
        page.locator(f'nav [data-action="{key}"]').click()
        page.locator(f".grid.{key}").wait_for()

    def theme(dark):
        if page.locator("html.dark").count() != dark:
            action("theme")

    def shot(key, title):
        page.locator("#toast").wait_for(state="hidden")
        page.evaluate("document.fonts.ready")
        page.mouse.move(0, 0)
        dialog = page.locator("#modal[open]")
        login = page.locator("#login").count()
        if not dialog.count() and not login:
            page.set_viewport_size({"width": width, "height": 560})
            height = page.evaluate("document.documentElement.scrollHeight")
            page.set_viewport_size({"width": width, "height": height + 1})
            page.evaluate("window.scrollTo(0,0)")
        if dialog.count():
            assert dialog.evaluate("el=>el.scrollHeight<=el.clientHeight+1"), key
        assert not page.locator("#stayKey").count()
        assert page.evaluate("""() => [...document.querySelectorAll('input[type=password]')].every(e=>!e.value)
               && document.documentElement.scrollWidth <= innerWidth"""), key
        if not login:
            assert page.locator(
                f'[data-action="{"be" if stock else "ax"}"][aria-pressed=true]'
            ).count()
        if mobile and not dialog.count() and not login:
            assert page.evaluate("""() => document.querySelector('footer').getBoundingClientRect().bottom
                                  <=document.querySelector('nav').getBoundingClientRect().top"""), (
                key
            )
        part = key.split("-")[0]
        mode = "dark" if page.locator("html.dark").count() else "light"
        name = f"{model.lower()}-{key}-{device}-{mode}.png"
        dest = DEST / model.lower() / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        data = page.screenshot(path=dest, animations="disabled", caret="hide")
        assert not errors, errors
        records.append(
            {
                "model": model,
                "build": json.loads((WEB / "platform.json").read_text())["version"],
                "dataMode": "login" if key=="login" else "demo",
                "device": device,
                "theme": mode,
                "key": key,
                "section": SECTIONS.get(part, "Вход"),
                "title": title,
                "name": name,
                "src": dest.relative_to(DEST).as_posix(),
                "width": int.from_bytes(data[16:20], "big"),
                "height": int.from_bytes(data[20:24], "big"),
            }
        )
        if not dialog.count():
            page.set_viewport_size(normal)

    page.goto(ORIGIN + "/mango/")
    page.locator("#login").wait_for()
    shot("login", "Вход по временному ключу" if stock else "Вход в OpenWrt")
    page.goto(ORIGIN + "/mango/?demo=1")
    page.locator(".graph").wait_for()
    if stock:
        action("be")
    for dark in (False, True):
        theme(dark)
        for name, title in TITLES.items():
            section(name)
            if name == "home":
                page.locator(
                    f'[data-action=period][data-id="{"5" if dark else "1"}"]'
                ).click()
            if stock:
                title = {
                    "wifi": "Управление через штатную панель Xiaomi",
                    "net": "Маршрут IPv4 и счётчики трафика",
                    "system": "Сведения о системе в режиме чтения",
                }.get(name, title)
            shot(name, title)
    theme(mobile)
    section("home")
    page.locator('[data-action=period][data-id="15"]').click()
    shot("home-history", "Скорость WAN за 15 минут")
    section("clients")
    page.fill("#search", "iPhone")
    assert page.locator("#rows .client").count() == 1
    shot("clients-search", "Поиск по имени устройства")
    page.fill("#search", "")
    page.locator('[data-action=details][data-id="1"]').click()
    shot("clients-info", "Карточка устройства")
    if stock:
        assert not page.locator("#block").count()
        action("close")
    else:
        page.click("#block")
        page.click('[data-choice="yes"]')
        page.get_by_text("Блокировка", exact=True).wait_for()
        shot("clients-blocked", "Запрет выхода в WAN для одного клиента")
        page.locator('[data-action=details][data-id="1"]').click()
        page.get_by_text("Снять запрет Mango").wait_for()
        shot("clients-unblock", "Снятие запрета Mango")
        action("close")
        theme(not mobile)
        section("wifi")
        page.locator('[data-action=edit][data-id="1"]').click()
        page.fill("[name=ssid]", "Mango Loft 5G")
        shot("wifi-edit", "Изменение имени сети 5 ГГц")
        page.click("#edit button")
        page.locator("#countdown").wait_for()
        shot("wifi-confirm", "Подтверждение настроек в течение 90 секунд")
        page.click('[data-choice="no"]')
        page.locator("#toast").wait_for(state="hidden")
        theme(mobile)
        action("stay")
        page.locator("#stayForm").wait_for()
        shot("wifi-guest", "Выбор времени выезда")
        page.click("#stayForm button")
        page.locator("#stayKey").wait_for()
        # Close the one-time credential before taking any more screenshots.
        action("close")
        action("stay")
        page.locator("#checkout").wait_for()
        shot("wifi-active", "Продление гостевого доступа")
        page.click("#checkout")
        shot("wifi-checkout", "Подтверждение досрочного выезда")
        page.click("#revoke")
        page.get_by_text("Доступ отозван.", exact=True).wait_for()
        shot("wifi-revoked", "Гостевой доступ отозван")
        action("close")
    theme(not mobile)
    section("net")
    action("probe")
    shot("net-start", "Условия диагностики")
    page.click("#diagnose button")
    page.locator("#probeResult").wait_for()
    shot(
        "net-probe",
        "Локальная диагностика" if stock else "Проверка линии без запроса баланса",
    )
    action("close")
    if not stock:
        theme(mobile)
        action("probe")
        page.check("[name=consent]")
        page.click("#diagnose button")
        page.locator("#probeResult").wait_for()
        assert "250,3 ₽" in page.locator("#probeResult").inner_text()
        shot("net-balance", "Проверка с согласия владельца")
    page.close()
    return records


def main():
    records = []
    with sync_playwright() as pw:
        browser = pw.chromium.launch(
            executable_path=os.getenv("CHROMIUM", "/usr/bin/chromium")
        )
        for model in ("AX3600", "BE7000"):
            for mobile in (False, True):
                records.extend(capture(browser, model, mobile))
                print(
                    model, "mobile" if mobile else "desktop", len(records), flush=True
                )
        browser.close()
    assert len(records) == len({r["name"] for r in records})
    out = ROOT / "out"
    out.mkdir(exist_ok=True)
    (out / "screenshots.json").write_text(
        json.dumps(records, ensure_ascii=False, indent=2), encoding="utf-8"
    )


if __name__ == "__main__":
    main()
