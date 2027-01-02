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
  lastFull = 0, lastSuccess = 0, rateFactor = 1, frozen = null, slowPoll = false;
let dark = false;
try {
  dark = localStorage.getItem("mango-theme") === "dark";
} catch {}
document.documentElement.classList.toggle("dark", dark);
function toast(message) {
  if(wall)return;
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
// No MAC, address or chosen name leaves the current tab.
const household = {
  notes:new Map(), compare:new Set(), known:null, onlyNew:false,
  reset(){this.notes.clear();this.compare.clear();this.known=null;this.onlyNew=false;},
  observe(devs){
    if(!this.known && Array.isArray(devs))this.known=new Set(devs.map(d=>d.mac));
  },
  summary(){
    const entries=devices(), groups=new Map(),address=new Map();
    const unseen=entries.filter(d=>d.ip&&validMac(d.mac)&&this.known&&!this.known.has(d.mac));
    for(const d of entries){
      const note=this.notes.get(d.mac);
      if(note?.room){
        if(!groups.has(note.room))groups.set(note.room,[]);
        groups.get(note.room).push(note.name||d.name);
      }
      if(d.ip){
        if(!address.has(d.ip))address.set(d.ip,new Set());
        address.get(d.ip).add(d.mac);
      }
    }
    const pinned=[...this.compare].map(mac=>{
      const d=entries.find(x=>x.mac===mac);
      return `<div><b>${esc(this.notes.get(mac)?.name||d?.name||"Нет записи")}</b><br>${esc(mac)}<br>${esc(d?.ip||"IP неизвестен")}<br>${state.blocked?.includes(mac)?"WAN запрещён":"Статус по DHCP"}</div>`;
    });
    const speeds=[...this.compare].map(mac=>{
      const d=entries.find(x=>x.mac===mac), speed=stock?null:Telemetry.clientMbps(mac);
      return esc(this.notes.get(mac)?.name||d?.name||mac)+" · "+(speed===null?"нет замера":fmt(speed,3)+" Мбит/с");
    });
    return `<div class="seg" style="display:flex;flex-wrap:wrap"><button data-action="unseen" aria-pressed="${this.onlyNew}">Новые с начала сеанса · ${unseen.length}</button>
    <button data-action="known" ${unseen.length?"":"disabled"}>Все знакомы</button>${pinned.length?'<button data-action="unpin">Снять сравнение</button>':""}</div>
    ${pinned.length?`<p id="speedCompare"><b>Wi-Fi · приём и передача</b><br>${speeds.join("<br>")}</p><div class="pair">${pinned.join("")}</div>`:""}
    ${[...address].filter(([,macs])=>macs.size>1).map(([ip,macs])=>`<p class="warning">Проверьте совпадение IP · ${esc(ip)} · ${esc([...macs].join(", "))}</p>`).join("")}
    ${[...groups].map(([room,items])=>`<p><b>${esc(room)}</b> · ${esc(items.join(", "))}</p>`).join("")}`;
  },
  editor(d){
    if(!validMac(d.mac))return;
    const note=this.notes.get(d.mac)||{};
    modal.insertAdjacentHTML("beforeend",`<form id="household">
      <p>Пометки действуют до выхода из этой вкладки. Правила доступа устанавливаются на каждый MAC отдельно.</p>
      ${stock?"":`<label>Домашнее имя<input name="nickname" maxlength="48" value="${esc(note.name||"")}"></label>
        <label>Комната<input name="room" maxlength="48" value="${esc(note.room||"")}"></label>
        <label>Связать с другим адресом устройства<select name="linked"><option value="">Без связи</option>
        ${[...new Set([...devices().map(x=>x.mac),note.linked])].filter(m=>validMac(m)&&m!==d.mac).map(m=>`<option ${m===note.linked?"selected":""}>${esc(m)}</option>`).join("")}</select></label>`}
      <label><input name="pinClient" type="checkbox" ${this.compare.has(d.mac)?"checked":""}> Сравнить на вкладке устройств (до двух)</label>
      <p role="alert"></p><button>Сохранить и отметить знакомым</button></form>`);
    if(!stock&&this.known?.has(d.mac)){
      modal.insertAdjacentHTML("beforeend",'<button id="rmClient">Убрать из знакомых и удалить пометки</button><p role="status" id="routeWarning"></p>');
      $("#rmClient").onclick=()=>{
        if(note.linked)this.notes.set(note.linked,{...this.notes.get(note.linked),linked:""});
        this.known.delete(d.mac);this.notes.delete(d.mac);this.compare.delete(d.mac);
        $("#household").remove();$("#rmClient").remove();
        const uses=state.routing?.rules?.filter(x=>x.ip===d.ip)||[];
        $("#routeWarning").textContent="Локальные отметки удалены. "+(uses.length?"Проверьте оставшиеся назначения PBR · "+uses.map(x=>x.via).join(", ")+". Они продолжат действовать для этого IP.":"Правила маршрутизации не менялись. Сверьте оставшиеся назначения PBR в LuCI.");
        render();
      }
    }
    $("#household").onsubmit=e=>{
      e.preventDefault();
      const f=e.target.elements;
      if(f.pinClient.checked&&!this.compare.has(d.mac)&&this.compare.size>=2){
        e.target.querySelector("[role=alert]").textContent="Уберите один адрес из сравнения.";return;
      }
      if(!stock){
        const other=f.linked.value;
        if(other&&this.notes.get(other)?.linked&&this.notes.get(other).linked!==d.mac){
          e.target.querySelector("[role=alert]").textContent="Адрес уже связан. Сначала удалите прежнюю связь.";return;
        }
        if(note.linked)this.notes.set(note.linked,{...this.notes.get(note.linked),linked:""});
        if(other)this.notes.set(other,{...this.notes.get(other),linked:d.mac});
        this.notes.set(d.mac,{name:f.nickname.value.trim(),room:f.room.value.trim(),linked:other});
      }
      this.known?.add(d.mac);
      if(f.pinClient.checked)this.compare.add(d.mac);else this.compare.delete(d.mac);
      modal.close();render();
    };
  }
};
let fixedMbps=0;
// Rates describe the interval ending at t. Never interpolate through a lost sample.
function summarize(series,from,to){
  const total=[0,0],speeds=[];
  let ms=0;
  for(const p of series){
    if(!p.r||!p.duration)continue;
    const dt=Math.min(to,p.t)-Math.max(from,p.t-p.duration);
    if(dt<=0)continue;
    ms+=dt;
    speeds.push(p.r[0]);
    for(const j of [0,1])total[j]+=p.r[j]*dt;
  }
  return {ms,coverage:ms/(to-from),mb:total.map(v=>v/8000),avg:ms?total.map(v=>v/ms):null,speeds};
}
function trafficTools(){
  const series=(frozen||samples).slice();
  const end=series.at(-1)?.t||Date.now();
  show("Нагрузка на WAN",`<p>Последние ${minutes} мин. Объём в десятичных МБ только за измеренные интервалы. Диапазоны задаются в секундах до последнего замера.</p>
    <form id="trafficTools">
    ${[["a","Начало A",minutes*60],["b","Конец A",minutes*30],["c","Начало Б",minutes*30],["d","Конец Б",0]].map(([k,label,v])=>`<label>${label}<input name="${k}" type="number" min="0" max="${minutes*60}" required value="${v}"></label>`).join("")}
    <label>Размер файла, МБ<input name="mb" type="number" value="100" min="0.01" max="100000000" step="any" required></label>
    <label>Верх графика в Мбит/с (0 — авто)<input name="top" type="number" value="${fixedMbps}" min="0" max="1000000" step=".01" required></label>
    <div id="analysis" role="status"></div><button class="primary">Сохранить масштаб</button></form>`);
  const form=$("#trafficTools");
  const draw=()=>{
    const f=form.elements;
    const rows=[[f.a,f.b],[f.c,f.d]].map(([start,stop],i)=>{
      if(+start.value<=+stop.value)return "Начало должно быть раньше конца.";
      const r=summarize(series,end-1000*start.value,end-1000*stop.value);
      return (i?"Б":"А")+" · покрытие "+fmt(100*r.coverage,1)+" % · "+(r.avg?r.avg.map(v=>fmt(v/rateFactor,3)).join(" / ")+" "+rateUnit():"нет измерений");
    });
    const whole=summarize(series,end-minutes*60000,end);
    const rates=summarize(series,end-60000,end).speeds;
    const time=v=>v>0?fmt(8*Number(f.mb.value)/v,1)+" с":"не определено";
    $("#analysis").textContent=`За период · ${whole.ms?whole.mb.map(v=>fmt(v,2)).join(" / ")+" МБ":"нет данных"}, покрытие ${fmt(100*whole.coverage,1)} %\n${rows.join("\n")}\nПо наблюдаемой загрузке за минуту · ${rates.length?time(Math.max(...rates))+" — "+time(Math.min(...rates)):"нет данных"}. Активность WAN не определяет предел тарифа.`;
  };
  form.oninput=draw;draw();
  form.onsubmit=e=>{e.preventDefault();fixedMbps=+form.elements.top.value;modal.close();render();};
}

function updateSamples() {
  const t = Date.now(),
    w = state.wan;
  if (demo) {
    const pos = Math.floor(t / 3000) * 3;
    samples = Array.from({ length: 301 }, (_, i) => {
      const at = pos - 900 + i * 3;
      return {
        t: at * 1000, duration:3000,
        r: backend.sample(at - Math.floor(backend.start / 3000) * 3),
      };
    });
  } else {
    const dt = (t - (last?.t || 0)) / 1000;
    if (
      last &&
      dt > 0 &&
      dt <= (slowPoll ? 40 : 12) &&
      w.up &&
      last.up &&
      w.name === last.name &&
      w.rx >= last.rx &&
      w.tx >= last.tx &&
      [w.rx,w.tx,last.rx,last.tx].every(v=>Number.isFinite(v) && v >= 0)
    )
      samples.push({
        t, duration:t-last.t,
        r: [
          ((w.rx - last.rx) * 8) / dt / 1e6,
          ((w.tx - last.tx) * 8) / dt / 1e6,
        ],
      });
    else if (last || samples.at(-1)?.r) samples.push({ t, r: null });
    last = { ...w, t };
    samples = samples.filter((p) => t - p.t <= 900000);
  }
}
function graph() {
  const series = frozen || samples, now = series.at(-1)?.t || Date.now(),
    span = minutes * 60000;
  const data = series.filter((p) => now - p.t <= span)
    .map(p=>({t:p.t,r:p.r?.map(v=>v/rateFactor)}));
  const max = Math.max(0, ...data.flatMap((p) => p.r || []));
  const scale = 10 ** Math.floor(Math.log10(Math.max(0.01, max)));
  const top = fixedMbps/rateFactor ||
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
        out += `<path d="${seg} L${prev.x} ${H} H${prev.start} Z" fill="url(#fill${j})"/><path d="${seg}" data-trace="${j?"up":"down"}" stroke="${color}" stroke-width="2.5" ${j?'stroke-dasharray="7 4"':""} vector-effect="non-scaling-stroke" stroke-linejoin="round" fill="none"/>`;
      seg = "";
      prev = null;
    }
    for (const p of data) {
      if (!p.r) {
        emit();
        continue;
      }
      const x = W * (1 - (now - p.t) / span),
        y = Math.max(0,H - (H * p.r[j]) / top);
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
 <div class="rates">${["Загрузка", "Отдача"].map((label, j) => `<div><div class="rateLabel"><span class="round ${j ? "orange" : ""}">${icon(j ? "ArrowUp" : "ArrowDown", 15)}</span>${label}<span aria-hidden="true" class="sampleLine ${j?'broken':''}"></span></div><strong>${fmt(rates?.[j], rates?.[j] < 1 ? 3 : 1)}</strong> <small>${rateUnit()}</small></div>`).join("")}</div>
 ${stock && state.wan.name?.startsWith("br")?'<small>Мост · возможен локальный трафик.</small>':""}
 ${!stock && state.dualStack?`<small>${state.dualStack.map((up,i)=>(i?"WAN6":"WAN")+" · "+(up==null?"нет данных":up?"активен":"отключён")).join(" / ")}</small>`:""}
 <div class="plot"><div class="axis">${[4, 3, 2, 1, 0].map((n) => `<span>${fmt((top * n) / 4, 4)}</span>`).join("")}</div>
 <svg viewBox="0 0 640 150" preserveAspectRatio="none" role="img" aria-label="Скорость за ${minutes} мин. Загрузка сплошной линией, отдача пунктиром.">${[0, 1, 2, 3, 4].map((n) => `<path d="M0 ${(H * n) / 4}H640" stroke="var(--line)" stroke-dasharray="4 4"/>`).join("")}${paths.join("")}${Companion.marker(now,span)}</svg>
 ${!rates ? `<div class="empty">${state.wan.rx == null || !state.wan.up ? "Нет активных счётчиков WAN" : "Ожидание второго замера…"}</div>` : ""}</div>
 ${Companion.marker(now,span) ? `<small>${esc(Companion.label())}</small>` : ""}
 <div class="times">${[4, 3, 2, 1, 0].map((n) => `<span>${n ? (minutes === 1 ? n * 15 + " с" : fmt((n * minutes) / 4, 2) + " мин") : frozen ? "Пауза" : "Сейчас"}</span>`).join("")}</div>
 <div class="seg" style="display:flex;flex-wrap:wrap;gap:4px">
 <button data-action="freeze">${frozen ? "Продолжить" : "Пауза"}</button>
 <button data-action="units">${rateFactor===1 ? "В МБ/с" : "В Мбит/с"}</button>
 <button data-action="history">Таблица</button><button data-action="traffic">Объём и сравнение</button></div>
 <small class="note">Опрос каждые ${slowPoll?30:demo?3:5} с в активной вкладке. ${fixedMbps?"Шкала закреплена"+(max>top?" · пик выше шкалы":""):""}</small></section>`;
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
  `<span class="tag ${on ? "" : "muted"}" data-state="${on==null?'missing':on?'ok':'warning'}"><span class="stateMark" aria-hidden="true">${on==null?'?':on?'✓':'!'}</span>${esc(text)}</span>`;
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
    .filter(d=>!household.onlyNew||(d.ip&&validMac(d.mac)&&household.known&&!household.known.has(d.mac)))
    .filter((d) =>
      [d.name, d.ip, d.mac, household.notes.get(d.mac)?.room,household.notes.get(d.mac)?.name]
        .join(" ")
        .toLowerCase()
        .includes(search.toLowerCase()) ||
        (/^[a-f0-9]{4,12}$/i.test(search) && d.mac?.replaceAll(":","").toLowerCase().endsWith(search.toLowerCase())),
    );
}
function octets(ip) {
  const a=String(ip).split(".");
  return a.length===4&&a.every(n=>/^([1-9]\d?\d?|0)$/.test(n)&&+n<256)?a.join(" точка "):"";
}
const ipText=ip=>octets(ip)?`<span aria-hidden="true">${ip}</span><span class="sr-status">${octets(ip)}</span>`:esc(ip);
function readButton(ip,lan) {
  const parts=String(lan).split("/"),bits=parts[1];
  let text=octets(ip),note="";
  if(parts.length===2&&octets(parts[0])&&/^(?:[12]?\d|3[0-2])$/.test(bits)){
    const mask=[0,8,16,24].map(n=>256-2**(8-Math.min(8,Math.max(0,bits-n)))).join(".");
    text+=(text?". ":"")+"Маска локальной сети "+octets(mask);
    note="<p>Маска LAN · "+mask+"</p>";
  }
  return text?note+`<button class="link" data-action="read" data-say="${text}">Читать по частям</button>`:"";
}
let speaking;
function quiet(){
  if(speaking) speechSynthesis.cancel();
  speaking=null;
}
function readAddress(button){
  quiet();
  const text=button.dataset.say;
  if(!modal.open)show("Чтение адреса","<output id=spoken></output>");
  if(!$("#spoken"))button.insertAdjacentHTML("afterend","<output id=spoken></output>");
  const out=$("#spoken");
  const voice=window.speechSynthesis?.getVoices().find(v=>v.localService&&/^ru(-|$)/i.test(v.lang));
  out.textContent=text;
  if(!voice){
    const hint=document.createElement("small");
    hint.textContent=" Локальный русский голос недоступен. Используйте экранный диктор.";
    out.append(hint);
    return;
  }
  try{
    speaking=new SpeechSynthesisUtterance(text);
    speaking.voice=voice;
    speaking.lang="ru-RU";
    speaking.rate=.85;
    out.setAttribute("aria-live","off");
    speechSynthesis.speak(speaking);
  }catch{quiet()}
}
function rows(full) {
  const list = filtered();
  return (
    list
      .slice(0, full ? undefined : 4)
      .map((d) => {
        const blocked = state.blocked?.includes(d.mac);
        return `<div class="client ${full ? "wide" : ""}"><span class="tile">${icon(deviceIcon(d.name), 19)}</span>
 <div class="device"><b>${esc(household.notes.get(d.mac)?.name||d.name)}${d.expiry!=null&&d.expiry<=Date.now()&&!d.sources?.includes("Wi-Fi")?" · Статус неизвестен":""}</b><small>${ipText(d.ip)}</small><span class="device-hint" id="source${d.i}">${esc(Telemetry.reason(d))}</span></div><span class="ip">${ipText(d.ip)}</span>
 ${full ? `<span class="mac">${esc(d.mac)}</span>` : ""}
 ${blocked ? tag("Блокировка", false) : state.blocked ? `<span class="allow">${icon("ShieldCheck", 16)} Без запрета</span>` : ""}
 <button class="icon" data-action="details" data-device="${esc(validMac(d.mac)?d.mac:d.ip)}" data-id="${d.i}" aria-label="Сведения об устройстве ${esc(d.name)}" aria-describedby="source${d.i}" aria-haspopup="dialog">${icon("ChevronRight", 18)}</button></div>`;
      })
      .join("") ||
    `<p>${state.devices == null ? "Таблица DHCP недоступна." : search ? "Ничего не найдено." : "Нет выданных адресов."}</p>`
  );
}
function clients(full = false) {
  return `<section class="card clients"><div class="row"><h2>Устройства <span class="count">${devices().length}</span></h2>${full ? `<button class="link" data-action="csv" ${!filtered().length ? "disabled" : ""}>${icon("Download", 16)} CSV</button>` : next("Все", "clients")}</div>
 ${full ? `<label class="search">${icon("Search", 18)}<input type="search" id="search" value="${esc(search)}" placeholder="Имя, IP или MAC" aria-label="Поиск по устройствам"></label>` : ""}
 ${full?household.summary():""}<div id="rows">${rows(full)}</div>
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
       const wait=state.telemetry?.channels?.some(c=>c.ap===(n.port||n.id)&&c.listening);
      return `<button class="network" ${state.telemetry?.vitals?.readOnly?"disabled":""} data-action="edit" data-id="${i}"><span class="tile ${n.enabled ? "mint" : ""}">${icon(n.enabled ? "Wifi" : "WifiOff")}</span>
 <span class="ssid"><b>${esc(n.ssid)}</b><small>${esc(band)} · ${esc(encryption)}${full ? " · Канал " + esc(n.channel) : ""}${wait?" · DFS, поиск радара перед вещанием":""}</small></span>
 ${wait ? tag("Ожидание",false) : tag(!n.enabled ? "Выкл." : n.up === false ? "Радио выкл." : n.up===true ? "Вкл." : "Нет данных", n.enabled ? n.up : false)}${icon("ChevronRight", 16)}</button>`;
     })
     .join("") ||
   `<p>${stock ? "На BE7000 управление Wi-Fi остаётся в штатной панели Xiaomi." : state.wifi ? "В OpenWrt пока нет точек доступа. Создайте сеть в LuCI." : "Конфигурация Wi-Fi недоступна."}</p>`
 }
 <div class="hint">${icon(stock ? "LockKeyhole" : "ShieldCheck", 18)}<span>${stock ? "Надстройка работает только на чтение." : "При потере связи изменения отменятся через 90 секунд."}</span></div></section>`;
}
function details(title, lines,after="") {
  return `<section class="card"><h2>${title}</h2><dl>${lines.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl>${after}</section>`;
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
      return Guide.home({graph,router,clients,wifi});
    case "clients":
      return clients(true)+Guide.devices();
    case "wifi":
      return (
        wifi(true) + WifiGuard.card() +
        (stock?"":Guide.wireless()) +
        (stock
          ? ""
          : `<section class="card"><h2>Гостевой Wi-Fi</h2>
          <p>Брони A и B обслуживают разные изолированные точки. Временный пароль и отключение по времени выезда.</p>
          <button data-action="stay" class="primary">Управлять доступом</button><button data-action="stayB" class="link">Вторая бронь · B</button>
          <button data-action="stayPlan" class="link">Занятость обеих сетей</button>
          <small class="note">Требуется изолированная точка доступа на AX3600. Время берётся с вашего устройства.</small></section>`) +
        links("Расширенные настройки", [
          ["Radio", "Радиомодули, каналы и гостевая сеть", "network/wireless"],
        ])
      );
    case "net":
      return (
        '<section class="card"><h2>Провайдер</h2><p>Отметить аварию и сравнить тариф с замерами по кабелю.</p><button class="primary" data-action="bot">Связь с Super Bot</button></section>'+
        (stock?"":'<section class="card"><h2>Состояние оборудования</h2><p>Эфир, повторные передачи, загрузка ядер и WireGuard.</p><button data-action="meters" class="primary">Счётчики AX3600</button><button class="link" data-action="profiles">Профили AX3600</button><button class="link" data-action="accounting">История и тарифы</button></section>')+
        Guide.link()+
        `<section class="card pentry"><h2>Планировщик сети</h2><p>Проверьте адреса, эфир, маршруты и лимиты без изменения настроек.</p><button data-action="planner" class="primary">Открыть планировщик</button></section>` +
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
          ...(!stock ? ["WAN (IPv4)", "WAN6 (IPv6)"].map((label,i) => [label,
            state.dualStack?.[i] == null ? "Нет данных" : state.dualStack[i] ? "Активен" : "Отключён"]) : []),
          ...(/^(10\.|172\.(1[6-9]|2[0-9]|3[01])\.|192\.168\.|100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.)/.test(w.ip)
            ? [["Адрес WAN", "Возможен дополнительный NAT. Входящие соединения могут быть ограничены."]] : []),
          ...(stock && w.name?.startsWith("br") ? [["Мост", "Счётчик может включать локальный трафик."]] : []),
          ["Получено", bytes(w.rx)],
          ["Отправлено", bytes(w.tx)],
        ],stock?"":readButton(w.ip,state.profileNet?.lan)) +
        `<section class="card"><h2>Диагностика связи</h2>
          <p>Проверим ответ роутера, состояние линии и маршрут. ${stock ? "На BE7000 доступны только локальные сведения." : "При наличии шлюза отправим ему один запрос ICMP."}</p>
          <button class="primary" data-action="quickprobe">Проверить подключение</button>
          <button class="link" data-action="probe" aria-keyshortcuts="Alt+Shift+L">Выбрать параметры проверки</button>
          <button class="link" data-action="wall">Настенный экран</button>
          <p>Команда «Проверить подключение» запускает проверку без баланса. Alt + Shift + L открывает параметры.</p>
          <p>Файл для поддержки без имён, адресов, паролей и баланса.</p>
          <button data-action="report" class="primary" ${failure ? "disabled" : ""}>Просмотреть отчёт</button><button class="link" data-action="incident">Журнал WAN</button></section>` +
        links("Сетевые модули", [
          ["Cable", "Интерфейсы и создание VPN", "network/network"],
          ["ShieldCheck", "Статус WireGuard", "status/wireguard"],
          ["Network", "Политики маршрутизации · PBR", "services/pbr"],
          ["Layers3", "Резервирование WAN · mwan3", "network/mwan3"],
          ["Gauge", "Управление очередями · SQM", "network/sqm"],
          ["Shield", "Фильтрация · Adblock Fast", "services/adblock-fast"],
          ...(platform.lite?[]:[["ChartSpline", "Трафик по устройствам · nlbwmon", "services/nlbw"]]),
        ])
      );
    case "system":
      return (
        Guide.system() +
        systemVitals() +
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
          ...(stock && state.cores>0 ? [["На одно ядро из "+state.cores,fmt(state.load/state.cores,3)]]:[]),
          ...(stock && Number.isFinite(state.readMs) ? [["Сбор данных",fmt(state.readMs/(slowPoll?300:50),2)+" % интервала"+(state.readMs>2500&&!slowPoll?" · включите экономный режим":"")]]:[]),
        ]) +
        `<section class="card"><h2>Наблюдение</h2><p>Автообновление каждые ${slowPoll ? 30 : demo ? 3 : 5} с в открытой вкладке.</p>
         <button class="primary" data-action="poll">${slowPoll ? "Обычный режим" : "Экономный режим"}</button></section>` +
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
let previousHeader, wanAnnouncement, lastAnnouncement, wall=false;
let wallClock, spare;
function setTime(){
  const clock=$(".wall time");
  if(clock)clock.textContent=new Date().toLocaleTimeString("ru-RU");
}
function announceWAN(status) {
  const region=$("#wanStatus");
  if (status===lastAnnouncement) return;
  lastAnnouncement=status;
  clearTimeout(wanAnnouncement);
  if (!region.textContent) region.textContent=status;
  else wanAnnouncement=setTimeout(()=>{
    if (region.textContent!==status) region.textContent=status;
  },350);
}
document.addEventListener("keydown", event=>{
  if(event.code==="KeyL"&&event.altKey&&event.shiftKey&&!event.repeat&&!modal.open)
    root.querySelector('[data-action="probe"]')?.click();
  if (event.key==="Enter" && event.repeat && modal.open) event.preventDefault();
},true);
function render() {
  const w = state.wan;
  const status=failure?"Нет связи с роутером":w.up===true?"WAN активен":w.up===false?"WAN отключён":"Статус WAN неизвестен";
  if(wall) {
    if(!$(".wall")){
      root.innerHTML='<main class="wrap wall"><time></time><p></p><p></p><p></p>'+
        (demo?'<small>Демонстрация</small>':'')+'<button class="primary" data-action="wall">Вернуться к панели</button></main>';
      setTime();
    }
    const [line,power,backup]=root.querySelectorAll(".wall p");
    const link=failure?status:stock?(w.up==null?"нет данных":w.up?"есть маршрут IPv4":"нет маршрута IPv4"):
      w.carrier===false?"нет сигнала WAN":status;
    line.textContent="Линия · "+link;
    power.textContent="Питание · "+(failure?"неизвестно":"роутер отвечает")+' (без датчика)';
    const names=state.profileNet?.externalNames;
    backup.textContent="Резерв · "+(failure||!spare||!names?"нет данных":names.includes(spare)?"есть маршрут":"маршрут не виден");
    announceWAN(status);
    return;
  }
  const focused = document.activeElement;
  const sel =
    focused?.id === "search"
      ? [focused.selectionStart, focused.selectionEnd]
      : null;
  const focusBtn = focused?.dataset?.action;
  const header = `<header><div class="wrap bar">${brand()}${nav()}<div class="tools">${btn("refresh", "RefreshCw", "Обновить")}${btn("theme", dark ? "Sun" : "Moon", "Сменить тему")}${demo ? "" : btn("logout", "LogOut", "Выйти")}</div></div></header>`;
  const main = `<main class="wrap"><div class="title"><div><h1>${pages[page][2]}</h1>${failure ? tag("Нет связи", false) : tag(w.up ? (stock ? "Маршрут IPv4" : "WAN активен") : w.up === false ? "WAN отключён" : "WAN неизвестен", w.up)}</div>
 ${demo ? `<div class="demobar">${icon("FlaskConical", 16)} Демо <div class="seg"><button data-action="ax" aria-pressed="${!stock}">AX3600</button><button data-action="be" aria-pressed="${stock}">BE7000</button></div></div>` : `<small>${stock ? "BE7000 · Только чтение" : "AX3600 · OpenWrt"}</small>`}</div>
 ${failure ? `<p class="warning">${esc(failure)} Последний ответ в ${new Date(lastSuccess).toLocaleTimeString("ru-RU")}. ${esc(Telemetry.stamp())}</p>` : ""}
 ${Guide.bar()}
 <div class="grid ${page}">${Guide.masked?Guide.privatePage():content()}</div>
 <footer><span>Mango Router · ${esc(platform.version)}</span><span>${demo ? "Демонстрационные данные" : failure ? "Обновление приостановлено" : "Обновлено в " + new Date(lastSuccess).toLocaleTimeString("ru-RU")}</span></footer></main>`;
  // Retain focus on the same element during polling. Re-focusing a new
  // control can interrupt an announcement and read the navigation on every tick.
  if (header === previousHeader && root.firstElementChild?.matches("header") &&
      root.lastElementChild?.matches("main")) {
    root.lastElementChild.outerHTML = main;
  } else {
    root.innerHTML = header + main;
    previousHeader = header;
  }
  Guide.bind();
  if (sel&&$("#search")) {
    $("#search").focus({ preventScroll: true });
    $("#search").setSelectionRange(...sel);
  } else if (focusBtn && !focused.isConnected && !modal.open)
    Array.from(root.querySelectorAll("[data-action]"))
      .find(
        (e) =>
          e.dataset.action === focusBtn && (focused.dataset.device ?
            e.dataset.device===focused.dataset.device : e.dataset.id === focused.dataset.id),
      )
      ?.focus({ preventScroll: true });
  announceWAN(status);
}
let unresolvedChange=null;
async function reviewIfDue(epoch) {
  if(!unresolvedChange || Date.now()<unresolvedChange.after || stock || demo)return;
  const plan=unresolvedChange;
  const now=await backend.config(plan.config);
  if(epoch!==generation || plan!==unresolvedChange)return;
  unresolvedChange=null;
  toast(compareApplied(plan,now));
}
function login(message = "") {
  wall=false;
  clearTimeout(wanAnnouncement);
  lastAnnouncement=undefined;
  $("#wanStatus").textContent="";
  root.innerHTML = `<main class="login"><div class="card">${brand()}<h1>${esc(platform.model)}</h1>
 <p>${stock ? "Введите ключ, который надстройка показала при запуске. Доступ только для чтения." : "Войдите с паролем root от OpenWrt. При первом запуске задайте пароль в LuCI."}</p>
 <form id="login"><label>${stock ? "Временный ключ" : "Пароль администратора"}<input type="password" autocomplete="${stock ? "off" : "current-password"}" name="secret" required maxlength="256"></label>
 <p role="alert">${esc(message)}</p><button class="primary">Войти</button></form>
 ${stock ? "" : '<a class="link" href="/cgi-bin/luci/admin/system/admin/password">Открыть LuCI ↗</a>'}</div></main>`;
  if (!stock && location.protocol === "https:" && navigator.serviceWorker)
    navigator.serviceWorker.register("./sw.js").then(installControls).catch(()=>{});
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
  if (busy || pending || (modal.open && !$("#guardView")) || (!first && !connected)) return;
  const epoch = generation;
  busy = true;
  try {
    const partial = fast && state && !failure && Date.now() - lastFull < 30000;
    const started=performance.now();
    let s;
    try {s=await backend.snapshot(partial ? state : null);}
    catch(error){
      if(epoch===generation)Incidents.add(undefined,null,!partial);
      throw error;
    }
    if(epoch===generation)Incidents.add(s.wan?.up,performance.now()-started,!partial);
    if(epoch===generation && !partial && unresolvedChange){
      await reviewIfDue(epoch);
    }
    if (epoch !== generation) return;
    if(wall&&!partial&&!stock){
      let name;
      try{name=demo?"wwan":(await backend.config("mwan3")).mango_spare?.interface;}
      catch(e){if(e instanceof AuthError)throw e;}
      if(epoch!==generation)return;
      spare=name;
    }
    lastSuccess = Date.now();
    if (!partial) lastFull = lastSuccess;
    if(partial) s.guard=state.guard;
    Guide.demoAdjust(s);
    state = s;
    Guide.observe(s);
    if(!stock&&!partial){
      WifiGuard.observe(s);
      Telemetry.observe(s);
      const notes=Accounting.observe(s);
      if(!Guide.masked&&notes.length)toast(notes.join(" · "));
    }
    if(!partial)household.observe(s.devices);
    connected = true;
    failure = "";
    updateSamples();
    render();
    if (!partial) WifiGuard.update();
  } catch (e) {
    if (epoch !== generation) return;
    if (first) throw e;
    if (e instanceof AuthError) {
      logout(e.message);
      return;
    }
    failure = e.message;
    last = null;
    WifiGuard.gap();
    render();
    WifiGuard.update();
  } finally {
    if (epoch === generation) busy = false;
  }
}
async function logout(message = "") {
  clearInterval(wallClock);
  spare=null;
  generation++;
  WifiGuard.reset();
  Telemetry.reset();
  Accounting.reset();
  Companion.reset();
  Guide.reset();
  GuestDesk.reset();
  Planner.reset();
  Incidents.reset();household.reset();fixedMbps=0;
  connected = false;
  busy = false;
  state = last = null;
  samples = [];
  frozen = null;
  page = "home";
  search = "";
  modal.close();
  modal.innerHTML = "";
  root.innerHTML = "";
  const prior = backend;
  if (prior.uncertain && prior.review)
    unresolvedChange={...prior.review, after:prior.deadline+3000};
  backend = stock ? new Stock() : new OpenWrt();
  await prior.logout().catch(() => {});
  login(message);
}
async function selectDemo(be) {
  generation++;
  WifiGuard.reset();
  Telemetry.reset();
  Accounting.reset();
  Companion.reset();
  Guide.reset();
  GuestDesk.reset();
  Planner.reset();
  Incidents.reset();household.reset();fixedMbps=0;
  stock = be;
  busy = false;
  failure = "";
  samples = [];
  frozen = null;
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
 <output id="countSsid" aria-live="polite"></output>
 <p id="affected" role="status">Проверяем подключения этой сети…</p>
 <label>Новый пароль<input name="key" type="password" ${!secureModes.includes(n.encryption)&&n.encryption!=="none"?"disabled":""} autocomplete="new-password" placeholder="Оставить текущий" minlength="8" maxlength="63"></label>
 <label class="inline"><input type="checkbox" name="enabled" ${n.enabled ? "checked" : ""}>Включить точку доступа</label>
 <p>${secureModes.includes(n.encryption) ? "Текущий режим защиты сохранится." : n.encryption==="none" ? "При задании пароля будет включена защита WPA2." : "Для этой сети меняйте пароль в LuCI. Режим защиты здесь не меняется."} После смены Wi-Fi подключитесь заново и подтвердите настройки на этой вкладке. Для надёжности используйте кабель.</p>
 <p role="alert"></p><button class="primary">Применить на 90 секунд</button></form>`,
  );
  const field = $("#edit").elements.ssid;
  const count = () => {
    const nbytes = new TextEncoder().encode(field.value).length;
    $("#countSsid").textContent = nbytes + " из 32 байт" +
      (field.value !== field.value.trim() ? " · Есть пробелы по краям" : "");
    field.setCustomValidity(nbytes > 32 ? "Не более 32 байт UTF-8" : "");
  };
  field.oninput = count;
  count();
  clientWarning(n);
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
  const mayBlock = !stock && !state.telemetry?.vitals?.readOnly && state.blocked != null && validMac(d.mac);
  show(
    d.name,
    `<p>IP · ${ipText(d.ip)}<br>MAC · ${esc(d.mac)}</p>${readButton(d.ip)}
 ${stock?"":"<p>Ожидаемый выход IPv4 · "+esc(Accounting.path(state,d))+"</p>"}
 <p>Источник · ${esc(Telemetry.reason(d))}. Аренда или запись ARP не подтверждает присутствие клиента.
 ${validMac(d.mac) && (parseInt(d.mac.slice(0,2),16)&2) ? "Локальный MAC может быть случайным. Один телефон может появиться с разными адресами." : ""}</p>
 ${
   mayBlock
     ? `<p>Правило Mango ограничивает пересылку из зоны LAN в WAN по MAC-адресу. Локальная сеть останется доступной. Другие правила и VPN могут влиять на результат.</p>
 <p role="alert"></p><button id="block" class="primary">${b ? "Снять запрет Mango" : "Запретить выход в WAN"}</button>`
     : "<p>Изменение правил для этого устройства недоступно.</p>"
 }`,
  );
  household.editor(d);
  if (mayBlock)
    $("#block").onclick = () => change(() => backend.block(d.mac, !b));
}
async function change(operation) {
  if (pending) return;
  if(unresolvedChange){
    errMsg(Error("Сначала дождитесь сверки предыдущего изменения и обновите данные."));
    return;
  }
  if (busy || failure) {
    errMsg(Error("Обновите данные и попробуйте снова."));
    return;
  }
  if(modal.querySelector("#otherSession"))return;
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
    `<h1 id="countdown">90 с</h1><div class="actions"><button data-choice="no">Отменить</button><button data-choice="yes" class="primary">Сохранить</button></div><p role="alert"></p><p>Проверьте подключение. Без подтверждения изменения отменятся автоматически.</p>`,
  );
  let resolving = false;
  const finish = async (keep, expired = false) => {
    if (resolving) return;
    resolving = true;
    try {
      if (expired && !demo) {
        clearInterval(timer);
        const address = location.origin + location.pathname;
        let status = "Ответ по адресу " + address + " не подтверждён.";
        try {
          await backend.board();
          status = "Панель AX3600 ответила по адресу " + address + ".";
        } catch {}
        pending = false;
        await logout(
          "Время подтверждения истекло. " + status + " После входа проверьте возврат прежних настроек.",
        );
        return;
      }
      await backend.resolve(keep);
      if(keep) Guide.broadcast();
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
// A zoomed visual viewport may be far narrower than the 24-hour row.
function pinReading(cell){
  const hint=$(".measureGrid .inlineMeasure");
  if(!hint||!cell)return;
  const grid=cell.parentElement.getBoundingClientRect(),b=cell.getBoundingClientRect();
  const width=Math.min(grid.width,260,(window.visualViewport?.width||innerWidth)-6);
  hint.style.width=width+"px";
  hint.style.marginLeft=Math.max(0,Math.min(grid.width-width,b.left-grid.left+(b.width-width)/2))+"px";
  hint.scrollIntoView({block:"nearest",inline:"nearest"});
}
modal.addEventListener("click",e=>pinReading(e.target.closest(".measureGrid [role=button]")));
window.visualViewport?.addEventListener("resize",()=>pinReading($(".measureGrid [tabindex='0']:focus")));
modal.oncancel = (e) => {
  if (pending) e.preventDefault();
};
modal.onclose = () => {
  quiet();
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
    case "wifiGuard": case "guardNet": case "guardGuest": case "guardLog":
    case "guardExport": case "guardClear": case "guardRefresh":
      if(connected && !stock && !Guide.masked) WifiGuard.action(action);
      break;
    case "read":readAddress(button);break;
    case "quickprobe":
      if(!modal.open&&connected&&!Guide.masked){
        diagnose();
        $("#diagnose").requestSubmit();
      }
      break;
    case "wall":
      wall=!wall;
      clearInterval(wallClock);
      spare=null;
      $("#toast").hidden=true;
      $("#toast").textContent="";
      render();
      root.querySelector("[data-action=wall]").focus();
      if(wall){
        lastFull=0;
        window.scrollTo(0,0);
        wallClock=setInterval(setTime,1000);
        refresh();
      }
      break;
    case "profiles": Policies.open();break;
    case "accounting": if(!stock&&!Guide.masked)Accounting.panel();break;
    case "meters": if(!stock)Telemetry.showPanel();break;
    case "bot": Companion.open();break;
    case "privacy":Guide.privacy();break;
    case "planner":
      if (connected && !failure) Planner.open(state, stock, demo);
      else toast("Сначала обновите данные сети.");
      break;
    case "traffic":trafficTools();break;
    case "unseen":household.onlyNew=!household.onlyNew;render();break;
    case "known":household.observe([]);for(const d of devices())household.known.add(d.mac);household.onlyNew=false;render();break;
    case "unpin":household.compare.clear();render();break;
    case "freeze":
      frozen = frozen ? null : samples.slice();
      render();
      break;
    case "history":
      rateHistory();
      break;
    case "units":
      rateFactor = rateFactor === 1 ? 8 : 1;
      render();
      break;
    case "incident":Incidents.open();break;
    case "report":
      if (connected && !failure) exportReport();
      break;
    case "wake": {
      if (demo || stock || failure || !connected || !button.isConnected) return;
      const {card,label}=button.dataset, epoch=generation;
      button.disabled=true;
      try {
        const result=await backend.local("wake",{card,label},()=>epoch===generation && button.isConnected);
        if(epoch===generation) toast(result.sent?"Запрос отправлен. Пробуждение пока не подтверждено.":result.problem==="wait"?"Минута ожидания ещё не прошла":"Проверьте регистрацию карты и мост LAN");
      } catch(error){ if(epoch===generation) toast(error.message); }
      break;
    }
    case "poll":
      slowPoll = !slowPoll;
      render();
      break;
    case "probe":
      diagnose();
      break;
    case "stayPlan":
      if (!stock) openStayPlan();
      break;
    case "stayB":
      if(!stock)openStay("stay",{room:"B"});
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
    if (stock && platform.desktop === true && location.hostname === "127.0.0.1" &&
        /^#[0-9a-f]{64}$/.test(location.hash)) {
      const session = location.hash.slice(1);
      history.replaceState(null, "", location.pathname);
      await backend.login(session);
      try {
        await refresh(true);
        idle = Date.now();
      } catch {
        await backend.logout();
        login("Модуль отключён. Вернитесь в мастер Windows.");
      }
    } else login();
  }
  for (const event of ["pointerdown", "keydown"])
    document.addEventListener(event, () => (idle = Date.now()));
  function tick() {
    if (!connected || pending) return;
    if (!demo && Date.now() - idle > 600000) {
      logout("Сеанс завершён после 10 минут бездействия.");
      return;
    }
    if (!document.hidden && (!slowPoll || Date.now() - lastSuccess >= 30000)) refresh(false, true);
  }
  setInterval(tick, demo ? 3000 : 5000);
  for (const event of ["pageshow","pagehide","resume","freeze"]) {
    window.addEventListener(event, (e) => {
      last=null;Accounting.pause();
      if(event!=="pageshow"||e.persisted) WifiGuard.gap();
    },true);
  }
  document.addEventListener("visibilitychange", () => {
    Accounting.pause();
    if(document.hidden){last=null;quiet();WifiGuard.gap();}
    else {last=null;lastFull=0;WifiGuard.update();tick();}
  });
}
start().catch((err) => {
  root.innerHTML = `<main class="login"><section class="card">${brand()}<p>${esc(err.message)}</p><p>Оболочка загружена, управление недоступно. Подключитесь к локальной сети роутера по кабелю или Wi-Fi и повторите вход.</p><a class="link" href="./">Повторить</a></section></main>`;
});

// A support attachment has a closed schema. Never serialize a snapshot.
function supportReport(s, be) {
  const limited = (n, max) => Number.isSafeInteger(n) && n >= 0 && n <= max ? n : null;
  return {
    schema: "mango-router-report-v1",
    model: be ? "BE7000" : "AX3600",
    wan: s.wan?.up === true ? "up" : s.wan?.up === false ? "down" : "unknown",
    uptime_minutes: Number.isFinite(s.uptime) ? limited(Math.floor(s.uptime / 60), 52560000) : null,
    memory_percent: Number.isFinite(s.ramUsed) && Number.isFinite(s.ramTotal) &&
      s.ramTotal > 0 && s.ramUsed >= 0 && s.ramUsed <= s.ramTotal
      ? limited(Math.round(100 * s.ramUsed / s.ramTotal), 100) : null,
    client_count: Array.isArray(s.devices) ? limited(s.devices.length, 65535) : null,
  };
}
function exportReport() {
  const text = JSON.stringify(supportReport(state, stock), null, 2);
  show("Отчёт для поддержки", '<p>' + (demo ? "Демонстрационные данные. " : "") +
    (stock ? "WAN отражает маршрут IPv4. " : "WAN отражает состояние интерфейса. ") +
    'В файле указаны минуты работы, доля занятой памяти и число записей DHCP. Отсутствующие данные обозначены null.</p>' +
    '<pre style="white-space:pre-wrap;overflow-wrap:anywhere">'+esc(text)+'</pre>' +
    '<p>Проверьте содержимое и при необходимости приложите файл к заявке в Mango Super Bot.</p>' +
    '<button class="primary" id="saveReport">Скачать JSON</button>');
  $("#saveReport").onclick = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], {type: "application/json"}));
    a.download = "router-report.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };
}
function rateHistory() {
  const rows = (frozen || samples).slice().reverse().filter((x, i, a) => a[0].t - x.t <= minutes * 60000);
  show("Замеры WAN", '<p>Загрузка и отдача в ' + rateUnit() + '. Пропуски исключены из расчётов.</p><table style="width:100%"><thead><tr><th>Время</th><th>Вниз</th><th>Вверх</th></tr></thead><tbody>' +
    rows.map(x => '<tr tabindex=0><td>'+esc(new Date(x.t).toLocaleTimeString("ru-RU"))+'</td>' +
      (x.r ? x.r.map(v => '<td>'+fmt(v/rateFactor,3)+'</td>').join("") : '<td colspan="2">Нет замера</td>') +
      '</tr>').join("") + '</tbody></table>');
}
function rateUnit() {return rateFactor === 1 ? "Мбит/с" : "МБ/с";}
function clientWarning(n) {
  const panel = $("#affected");
  const session = generation;
  const port = n.port;
  const describe = macs => {
    if (generation !== session || !panel.isConnected) return;
    panel.textContent = macs == null ? "Список подключений недоступен. При смене пароля потребуется повторно подключить устройства этой сети." :
      "По последнему опросу в этой сети потребуется переподключить " + macs.length +
      " устр. " + macs.map(m => state.devices?.find(d=>d.mac===m)?.name || m).join(", ") +
      ". Устройства вне сети здесь не видны.";
  };
  if (demo) return describe(state.devices.filter(d=>d.network===n.id).map(d=>d.mac));
  if (!port) return describe(null);
  backend.rpc("hostapd."+port,"get_clients").then(data=>{
    const clients = data.clients;
    if (!clients || typeof clients!=="object" || Array.isArray(clients)) return describe(null);
    const results=Object.entries(clients).filter(([,info])=>info?.assoc===true||info?.assoc===1);
    if (Object.values(clients).some(v=>v?.assoc==null)||results.some(([m])=>!validMac(m))) return describe(null);
    describe(results.map(([mac])=>mac.toUpperCase()));
  }).catch(()=>describe(null));
}

