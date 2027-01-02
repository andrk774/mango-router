"use strict";

// Sensitive values are shown only in the open dialog. Never store them in
// device snapshots or browser storage. Ignore replies for an obsolete dialog.
async function localDialog(title, task) {
  const session = generation;
  show(title, '<p id="localWait" role="status">Проверяем роутер…</p>');
  const wait = $("#localWait");
  const current = () => session === generation && modal.open && wait.isConnected;
  try {
    const done = await task(current);
    if (current()) done();
  } catch (e) {
    if (!current()) return;
    if (e instanceof AuthError) return logout(e.message);
    show(
      title,
      `<p role="alert">${esc(e.message)}</p><p>Проверьте питание и подключение. Если запрос прервался, сначала проверьте состояние в панели.</p>`,
    );
  }
}

function diagnose() {
  const title = "Диагностика связи";
  show(
    title,
    `<form id="diagnose">
    <p>Проверка не меняет настройки и не инициирует платежи.</p>
    ${
      stock
        ? "<p>В штатной прошивке доступна только проверка локального состояния.</p>"
        : '<label class="inline"><input type="checkbox" name="consent">Как владелец разрешаю один раз прочитать баланс с локального адаптера провайдера</label>'
    }
    <button class="primary">Начать проверку</button></form>`,
  );
  $("#diagnose").onsubmit = (event) => {
    event.preventDefault();
    const consent = !!event.target.elements.consent?.checked;
    const api = backend,
      readOnly = stock;
    localDialog(title, async (current) => {
      const now = await api.snapshot();
      if (!current()) return;
      const link = now.wan;
      let check = {};
      if (!readOnly) {
        try {
          check = await api.local("probe", { consent }, current);
        } catch (e) {
          if (e instanceof AuthError) throw e;
        }
      }
      const observed = check.balance;
      const timestamp = Math.floor(Date.now() / 1000);
      const known =
        consent &&
        Number.isSafeInteger(observed?.kopecks) &&
        Math.abs(observed.kopecks) <= 1e12 &&
        Number.isSafeInteger(observed?.observed) &&
        observed.observed > 0 &&
        observed.observed <= timestamp &&
        timestamp - observed.observed <= 300;
      const route = readOnly ? link.up : (check.route ?? link.route);
      const status = (x, yes, no) =>
        x === true ? yes : x === false ? no : "Нет данных";
      const lines = [
        ["Питание", "Роутер отвечает"],
        ["Линия WAN", status(link.carrier, "Сигнал есть", "Нет сигнала")],
        ["Маршрут", status(route, "Есть", "Не найден")],
        [
          "Шлюз провайдера",
          status(check.gateway, "Ответил", "Ответ не получен"),
        ],
        [
          "Баланс",
          known
            ? fmt(observed.kopecks / 100, 2) + " ₽"
            : consent
              ? "Неизвестен"
              : "Не запрашивался",
        ],
      ];
      if (known)
        lines.push([
          "Данные на",
          new Date(observed.observed * 1000).toLocaleString("ru-RU"),
        ]);
      let tip = "По этим данным доступ к сайтам подтвердить нельзя.";
      if (link.carrier === false)
        tip = "Проверьте кабель WAN и питание терминала провайдера.";
      else if (link.up === false || route === false)
        tip = "Проверьте настройки WAN и состояние подключения у оператора.";
      else if (check.gateway === false)
        tip =
          "Шлюз может блокировать ICMP. Уточните, нет ли аварии у оператора.";
      else if (check.gateway === true)
        tip =
          "Ответ от шлюза получен. Если сайты недоступны, проверьте DNS и состояние услуг у оператора.";
      return () =>
        show(
          title,
          `<dl id="probeResult">${lines.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl>
        <p>${tip}</p>${consent && !known ? "<p>Свежих данных о балансе нет. Причина сбоя не установлена.</p>" : ""}`,
        );
    });
  };
}
const stayErrors = {
  setup:
    "Для выдачи нужен изолированный профиль Mango-Guest, активный WAN и выключенное ускорение потоков. Проверьте настройку AX3600 по GUEST.md.",
  stale: "Доступ уже изменён. Откройте карточку заново.",
  date: "Выберите более поздний выезд в пределах 28 суток и проверьте время на роутере.",
  model: "Настройка недоступна для этой модели.",
  cleanup:
    "Не удалось подтвердить полное отключение. Проверьте гостевую сеть в LuCI.",
  closed: "Изменение не удалось. Гостевой доступ закрыт.",
  busy: "Роутер обрабатывает другой запрос. Проверьте статус повторно.",
  write: "Не удалось записать параметры брони.",
};
// Keep an open credential card in sync with expiry and other administrators.
// A late reply never replaces a new dialog or overwrites an edited date.
function monitorStay(title, revision, until,room) {
  const session = generation;
  const status = $("#stayStatus");
  const current = () => session === generation && modal.open && status.isConnected;
  const invalidate = () => {
    if (current()) show(title, `<p role="alert">${esc(stayErrors.stale)}</p>`);
  };
  const remaining = () => until * 1000 - Date.now();
  async function verify() {
    if (!current()) return;
    if (remaining() <= 0) return invalidate();
    try {
      const latest = await backend.local("stay", room?{room}:{}, current);
      if (!current()) return;
      if (latest.problem || latest.revision !== revision || latest.until !== until)
        return invalidate();
      schedule();
    } catch (error) {
      if (!current()) return;
      if (error instanceof AuthError) return logout(error.message);
      invalidate();
    }
  }
  function schedule() {
    if (remaining() <= 0) return invalidate();
    setTimeout(verify, Math.min(10000, remaining()));
  }
  schedule();
}

