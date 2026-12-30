"use strict";
const $ = (q) => document.querySelector(q);
const root = $("#root"),
  modal = $("#modal");
const demo =
  location.protocol === "file:" ||
  new URLSearchParams(location.search).get("demo") === "1" ||
  window.MANGO_DEMO === true;
const pages = {
  home: ["LayoutDashboard", "Обзор", "Обзор сети"],
  clients: ["Monitor", "Устройства", "Устройства"],
  wifi: ["Wifi", "Wi-Fi", "Сети Wi-Fi"],
  net: ["Earth", "Интернет", "Интернет и VPN"],
  system: ["Settings", "Система", "Система"],
};
const esc = (value) =>
  String(value ?? "—").replace(
    /[&<>"']/g,
    (x) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        x
      ],
  );
const icon = (key, size = 20) =>
  `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round">${ICONS[key]}</svg>`;
const btn = (action, ic, label) =>
  `<button class="icon" title="${label}" aria-label="${label}" data-action="${action}">${icon(ic)}</button>`;
const brand = () =>
  `<div class="brand"><img src="icon.svg" width="38" height="38" alt="">Mango<span>Router</span></div>`;
const fmt = (v, places = 1) =>
  v != null && Number.isFinite(+v)
    ? (+v).toLocaleString("ru-RU", { maximumFractionDigits: places })
    : "—";
const bytes = (n) => (n != null ? fmt(n / 1073741824, 2) + " ГиБ" : "—");
const elapsed = (t) =>
  t >= 0
    ? [
        Math.floor(t / 86400) + " д",
        Math.floor((t % 86400) / 3600) + " ч",
        Math.floor((t % 3600) / 60) + " мин",
      ]
        .filter((x, i) => i === 2 || !x.startsWith("0 "))
        .join(" ")
    : "—";
let platform,
  backend,
  state,
  stock = false,
  page = "home",
  last,
  samples = [],
  minutes = 1,
  search = "",
  busy = false,
  pending = false,
  toastTimer,
  connected = false,
  failure = "",
  idle = Date.now(),
  generation = 0,
  lastFull = 0;