// Only offered on the signed-out screen. A waiting worker never reloads a
// page with an active rollback timer or a different open panel.
function installControls(reg) {
  const form = document.getElementById("login");
  if (!form || form.parentNode.querySelector(".cacheTools")) return;
  const panel = document.createElement("details");
  panel.className="cacheTools";
  panel.innerHTML = '<summary>Ресурсы панели</summary><button type="button">Проверить файлы</button><button type="button">Очистить кэш этой установки</button><button type="button" disabled>Обновить панель</button><p role="status"></p>';
  form.after(panel);
  const status=panel.querySelector("p");
  const [repair,clear,update]=panel.querySelectorAll("button");
  const ask = (worker, message)=>{
    if (!worker || pending || connected || !panel.isConnected) return;
    const channel=new MessageChannel();
    channel.port1.onmessage=({data})=>{
      status.textContent=typeof data==="string"?data:Object.entries(data).map(([key,n])=>key+" · "+n+" Б").join(", ");
      channel.port1.close();
    };
    worker.postMessage(message,[channel.port2]);
  };
  const check=()=>{
    update.disabled = !reg.waiting || pending || connected;
    if (!update.disabled) panel.querySelector("summary").textContent="Доступно обновление панели";
  };
  const watch=()=>reg.installing?.addEventListener("statechange",check);
  reg.addEventListener("updatefound",watch);
  check();watch();
  repair.onclick=()=>ask(reg.active,"repair");
  clear.onclick=()=>ask(reg.active,"clear");
  update.onclick=()=>ask(reg.waiting,"activate");
  window.addEventListener("online",()=>ask(reg.active,"repair"),{once:true});
  ask(reg.active,"repair");
}