function openStay(action = "stay", params = {}) {
  const room=params.room||"";
  const title = room?"Mango-Guest-2 · B":"Mango-Guest";
  localDialog(title, async (current) => {
    const info = await backend.local(action, params, current);
    return () => {
      if(room&&info.room!==room){
        show(title,'<p role="alert">Нужна прошивка с отдельной изолированной точкой B. Действия недоступны.</p>');
        return;
      }
      const active = Number.isSafeInteger(info.until) && info.until > 0;
      if (
        info.problem &&
        !(
          active &&
          action === "stay" &&
          ["setup", "cleanup"].includes(info.problem)
        )
      ) {
        show(
          title,
          `<p role="alert">${esc(stayErrors[info.problem] || "Обновите состояние.")}</p>`,
        );
        return;
      }
      if (!info.revision || !Number.isSafeInteger(info.until))
        throw Error("Проверьте версию прошивки.");
      const expiry = new Date(
        Math.max(info.until * 1000, Date.now()) + 86400000,
      );
      const local = new Date(expiry - expiry.getTimezoneOffset() * 60000)
        .toISOString()
        .slice(0, 16);
      show(
        title,
        `
        ${info.key ? `<p>Передайте пароль гостю. Он показывается один раз.</p><code id="stayKey">${esc(info.key)}</code>` : ""}
        ${info.problem ? `<p role="alert">${esc(stayErrors[info.problem])}</p>` : ""}
        ${Number.isInteger(info.limit)&&Number.isInteger(info.connected)&&info.limit>0?'<p id="capacity">Подключено '+info.connected+" из "+info.limit+(info.connected>=info.limit?". Достигнут лимит точки, следующее устройство не сможет подключиться. Отключите Wi-Fi на одном из своих устройств и подключите другое.":"")+"</p>":""}
        <p id="stayStatus">${
          active
            ? "Выезд по брони · " +
              esc(new Date(info.until * 1000).toLocaleString("ru-RU"))
            : action === "checkout"
              ? "Доступ отозван."
              : "Активной брони нет."
        }</p>
        ${
          !info.problem
            ? `<form id="stayForm">
          <label>Дата и время выезда<input type="datetime-local" name="until" value="${local}" required></label>
          <p>Ваш часовой пояс · ${esc(Intl.DateTimeFormat().resolvedOptions().timeZone)}. Максимум 28 суток. ${active ? "Продление только после подтверждения новой даты." : "Сеть станет доступна сразу после выдачи пароля."}</p>
          <p role="alert"></p><button class="primary">${active ? "Продлить до новой даты" : "Выдать временный пароль"}</button>
        </form>`
            : ""
        }
        ${active ? '<div class="actions"><button id="reissue">Заменить пароль</button><button id="checkout">Завершить проживание</button></div>' : ""}`,
      );
      if(!room)GuestDesk.bind(info,action);
      else if(active){
        const total=document.createElement("p");
        total.id="secondBytes";
        total.textContent=Number.isSafeInteger(info.bytes)&&info.bytes>=0
          ? "Трафик br-mguest2 с выдачи · "+fmt(info.bytes/1048576,2)+" МиБ, оба направления"
          : "Объём брони B недоступен. Откройте карточку заново для повторного замера.";
        modal.append(total);
      }
      const revision = info.revision;
      if ($("#stayForm")) bindCheckout($("#stayForm"),info);
      if ($("#stayForm"))
        $("#stayForm").onsubmit = (e) => {
          e.preventDefault();
          const until = Date.parse(e.target.elements.until.value) / 1000;
          const now = Date.now() / 1000;
          if (
            !Number.isSafeInteger(until) ||
            propertyTime(until*1000,Intl.DateTimeFormat().resolvedOptions().timeZone)!==e.target.elements.until.value ||
            until <= Math.max(now + 30, info.until) ||
            until > now + 28 * 86400
          ) {
            errMsg(Error(stayErrors.date));
            return;
          }
          if(until-now<3600 && !confirm("До отключения гостевого Wi-Fi меньше часа. Подтверждаете время выезда?"))return;
          openStay(active ? "extend" : "issue", { revision, until, ...(room?{room}:{}) });
        };
      if (active) {
        $("#reissue").disabled=!!info.problem;
        $("#reissue").onclick=()=>{
          if(confirm("Старый пароль перестанет работать. Заменить его до прежнего времени выезда?"))
            openStay("reissue",{revision,...(room?{room}:{})});
        };
        $("#checkout").onclick = () => {
          show(
            title,
            '<p>Отключить всех гостей этой брони и отозвать пароль?</p><button id="revoke" class="primary">Отозвать доступ</button>',
          );
          $("#revoke").onclick = () => openStay("checkout", { revision, ...(room?{room}:{}) });
        };
        monitorStay(title, revision, info.until,room);
      }
    };
  });
}