let dark = false;
try {
  dark = localStorage.getItem("mango-theme") === "dark";
} catch {}
document.documentElement.classList.toggle("dark", dark);
function toast(message) {
  const el = $("#toast");
  clearTimeout(toastTimer);
  el.hidden = false;
  el.textContent = message;
  toastTimer = setTimeout(() => {
    el.hidden = true;
  }, 3500);
}
function renderRouter() {
  const antennas = [30, 81, 126, 178, 227, 274, 325];
  return `<svg class="unit" aria-label="Иллюстрация роутера" role="img" viewBox="0 0 360 164">
 <defs>
 <linearGradient id="mast"><stop stop-color="#0d161a"/><stop offset=".22" stop-color="#364349"/><stop offset=".53" stop-color="#1b252a"/><stop offset="1" stop-color="#050a0d"/></linearGradient>
 <linearGradient id="roof" x2=".3" y2=".94"><stop stop-color="#5c7076"/><stop offset=".39" stop-color="#3a474c"/><stop offset="1" stop-color="#121a20"/></linearGradient>
 <linearGradient id="face" x2=".12" y2="1"><stop stop-color="#192529"/><stop offset="1" stop-color="#060a0e"/></linearGradient>
 <radialGradient id="halo"><stop stop-color="#65efff"/><stop offset="1" stop-color="#2683ff" stop-opacity="0"/></radialGradient>
 <radialGradient id="shadow"><stop stop-color="#001212"/><stop offset="1" stop-color="#051712" stop-opacity="0"/></radialGradient>
 <pattern id="vent" patternUnits="userSpaceOnUse" width="3" height="2" patternTransform="skewX(-30)"><rect width="1.7" height="2" fill="#04090c"/></pattern>
 </defs>
 <ellipse cx="180" cy="144" rx="178" ry="19" fill="url(#shadow)"/>
 ${antennas
   .map((x, i) => {
     const h = i === 3 ? 2 : i === 0 || i === 6 ? 28 : 11,
       y = i === 0 || i === 6 ? 117 : 97,
       w = i === 3 ? 16 : 10;
     return `<g transform="translate(${x} ${h}) rotate(${(i - 3) * 1.4} 0 ${y - h})">
 <rect x="-${w / 2}" width="${w}" height="${y - h}" rx="2" fill="url(#mast)" stroke="#92bcb8" stroke-opacity=".26"/>
 <path d="M${-w / 2 + 1} 2v${y - h - 9}" stroke="#b6dad9" stroke-opacity=".25"/>
 <rect x="-6" y="${y - h - 13}" width="12" height="18" rx="2" fill="url(#mast)"/>
 ${i === 3 ? '<rect x="-1" y="12" width="2" height="15" fill="#ffaf42"/>' : ""}</g>`;
   })
   .join("")}
 <path d="M31 112L63 85H294L328 112Z" fill="#101619" stroke="#647679"/>
 <path d="M25 114L178 96L332 114L320 143L178 150L39 143Z" fill="url(#face)"/>
 <path d="M25 114L65 86H294L332 114L178 127Z" fill="url(#roof)"/>
 <path d="M25 114L178 126L332 114L322 130L178 141L35 130Z" fill="url(#vent)" opacity=".72"/>
 <path d="M25 114L178 126L332 114M48 98L309 98" stroke="#a0b1ba" stroke-opacity=".42" fill="none"/>
 <path d="M178 99L25 114L178 126L332 114Z" fill="url(#roof)"/>
 <path d="M25 114L178 99L332 114" fill="none" stroke="#78858a" stroke-width="1"/>
 <path d="M${stock ? "53 105L297 105" : "150 103L207 103"}" stroke="#dbb574" stroke-width="1.4"/>
 ${[168, 189].map((x) => `<ellipse cx="${x}" cy="133" rx="11" ry="9" fill="url(#halo)" opacity=".45"/><rect x="${x - 1}" y="130" rx="1" width="2" height="6" fill="#60eeff"/>`).join("")}
 </svg>`;
}
function updateSamples() {
  const t = Date.now(),
    w = state.wan;
  if (demo) {
    const pos = Math.floor(t / 3000) * 3;
    samples = Array.from({ length: 301 }, (_, i) => {
      const at = pos - 900 + i * 3;
      return {
        t: at * 1000,
        r: backend.sample(at - Math.floor(backend.start / 3000) * 3),
      };
    });
  } else {
    const dt = (t - (last?.t || 0)) / 1000;
    if (
      last &&
      dt > 0 &&
      dt <= 12 &&
      w.up &&
      last.up &&
      w.name === last.name &&
      w.rx >= last.rx &&
      w.tx >= last.tx &&
      w.rx != null &&
      w.tx != null
    )
      samples.push({
        t,
        r: [
          ((w.rx - last.rx) * 8) / dt / 1e6,
          ((w.tx - last.tx) * 8) / dt / 1e6,
        ],
      });
    else if (last) samples.push({ t, r: null });
    last = { ...w, t };
    samples = samples.filter((p) => t - p.t <= 900000);
  }
}
function graph() {
  const now = samples.at(-1)?.t || Date.now(),
    span = minutes * 60000;
  const data = samples.filter((p) => now - p.t <= span);
  const max = Math.max(0, ...data.flatMap((p) => p.r || []));
  const scale = 10 ** Math.floor(Math.log10(Math.max(0.01, max)));
  const top =
    [1, 1.2, 1.6, 2, 3, 4, 6, 8, 10, 12].find((m) => m * scale >= max * 1.04) *
    scale;
  const W = 640,
    H = 150;
  const paths = [0, 1].map((j) => {
    let prev,
      seg = "",
      out = "";
    const color = j ? "var(--orange)" : "var(--accent)";
    function emit() {
      if (prev)
        out += `<path d="${seg} L${prev.x} ${H} H${prev.start} Z" fill="url(#fill${j})"/><path d="${seg}" stroke="${color}" stroke-width="2.5" vector-effect="non-scaling-stroke" stroke-linejoin="round" fill="none"/>`;
      seg = "";
      prev = null;
    }
    for (const p of data) {
      if (!p.r) {
        emit();
        continue;
      }
      const x = W * (1 - (now - p.t) / span),
        y = H - (H * p.r[j]) / top;
      const mid = prev ? (prev.x + x) / 2 : x;
      seg += !prev
        ? `M${x} ${y}`
        : demo
          ? ` C${mid} ${prev.y} ${mid} ${y} ${x} ${y}`
          : ` L${x} ${y}`;
      prev = { x, y, start: prev?.start ?? x };
    }
    const dot = prev
      ? `<circle cx="${prev.x}" cy="${prev.y}" r="4.8" fill="${color}" stroke="var(--card)" stroke-width="2"/>`
      : "";
    emit();
    return `<linearGradient id="fill${j}" x2="0" y2="1"><stop stop-color="${color}" stop-opacity=".24"/><stop offset="1" stop-color="${color}" stop-opacity=".015"/></linearGradient>${out}${dot}`;
  });
  const rates = data.at(-1)?.r;
  return `<section class="card graph"><div class="row"><h2>Скорость WAN</h2><div class="seg">${[1, 5, 15].map((n) => `<button data-action="period" data-id="${n}" aria-pressed="${minutes === n}">${n} мин</button>`).join("")}</div></div>
 <div class="rates">${["Загрузка", "Отдача"].map((label, j) => `<div><div class="rateLabel"><span class="round ${j ? "orange" : ""}">${icon(j ? "ArrowUp" : "ArrowDown", 15)}</span>${label}</div><strong>${fmt(rates?.[j], rates?.[j] < 1 ? 3 : 1)}</strong> <small>Мбит/с</small></div>`).join("")}</div>
 <div class="plot"><div class="axis">${[4, 3, 2, 1, 0].map((n) => `<span>${fmt((top * n) / 4, 4)}</span>`).join("")}</div>
 <svg viewBox="0 0 640 150" preserveAspectRatio="none" role="img" aria-label="Скорость за ${minutes} мин">${[0, 1, 2, 3, 4].map((n) => `<path d="M0 ${(H * n) / 4}H640" stroke="var(--line)" stroke-dasharray="4 4"/>`).join("")}${paths.join("")}</svg>
 ${!rates ? `<div class="empty">${state.wan.rx == null || !state.wan.up ? "Нет активных счётчиков WAN" : "Ожидание второго замера…"}</div>` : ""}</div>
 <div class="times">${[4, 3, 2, 1, 0].map((n) => `<span>${n ? (minutes === 1 ? n * 15 + " с" : fmt((n * minutes) / 4, 2) + " мин") : "Сейчас"}</span>`).join("")}</div></section>`;
}
function router() {
  const ram = Math.round((100 * state.ramUsed) / state.ramTotal);
  return `<section class="hardware"><div class="rings"></div><div class="row"><div><h2>${stock ? "Xiaomi BE7000" : "Xiaomi AX3600"}</h2><p>${esc(state.os)}</p></div><button aria-label="О системе" class="icon" data-action="system">${icon("ArrowUpRight")}</button></div>
 ${renderRouter()}
 <div class="meters"><div>В работе<b>${elapsed(state.uptime)}</b></div><div>Память<b>${fmt(ram)} %</b></div><div title="Средняя нагрузка за минуту">Нагрузка<b>${fmt(state.load, 2)}</b></div></div></section>`;
}
function deviceIcon(name) {
  for (const [re, ic] of [
    [/iPhone|phone|pixel|android/i, "Smartphone"],
    [/iPad|tablet/i, "Tablet"],
    [/speaker/i, "Speaker"],
    [/TV/i, "Tv"],
    [/book|laptop/i, "Laptop"],
  ])
    if (re.test(name)) return ic;
  return "Monitor";
}
const tag = (text, on = true) =>
  `<span class="tag ${on ? "" : "muted"}"><i></i>${esc(text)}</span>`;