function systemVitals() {
  if (stock) {
    const values=state.stagesUs;
    return values ? details("Этапы чтения, мкс", [["Система",values.system],["Сеть",values.network],["Клиенты",values.clients]]) : "";
  }
  const v=state.telemetry?.vitals;
  if (!v || demo) return "";
  const fields=[["Том",v.readOnly?"Только чтение. Изменения приостановлены.":"Нет признака режима только чтения"]];
  if(Number.isFinite(v.used) && v.limit>0)fields.push(["Соединения",v.used+" из "+v.limit+
      " · "+fmt(100*v.used/v.limit,1)+" % · свободно "+Math.max(0,v.limit-v.used)]);
  for(const part of v.ubi||[]) fields.push([esc(part.path),"резерв "+(part.spare??"—")+" блоков · дефекты "+(part.bad??"—")+" · стираний до "+(part.max??"—")]);
  for(const z of v.zones||[]) fields.push([esc(z.driver||"Без имени"),z.path+" · "+fmt(z.temp,1)+" °C"+
      (z.trip||[]).map(t=>" · порог "+t+" °C, запас "+fmt(t-z.temp,1)+" °C").join("")]);
  const controls=(state.telemetry?.computers||[]).map(pc=>
      `<button type="button" class="link" data-action="wake" data-label="${esc(pc.label)}" data-card="${esc(pc.mac)}">Разбудить ${esc(pc.label)} · ${esc(pc.mac)}</button>`).join("");
  return details("Данные ядра",fields,controls?"<p>Wake-on-LAN через br-lan. Отправка пакета не подтверждает запуск.</p>"+controls:"");
}