// Calendar days in the property's time zone may have 23 or 25 hours.
function propertyTime(instant,zone) {
  const parts=new Intl.DateTimeFormat("en-GB",{timeZone:zone,year:"numeric",month:"2-digit",day:"2-digit",
    hourCycle:"h23",hour:"2-digit",minute:"2-digit"}).formatToParts(new Date(instant));
  const fields=Object.fromEntries(parts.map(p=>[p.type,p.value]));
  return `${fields.year}-${fields.month}-${fields.day}T${fields.hour}:${fields.minute}`;
}
function propertyCheckout(base,zone,nights,hour) {
  if(!Number.isInteger(nights)||nights<1||nights>28||!Number.isInteger(hour)||hour<0||hour>23)return null;
  const day=propertyTime(base,zone).slice(0,10);
  const desired=Date.parse(day+"T00:00:00Z")+86400000*nights+hour*3600000;
  const choices=propertyInstants(new Date(desired).toISOString().slice(0,16),zone);
  return choices.length===1?choices[0]:null;
}
// A local minute can occur zero, one or two times on a clock change.
function propertyInstants(value,zone) {
  if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value))return [];
  const desired=Date.parse(value+"Z");
  if(!Number.isFinite(desired))return [];
  const offsets=new Set([-1,0,1].map(i=>{
    const at=desired+i*86400000;
    return Date.parse(propertyTime(at,zone)+"Z")-at;
  }));
  return [...offsets].map(offset=>desired-offset)
    .filter(at=>propertyTime(at,zone)===value).sort((a,b)=>a-b);
}
function bindCheckout(form,info){
  const phone=Intl.DateTimeFormat().resolvedOptions().timeZone;
  const zones=[...new Set([phone,"UTC",...(Intl.supportedValuesOf?.("timeZone")||["Europe/Moscow","Asia/Yekaterinburg"])])];
  const f=form.elements;
  form.insertAdjacentHTML("afterbegin",`<details><summary>Выезд по времени объекта</summary>
  <label>Часовой пояс<select name="zone">${zones.map(zone=>`<option>${esc(zone)}</option>`).join("")}</select></label>
  <label>Ночей от сегодня или после текущей брони<input name="nights" type="number" min="1" max="28" value="1"></label>
  <label>Час выезда (0–23)<input name="hour" type="number" min="0" max="23" value="12"></label>
  <small>Выбор пояса, ночей или часа подставляет рассчитанное время в поле телефона ниже. При неоднозначном времени выберите другой час.</small>
  </details><p id="propertyPreview"></p>`);
  const update=()=>{
    const t=Date.parse(f.until.value);
    $("#propertyPreview").textContent=Number.isFinite(t)?`На объекте (${f.zone.value}) · ${propertyTime(t,f.zone.value).replace("T"," ")}. По телефону · ${propertyTime(t,phone).replace("T"," ")}`:"Уточните час выезда.";
  };
  f.until.oninput=update;
  for(const input of [f.zone,f.nights,f.hour])input.onchange=()=>{
    const t=propertyCheckout(Math.max(Date.now(),info.until*1000),f.zone.value,f.nights.valueAsNumber,f.hour.valueAsNumber);
    f.until.value=t===null?"":propertyTime(t,phone);
    if(t!==null&&Date.parse(f.until.value)!==t)f.until.value="";
    update();
  };
  update();
}