const next = (label, link) =>
  `<button class="link" data-action="${link}">${label} ${icon("ArrowRight", 16)}</button>`;
function devices() {
  const seen = new Set((state.devices || []).map((d) => d.mac));
  return [
    ...(state.devices || []),
    ...(state.blocked || [])
      .filter((m) => !seen.has(m))
      .map((mac) => ({ mac, name: "Без аренды DHCP" })),
  ];
}
function filtered() {
  return devices()
    .map((d, i) => ({ ...d, i }))
    .filter((d) =>
      [d.name, d.ip, d.mac]
        .join(" ")
        .toLowerCase()
        .includes(search.toLowerCase()),
    );
}
function rows(full) {
  const list = filtered();
  return (
    list
      .slice(0, full ? undefined : 4)
      .map((d) => {
        const blocked = state.blocked?.includes(d.mac);
        return `<div class="client ${full ? "wide" : ""}"><span class="tile">${icon(deviceIcon(d.name), 19)}</span>
 <div class="device"><b>${esc(d.name)}</b><small>${esc(d.ip)}</small></div><span class="ip">${esc(d.ip)}</span>
 ${full ? `<span class="mac">${esc(d.mac)}</span>` : ""}
 ${blocked ? tag("Блокировка", false) : state.blocked ? `<span class="allow">${icon("ShieldCheck", 16)} Без запрета</span>` : ""}
 <button class="icon" data-action="details" data-id="${d.i}" aria-label="Сведения об устройстве ${esc(d.name)}">${icon("ChevronRight", 18)}</button></div>`;
      })
      .join("") ||
    `<p>${state.devices == null ? "Таблица DHCP недоступна." : search ? "Ничего не найдено." : "Нет выданных адресов."}</p>`
  );
}
function clients(full = false) {
  return `<section class="card clients"><div class="row"><h2>Устройства <span class="count">${devices().length}</span></h2>${full ? `<button class="link" data-action="csv" ${!filtered().length ? "disabled" : ""}>${icon("Download", 16)} CSV</button>` : next("Все", "clients")}</div>
 ${full ? `<label class="search">${icon("Search", 18)}<input type="search" id="search" value="${esc(search)}" placeholder="Имя, IP или MAC" aria-label="Поиск по устройствам"></label>` : ""}
 <div id="rows">${rows(full)}</div>
 <small class="note">${stock ? "Аренды DHCP" : "Аренды DHCP и запреты Mango"}. В списке могут быть отключённые устройства.</small></section>`;
}
function wifi(full = false) {
  const networks = state.wifi || [];
  return `<section class="card wifi"><div class="row"><h2>Сети Wi-Fi</h2>${full ? "" : next("Открыть", "wifi")}</div>
 ${
   networks
     .map((n, i) => {
       const band =
         { "2g": "2,4 ГГц", "5g": "5 ГГц", "6g": "6 ГГц" }[n.band] || n.band;
       const encryption =
         {
           none: "Открытая сеть",
           psk2: "WPA2",
           sae: "WPA3",
           "sae-mixed": "WPA2/3",
         }[n.encryption] || n.encryption;
       return `<button class="network" data-action="edit" data-id="${i}"><span class="tile ${n.enabled ? "mint" : ""}">${icon(n.enabled ? "Wifi" : "WifiOff")}</span>
 <span class="ssid"><b>${esc(n.ssid)}</b><small>${esc(band)} · ${esc(encryption)}${full ? " · Канал " + esc(n.channel) : ""}</small></span>
 ${tag(!n.enabled ? "Выкл." : n.up === false ? "Радио выкл." : "Вкл.", n.enabled && n.up !== false)}${icon("ChevronRight", 16)}</button>`;
     })
     .join("") ||
   `<p>${stock ? "На BE7000 управление Wi-Fi остаётся в штатной панели Xiaomi." : state.wifi ? "В OpenWrt пока нет точек доступа. Создайте сеть в LuCI." : "Конфигурация Wi-Fi недоступна."}</p>`
 }
 <div class="hint">${icon(stock ? "LockKeyhole" : "ShieldCheck", 18)}<span>${stock ? "Надстройка работает только на чтение." : "При потере связи изменения отменятся через 90 секунд."}</span></div></section>`;
}
function details(title, lines) {
  return `<section class="card"><h2>${title}</h2><dl>${lines.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl></section>`;
}
function links(title, items) {
  if (stock)
    return `<section class="card"><h2>Управление Xiaomi</h2><p>Изменения доступны в штатном интерфейсе роутера. Mango читает локальные счётчики, настройки сети не изменяются.</p></section>`;
  return `<section class="card links"><h2>${title}</h2>${demo ? "<p>В образе AX3600 эти модули открываются в LuCI. В демо показан состав прошивки.</p>" : "<p>Откроется LuCI на этом роутере. Может потребоваться отдельный вход.</p>"}
 ${items
   .map(([ic, name, path]) => {
     const text = `${icon(ic, 19)}<b>${name}</b>`;
     return demo
       ? `<div class="tool">${text}</div>`
       : `<a class="tool" href="/cgi-bin/luci/admin/${path}" target="_blank" rel="noopener noreferrer">${text}${icon("ExternalLink", 16)}</a>`;
   })
   .join("")}</section>`;
}
function content() {
  const w = state.wan;
  switch (page) {
    case "home":
      return graph() + router() + clients() + wifi();
    case "clients":
      return clients(true);
    case "wifi":
      return (
        wifi(true) +
        (stock
          ? ""
          : `<section class="card"><h2>Гостевой Wi-Fi</h2>
          <p>Отдельная сеть Mango-Guest для одной брони. Временный пароль и отключение по времени выезда.</p>
          <button data-action="stay" class="primary">Управлять доступом</button>
          <small class="note">Требуется изолированная точка доступа на AX3600. Время берётся с вашего устройства.</small></section>`) +
        links("Расширенные настройки", [
          ["Radio", "Радиомодули, каналы и гостевая сеть", "network/wireless"],
        ])
      );
    case "net":
      return (
        details(stock ? "Маршрут IPv4" : "Подключение WAN", [
          ["Интерфейс", w.name],
          [
            "Состояние",
            w.up == null ? "Нет данных" : w.up ? "Активен" : "Отключён",
          ],
          ...(stock
            ? []
            : [
                ["Протокол", w.proto?.toUpperCase()],
                ["IP-адрес", w.ip],
              ]),
          ["Получено", bytes(w.rx)],
          ["Отправлено", bytes(w.tx)],
        ]) +
        `<section class="card"><h2>Диагностика связи</h2>
          <p>Проверим ответ роутера, состояние линии и маршрут. ${stock ? "На BE7000 доступны только локальные сведения." : "При наличии шлюза отправим ему один запрос ICMP."}</p>
          <button class="primary" data-action="probe">Проверить подключение</button></section>` +
        links("Сетевые модули", [
          ["Cable", "Интерфейсы и создание VPN", "network/network"],
          ["ShieldCheck", "Статус WireGuard", "status/wireguard"],
          ["Network", "Политики маршрутизации · PBR", "services/pbr"],
          ["Layers3", "Резервирование WAN · mwan3", "network/mwan3"],
          ["Gauge", "Управление очередями · SQM", "network/sqm"],
          ["Shield", "Фильтрация · Adblock Fast", "services/adblock-fast"],
          ["ChartSpline", "Трафик по устройствам · nlbwmon", "services/nlbw"],
        ])
      );
    case "system":
      return (
        details("О роутере", [
          ["Модель", state.model],
          ["Прошивка", state.os],
          ["Панель", platform.version],
          ["Режим", stock ? "Только чтение" : "OpenWrt"],
          ["Время работы", elapsed(state.uptime)],
          [
            "Использовано ОЗУ",
            fmt(state.ramUsed / 1048576, 0) +
              " из " +
              fmt(state.ramTotal / 1048576, 0) +
              " МиБ",
          ],
          ["Нагрузка за минуту", fmt(state.load, 2)],
        ]) +
        links("Обслуживание", [
          ["KeyRound", "Пароль и доступ", "system/admin"],
          ["HardDrive", "Копии, восстановление и прошивка", "system/flash"],
          ["Box", "Установка пакетов", "system/package-manager"],
          ["RefreshCw", "Перезагрузка", "system/reboot"],
        ]) +
        `<section class="card"><h2>Панель на телефоне</h2><p>${stock ? "Локальный адрес работает на устройстве, где открыт туннель." : "Откройте /mango/ по HTTPS с доверенным сертификатом. В меню браузера выберите «На экран Домой»."}</p><p>${stock ? "Для выхода завершите процесс надстройки и закройте туннель." : "Для обновления с сохранением Mango используйте проверенный образ Mango для AX3600. Обычный образ OpenWrt заменит панель."}</p></section>`
      );
  }
}
function nav() {
  return `<nav>${Object.entries(pages)
    .map(
      ([id, [ic, text]]) =>
        `<button data-action="${id}" ${id === page ? 'aria-current="page"' : ""}>${icon(ic, 18)}${text}</button>`,
    )
    .join("")}</nav>`;
}
function render() {
  const w = state.wan;
  const focused = document.activeElement;
  const sel =
    focused?.id === "search"
      ? [focused.selectionStart, focused.selectionEnd]
      : null;
  const focusBtn = focused?.dataset?.action;
  root.innerHTML = `<header><div class="wrap bar">${brand()}${nav()}<div class="tools">${btn("refresh", "RefreshCw", "Обновить")}${btn("theme", dark ? "Sun" : "Moon", "Сменить тему")}${demo ? "" : btn("logout", "LogOut", "Выйти")}</div></div></header>
 <main class="wrap"><div class="title"><div><h1>${pages[page][2]}</h1>${failure ? tag("Нет связи", false) : tag(w.up ? (stock ? "Маршрут IPv4" : "WAN активен") : w.up === false ? "WAN отключён" : "WAN неизвестен", !!w.up)}</div>
 ${demo ? `<div class="demobar">${icon("FlaskConical", 16)} Демо <div class="seg"><button data-action="ax" aria-pressed="${!stock}">AX3600</button><button data-action="be" aria-pressed="${stock}">BE7000</button></div></div>` : `<small>${stock ? "BE7000 · Только чтение" : "AX3600 · OpenWrt"}</small>`}</div>
 ${failure ? `<p role="alert" class="warning">${esc(failure)} Показаны последние данные.</p>` : ""}
 <div class="grid ${page}">${content()}</div>
 <footer><span>Mango Router · ${esc(platform.version)}</span><span>${demo ? "Демонстрационные данные" : failure ? "Обновление приостановлено" : "Обновлено в " + new Date().toLocaleTimeString("ru-RU")}</span></footer></main>`;
  if (sel) {
    $("#search").focus({ preventScroll: true });
    $("#search").setSelectionRange(...sel);
  } else if (focusBtn && !modal.open)
    Array.from(root.querySelectorAll("[data-action]"))
      .find(
        (e) =>
          e.dataset.action === focusBtn && e.dataset.id === focused.dataset.id,
      )
      ?.focus({ preventScroll: true });
}
function login(message = "") {
  root.innerHTML = `<main class="login"><div class="card">${brand()}<h1>${esc(platform.model)}</h1>
 <p>${stock ? "Введите ключ, который надстройка показала при запуске. Доступ только для чтения." : "Войдите с паролем root от OpenWrt. При первом запуске задайте пароль в LuCI."}</p>
 <form id="login"><label>${stock ? "Временный ключ" : "Пароль администратора"}<input type="password" autocomplete="${stock ? "off" : "current-password"}" name="secret" required maxlength="256"></label>
 <p role="alert">${esc(message)}</p><button class="primary">Войти</button></form>
 ${stock ? "" : '<a class="link" href="/cgi-bin/luci/admin/system/admin/password">Открыть LuCI ↗</a>'}</div></main>`;
  $("#login").onsubmit = async (e) => {
    e.preventDefault();
    const input = e.target.elements.secret,
      pass = input.value;
    input.value = "";
    e.target.querySelector("button").disabled = true;
    try {
      await backend.login(pass);
      await refresh(true);
      idle = Date.now();
    } catch (err) {
      await backend.logout().catch(() => {});
      login(err.message);
    }
  };
}
async function refresh(first = false, fast = false) {
  if (busy || pending || modal.open || (!first && !connected)) return;
  const epoch = generation;
  busy = true;
  try {
    const partial = fast && state && !failure && Date.now() - lastFull < 30000;
    const s = await backend.snapshot(partial ? state : null);
    if (!partial) lastFull = Date.now();
    if (epoch !== generation) return;
    state = s;
    connected = true;
    failure = "";
    updateSamples();
    render();
  } catch (e) {
    if (epoch !== generation) return;
    if (first) throw e;
    if (e instanceof AuthError) {
      logout(e.message);
      return;
    }
    failure = e.message;
    last = null;
    render();
  } finally {
    if (epoch === generation) busy = false;
  }
}
async function logout(message = "") {
  generation++;
  connected = false;
  busy = false;
  state = last = null;
  samples = [];
  page = "home";
  search = "";
  modal.close();
  modal.innerHTML = "";
  root.innerHTML = "";
  const prior = backend;
  backend = stock ? new Stock() : new OpenWrt();
  await prior.logout().catch(() => {});
  login(message);
}
async function selectDemo(be) {
  generation++;
  stock = be;
  busy = false;
  failure = "";
  samples = [];
  search = "";
  last = null;
  platform = { version: "0.1.0 Preview" };
  backend = new Demo(be);
  await refresh(true);
}
function show(title, html) {
  modal.innerHTML = `<div class="row"><h2 id="dialogTitle">${esc(title)}</h2>${pending ? "" : btn("close", "X", "Закрыть")}</div>${html}`;
  modal.setAttribute("aria-labelledby", "dialogTitle");
  if (!modal.open) modal.showModal();
}
function errMsg(error) {
  modal.querySelector("[role=alert]").textContent = error.message;
}
function edit(n) {
  show(
    "Настройки Wi-Fi",
    `<form id="edit"><label>Название сети<input name="ssid" value="${esc(n.ssid)}" maxlength="32" required></label>
 <label>Новый пароль<input name="key" type="password" autocomplete="new-password" placeholder="Оставить текущий" minlength="8" maxlength="63"></label>
 <label class="inline"><input type="checkbox" name="enabled" ${n.enabled ? "checked" : ""}>Включить точку доступа</label>
 <p>${secureModes.includes(n.encryption) ? "Текущий режим защиты сохранится." : "При задании пароля будет включена защита WPA2."} После смены Wi-Fi подключитесь заново и подтвердите настройки на этой вкладке. Для надёжности используйте кабель.</p>
 <p role="alert"></p><button class="primary">Применить на 90 секунд</button></form>`,
  );
  $("#edit").onsubmit = (e) => {
    e.preventDefault();
    const f = e.target.elements,
      ssid = f.ssid.value,
      key = f.key.value,
      on = f.enabled.checked;
    if (!key && ssid === n.ssid && on === n.enabled) {
      errMsg(Error("Настройки не изменились."));
      return;
    }
    f.key.value = "";
    change(() => backend.setWifi(n, ssid, key, on));
  };
}
function device(d) {
  const b = state.blocked?.includes(d.mac);
  const mayBlock = !stock && state.blocked != null && validMac(d.mac);
  show(
    d.name,
    `<p>IP · ${esc(d.ip)}<br>MAC · ${esc(d.mac)}</p>
 ${
   mayBlock
     ? `<p>Правило Mango ограничивает пересылку из зоны LAN в WAN по MAC-адресу. Локальная сеть останется доступной. Другие правила и VPN могут влиять на результат.</p>
 <p role="alert"></p><button id="block" class="primary">${b ? "Снять запрет Mango" : "Запретить выход в WAN"}</button>`
     : "<p>Изменение правил для этого устройства недоступно.</p>"
 }`,
  );
  if (mayBlock)
    $("#block").onclick = () => change(() => backend.block(d.mac, !b));
}
async function change(operation) {
  if (pending) return;
  if (busy || failure) {
    errMsg(Error("Обновите данные и попробуйте снова."));
    return;
  }
  pending = true;
  const button = modal.querySelector(".primary");
  button.disabled = true;
  try {
    await operation();
  } catch (e) {
    pending = false;
    button.disabled = false;
    if (e instanceof AuthError) {
      await logout(e.message);
      return;
    }
    errMsg(e);
    return;
  }
  const deadline = backend.deadline || Date.now() + waitSeconds * 1000;
  show(
    "Проверка связи",
    `<p>Проверьте подключение. Без подтверждения изменения отменятся автоматически.</p>
 <h1 id="countdown">90 с</h1><p role="alert"></p><div class="actions"><button data-choice="no">Отменить</button><button data-choice="yes" class="primary">Сохранить</button></div>`,
  );
  let resolving = false;
  const finish = async (keep, expired = false) => {
    if (resolving) return;
    resolving = true;
    try {
      if (expired && !demo) {
        clearInterval(timer);
        pending = false;
        await logout(
          "Время подтверждения истекло. Проверьте прежние настройки после входа.",
        );
        return;
      }
      await backend.resolve(keep);
      clearInterval(timer);
      pending = false;
      modal.close();
      modal.innerHTML = "";
      toast(
        expired
          ? "Время истекло. Проверьте возврат прежних настроек."
          : keep
            ? "Изменения сохранены"
            : "Изменения отменены",
      );
      await refresh();
    } catch (e) {
      if (e instanceof AuthError) {
        clearInterval(timer);
        pending = false;
        await logout(e.message);
        return;
      }
      errMsg(e);
      resolving = false;
    }
  };
  const timer = setInterval(() => {
    const left = Math.ceil((deadline - Date.now()) / 1000);
    $("#countdown").textContent = Math.max(left, 0) + " с";
    if (left <= 0) finish(false, true);
  }, 250);
  modal
    .querySelectorAll("[data-choice]")
    .forEach((b) => (b.onclick = () => finish(b.dataset.choice === "yes")));
}
function download() {
  const safe = (value) =>
    '"' +
    String(value ?? "")
      .replace(/^[\s\u0000-\u001f]*[=+\-@]/, (s) => "'" + s)
      .replaceAll('"', '""') +
    '"';
  const data = filtered().map((d) => [d.name, d.ip, d.mac].map(safe).join(";"));
  if (!data.length) return;
  const url = URL.createObjectURL(
    new Blob(["\uFEFFИмя;IP;MAC\r\n" + data.join("\r\n")], {
      type: "text/csv;charset=utf-8",
    }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = "mango-devices.csv";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
modal.oncancel = (e) => {
  if (pending) e.preventDefault();
};
modal.onclose = () => {
  if (!modal.open) modal.innerHTML = "";
};
document.addEventListener("input", (e) => {
  if (e.target.id !== "search") return;
  search = e.target.value;
  $("#rows").innerHTML = rows(true);
  $('[data-action="csv"]').disabled = !filtered().length;
});
document.addEventListener("click", async (e) => {
  const button = e.target.closest("[data-action]");
  if (!button || pending) return;
  const { action, id } = button.dataset;
  if (Object.hasOwn(pages, action)) {
    search = "";
    page = action;
    render();
    window.scrollTo(0, 0);
    return;
  }
  if (failure && ["edit", "details"].includes(action)) {
    toast("Сначала восстановите подключение.");
    return;
  }
  switch (action) {
    case "probe":
      diagnose();
      break;
    case "stay":
      if (!stock) openStay();
      break;
    case "theme":
      dark = !dark;
      document.documentElement.classList.toggle("dark", dark);
      try {
        localStorage.setItem("mango-theme", dark ? "dark" : "light");
      } catch {}
      render();
      break;
    case "refresh":
      if (!busy) {
        await refresh();
        if (connected) toast(failure || "Данные обновлены");
      }
      break;
    case "period":
      minutes = +id;
      render();
      break;
    case "logout":
      logout();
      break;
    case "close":
      modal.close();
      break;
    case "edit":
      if (!stock) edit(state.wifi[id]);
      break;
    case "details":
      device(devices()[id]);
      break;
    case "csv":
      download();
      break;
    case "ax":
    case "be":
      if (demo && stock !== (action === "be"))
        await selectDemo(action === "be");
      break;
  }
});
async function start() {
  if (window !== window.top)
    throw Error("Откройте панель в отдельной вкладке.");
  if (demo) await selectDemo(false);
  else {
    platform = await jsonRequest("platform.json");
    if (!["stock", "openwrt"].includes(platform.platform))
      throw Error("Неизвестная платформа.");
    stock = platform.platform === "stock";
    backend = stock ? new Stock() : new OpenWrt();
    login();
    if (
      !stock &&
      location.protocol === "https:" &&
      "serviceWorker" in navigator
    )
      navigator.serviceWorker.register("./sw.js").catch(() => {});
  }
  for (const event of ["pointerdown", "keydown"])
    document.addEventListener(event, () => (idle = Date.now()));
  function tick() {
    if (!connected || pending) return;
    if (!demo && Date.now() - idle > 600000) {
      logout("Сеанс завершён после 10 минут бездействия.");
      return;
    }
    if (!document.hidden) refresh(false, true);
  }
  setInterval(tick, demo ? 3000 : 5000);
  document.addEventListener("visibilitychange", tick);
}
start().catch((err) => {
  root.innerHTML = `<main class="login"><section class="card">${brand()}<p>${esc(err.message)}</p><a class="link" href="./">Повторить</a></section></main>`;
});