// Existing leases start no later than now. Their end is exclusive. A missing
// room is unknown (including firmware without room B), never implicitly free.
function guestPlan(leases, now, start, end) {
  if (![now,start,end].every(Number.isFinite) || start < now || end <= start ||
      end > now + 28 * 86400000) return null;
  return {
    occupied: leases.filter(until => until > now).length,
    unknown: leases.some(until => !Number.isFinite(until)),
    available: ["A","B"].filter((room,i) => Number.isFinite(leases[i]) && leases[i] <= start),
  };
}

function openStayPlan() {
  const phone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const zones = new Set([phone,"UTC",...(Intl.supportedValuesOf?.("timeZone") ||
    ["Europe/Moscow","Asia/Yekaterinburg","Europe/Berlin"])]);
  const input = (id,label,minutes) => `<label>${label}
    <input type="datetime-local" id="plan${id}" value="${propertyTime(Date.now()+minutes*60000,phone)}"></label>
    <select aria-label="${label}, уточните время" id="planFold${id}" hidden></select>`;
  show("Занятость гостевых сетей", `<section id="stayPlan">
    <p>Сравнение только с действующими доступами. Новая бронь не создаётся.</p>
    <label>Часовой пояс объекта<select id="planZone">
      ${[...zones].map(z=>`<option>${esc(z)}</option>`).join("")}
    </select></label>
    ${input("Start","Заезд",15)}${input("End","Выезд",1440)}
    <p id="planUsage"></p><small id="planAge">Читаем данные…</small>
    <div id="planBars"></div><p id="planResult" role="status"></p></section>`);
  const session = generation, panel = $("#stayPlan"), zone = $("#planZone");
  const current = () => session === generation && modal.open && panel.isConnected;
  let leases = [null,null], lastRead = null, attempt = null, busy = false;
  const period = 10000;

  function instant(id) {
    const choices = propertyInstants($("#plan"+id).value,zone.value);
    const select = $("#planFold"+id);
    select.hidden = choices.length < 2;
    const key = choices.join(",");
    if (select.dataset.key !== key) {
      select.dataset.key = key;
      select.replaceChildren(new Option("Уточните время",""),
        ...choices.map(t=>new Option(new Date(t).toISOString().slice(0,16).replace("T"," ")+" UTC",String(t))));
    }
    return choices.length < 2 ? choices[0] : select.value ? Number(select.value) : null;
  }
  function renderPlan() {
    const start = instant("Start"), end = instant("End"), now = Date.now();
    const plan = guestPlan(leases,now,start,end);
    const stale = lastRead === null || now < lastRead || now-lastRead >= 3*period;
    const label = t => propertyTime(t,zone.value).replace("T"," ");
    const age = $("#planAge"), usage = $("#planUsage"), bars = $("#planBars"), result = $("#planResult");
    age.textContent = lastRead === null ? "Пока нет данных." :
      `Проверено в ${label(lastRead)} · ${Math.floor(Math.max(0,now-lastRead)/1000)} с назад` +
      (stale ? ". Данные устарели." : "");
    usage.textContent = "";
    bars.replaceChildren();
    if (stale) {
      result.textContent = "Дождитесь актуальных сроков.";
      return;
    }
    const occupied = leases.filter(t=>t>now).length;
    usage.textContent = leases.includes(null) ? "Данные по сетям неполны." :
      `Занято ${occupied} из 2 (${occupied*50} %)`;
    const span = Math.max(now+3600000,...leases,plan ? end : now)-now;
    const track = (text,a,b) => {
      const row = document.createElement("p");
      row.textContent = text;
      const band = document.createElement("span"), fill = document.createElement("i");
      band.className = "planTrack";
      fill.style.marginLeft = (a-now)*100/span + "%";
      fill.style.width = Math.max(0,b-a)*100/span + "%";
      band.append(fill);
      row.append(band);
      bars.append(row);
    };
    bars.textContent = `Шкала от ${label(now)} до ${label(now+span)}`;
    leases.forEach((t,i) => track(`Сеть ${i?"B":"A"} · ` +
      (t === null ? "нет данных" : t > now ? "до "+label(t) : "свободна"), now, t ?? now));
    if (!plan) {
      result.textContent = [start,end].includes(null) ? "Этот час встречается дважды. Выберите время UTC." :
        [start,end].includes(undefined) ? "Местное время отсутствует или дата не задана." :
        "Уточните порядок дат и выберите интервал в ближайшие 28 суток.";
      return;
    }
    track("Новый запрос",start,end);
    result.textContent = plan.available.length === 2 ? "Свободны обе сети." :
      plan.available.length ? "Свободна сеть "+plan.available[0]+"." :
      plan.unknown ? "Свободная сеть не подтверждена." : "Конфликт. Обе сети заняты в момент заезда.";
  }
  panel.oninput = renderPlan;
  panel.onchange = renderPlan;
  async function tick() {
    if (!current()) return clearInterval(timer);
    renderPlan();
    const now = Date.now();
    if (busy || (attempt !== null && now >= attempt && now-attempt < period)) return;
    busy = true;
    attempt = now;
    try {
      const next = [];
      for (const room of ["A","B"]) {
        const info = await backend.local("stay",room==="B"?{room}:{},current);
        if (!current()) return;
        const valid = info && !info.problem && info.revision && (info.room ?? "A") === room &&
          Number.isSafeInteger(info.until) && info.until >= 0 && info.until <= 8640000000000;
        next.push(valid ? info.until*1000 : null);
      }
      leases = next;
      lastRead = now;
    } catch (e) {
      if (current() && e instanceof AuthError) return logout(e.message);
    } finally {
      busy = false;
      if (current()) renderPlan();
    }
  }
  const timer = setInterval(tick,1000);
  tick();
}
