"use strict";
// No browser storage: log out to drop client counters, budget labels and daily bins.
const Accounting = (() => {
  const P = NetworkPlan;
  function when(ms) {
    const d = new Date(ms);
    return {
      at: Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000,
      minute: d.getHours() * 60 + d.getMinutes(),
    };
  }
  const ok = (n) => Number.isSafeInteger(n) && n >= 0;
  const id = (x) => typeof x === "string" && /^[a-zA-Z0-9._-]{1,15}$/.test(x);
  function points(state) {
    const out = new Map();
    function push(key, label, plan, rx, tx) {
      if (!ok(rx) || !ok(tx)) return;
      if (out.has(key)) {
        out.set(key, null);
        return;
      }
      out.set(key, { id: label, plan, rx, tx });
    }
    for (const row of state.meters || [])
      if (id(row.name))
        push("net:" + row.name, row.name, row.name, row.rx, row.tx);
    for (const s of state.telemetry?.stations || [])
      if (id(s.ap) && validMac(s.mac))
        push(s.ap + "/" + s.mac, s.mac, "Wi-Fi", s.stats?.tx, s.stats?.rx);
    return out;
  }
  function ledger(capacity=32000) {
    const lostDays=new Map();
    const records = new Map(),
      plans = new Map(),
      alerts = new Set();
    let active = false,
      prev,
      skipped = 0,
      trimmed = false;
    function start(snapshot, t = Date.now()) {
      active = true;
      prev = { t, uptime: snapshot.uptime, points: points(snapshot) };
    }
    function observe(s, t = Date.now()) {
      if (!active) return [];
      const prior = prev;
      start(s, t);
      if (
        !prior ||
        prior.uptime > s.uptime ||
        prior.t >= t ||
        t - prior.t > 70000
      ) {
        skipped++;
        return [];
      }
      const stamp = when(t - 1),
        begin = when(prior.t);
      // Never split a measured delta across a billing date or free-hour boundary.
      if (
        begin.at !== stamp.at ||
        Math.floor(begin.minute / 60) !== Math.floor(stamp.minute / 60)
      ) {
        skipped++;
        return [];
      }
      for (const [key, next] of prev.points) {
        const old = prior.points.get(key);
        if (!old || !next || next.rx < old.rx || next.tx < old.tx) {
          skipped++;
          continue;
        }
        const slot = [
          next.id,
          next.plan,
          stamp.at,
          Math.floor(stamp.minute / 60),
        ].join("/");
        if (!records.has(slot) && records.size >= capacity) {
          const key=records.keys().next().value, evicted=records.get(key);
          lostDays.set(evicted.plan,Math.max(lostDays.get(evicted.plan)??-Infinity,evicted.at));
          records.delete(key);
          trimmed = true;
        }
        const row = records.get(slot) || {
          ...stamp,
          id: next.id,
          plan: next.plan,
          rx: 0,
          tx: 0,
        };
        row.rx += next.rx - old.rx;
        row.tx += next.tx - old.tx;
        records.set(slot, row);
      }
      return notify(t);
    }
    function summary(name, t = Date.now()) {
      const c = plans.get(name);
      const fmtTime = (m) => String(m / 60).padStart(2, "0") + ":00";
      const stats=P.usage(records.values(), when(t).at, name, {
        ...c,
        begin: fmtTime(c.begin),
        end: fmtTime(c.end),
      });
      stats.incomplete=lostDays.has(name)&&lostDays.get(name)>=stats.from;
      return stats;
    }
    function notify(t) {
      const messages = [];
      for (const [name] of plans) {
        const result = summary(name, t);
        for (const threshold of result.thresholds) {
          const key = [name, result.from, threshold].join("/");
          if (alerts.has(key)) continue;
          alerts.add(key);
          messages.push(name + " · достигнуто " + threshold + " % лимита");
        }
      }
      return messages;
    }
    function set(name, rule, t = Date.now()) {
      if (
        !id(name) ||
        !ok(rule.limit) ||
        !rule.limit ||
        !Number.isInteger(rule.bill) ||
        rule.bill < 1 ||
        rule.bill > 31 ||
        ![rule.begin, rule.end].every(
          (v) => ok(v) && v < 1440 && v % 60 === 0,
        ) ||
        (rule.night && rule.begin === rule.end) ||
        !ok(rule.operator)
      )
        throw Error("Проверьте лимит, дату и ночные часы.");
      plans.set(name, { ...rule, short: "last" });
      return notify(t);
    }
    return {
      start,
      observe,
      summary,
      set,
      plans,
      records,
      pause() {
        prev = null;
      },
      get skipped() {
        return skipped;
      },
      get trimmed() {
        return trimmed;
      },
      get active() {
        return active;
      },
    };
  }
  // Only explicit plain IPv4 source-address rules are eligible. Never expose raw UCI options.
  function routing(cfg) {
    if (!cfg) return null;
    const rows = Object.values(cfg);
    if (!rows.some((r) => r[".type"] === "pbr" && r.enabled === "1"))
      return { enabled: false, rules: [] };
    const rules = [];
    for (const r of rows.filter(
      (r) => r[".type"] === "policy" && r.enabled !== "0",
    )) {
      if (
        !id(r.interface) ||
        typeof r.src_addr !== "string" ||
        Object.keys(r).some(
          (k) =>
            !k.startsWith(".") &&
            !["name", "interface", "enabled", "src_addr"].includes(k),
        )
      )
        return { unknown: true, rules: [] };
      for (const addr of r.src_addr.trim().split(/\s+/)) {
        const ip = addr.replace(/\/32$/, "");
        try {
          P.ip(ip);
        } catch {
          return { unknown: true, rules: [] };
        }
        rules.push({ ip, via: r.interface });
      }
    }
    return { enabled: true, rules };
  }
  function path(s, d) {
    const r = s.routing;
    if (!d.ip || !r || r.unknown)
      return "Недостаточно данных о PBR либо есть дополнительные условия. Сверьте в LuCI.";
    if (s.blocked?.includes(d.mac))
      return "Действует ограничение Mango на выход в WAN. Проверьте исключения в LuCI.";
    const via = [
      ...new Set(
        r.rules.filter((row) => row.ip === d.ip).map((row) => row.via),
      ),
    ];
    if (via.length > 1)
      return "Пересекающиеся назначения PBR. Сверьте порядок в LuCI.";
    if (via.length)
      return (
        "По конфигурации PBR · " +
        via[0] +
        ". Работоспособность туннеля проверяется отдельно."
      );
    const external = s.profileNet?.externalNames;
    return (
      "Нет отдельного назначения PBR · " +
      (external?.length === 1
        ? external[0]
        : "выбор по основной таблице и правилам WAN") +
      "."
    );
  }
  function statement(b,name,month) {
    const hours=new Map()
    for(const r of b.records.values())if(r.plan===name&&P.iso(r.at).slice(0,7)===month){
      const h=(+P.iso(r.at).slice(8)-1)*24+Math.floor(r.minute/60)
      hours.set(h,(hours.get(h)||0)+r.rx+r.tx)
    }
    return {format:"MangoRouter/WAN1",month,hours:[...hours],unit:"B",gaps:!!(b.skipped||b.trimmed)}
  }
  let book = ledger();
  function panel() {
    const options = (names, v) =>
      names
        .map(
          (n) =>
            "<option " +
            (n === v ? "selected" : "") +
            ">" +
            esc(n) +
            "</option>",
        )
        .join("");
    const names = [
      ...new Set(
        [...points(state).values()]
          .filter((r) => r && r.plan !== "Wi-Fi")
          .map((r) => r.plan)
          .concat([...book.plans.keys()]),
      ),
    ];
    const clients = [
      ...new Set(
        [...book.records.values()]
          .filter((r) => r.plan === "Wi-Fi")
          .map((r) => r.id),
      ),
    ];
    show(
      "История и тарифы AX3600",
      "<p>Только пока открыта активная панель и нет диалогов. Закройте окно для опроса каждые 30 секунд. История до выхода, максимум 32 000 часовых записей. Часы браузера. Смена часа внутри интервала, сон, перезапуск и сброс счётчика исключаются.</p>" +
        "<p>Для WAN учтены оба направления на интерфейсе. Для Wi-Fi учтён и локальный трафик. При ускорении возможен недоучёт. Это наблюдения панели, не полный счёт оператора.</p>" +
        '<button id="statOn" class="primary">' +
        (book.active ? "Выключить и очистить" : "Начать учёт") +
        '</button><p id="statInfo"></p>' +
        '<div id="statBody" ' +
        (book.active ? "" : "hidden") +
        '><h3>История Wi-Fi</h3><label>Станция<select id="statMAC"><option value="">Все</option>' +
        options(clients) +
        "</select></label>" +
        '<label>Период<select id="statSpan"><option value="day">Сутки</option><option value="week">Неделя</option><option value="month">Месяц</option></select></label><button id="olderStat">Раньше</button> <button id="laterStat">Позже</button><p id="statHistory" style="white-space:pre-wrap"></p>' +
        "<h3>Тарифы WAN</h3><p>Настраивайте по отдельности для каждого интерфейса. Уведомления при 50, 80 и 100 процентах действуют до выхода из панели. Остаток относится только к собранным измерениям.</p>" +
        (names.length
          ? '<form id="statPlan"><label>Интерфейс<select id="statName">' +
            options(names) +
            "</select></label>" +
            [
              ["Limit", "Лимит, МБ", 1, 100000000],
              [
                "Bill",
                "День списания, с переносом на последний день месяца",
                1,
                31,
              ],
              ["Begin", "Начало бесплатного интервала, ч", 0, 23],
              ["End", "Конец, ч", 0, 23],
              [
                "Operator",
                "Расход у оператора за то же время, МБ",
                0,
                100000000,
              ],
            ]
              .map(
                ([k, title, min, max]) =>
                  "<label>" +
                  title +
                  '<input id="stat' +
                  k +
                  '" type="number" ' +
                  (k === "Operator" ? 'step="0.001"' : "required") +
                  ' min="' +
                  min +
                  '" max="' +
                  max +
                  '"></label>',
              )
              .join("") +
            '<label><input id="statNight" type="checkbox"> Ночь бесплатно</label><button>Сохранить тариф в сеансе</button></form><label>Месяц для Bank<input type="month" id="statMonth"></label><button id="bankWan">Выгрузить выбранный WAN без адресов</button>'
          : "<p>Нет данных WAN.</p>") +
        '<p id="statBalance" style="white-space:pre-wrap"></p><p role="alert" id="statAlert"></p></div>',
    );
    $("#statOn").onclick = () => {
      if (book.active) {
        book = ledger();
      } else book.start(state, lastFull || Date.now());
      panel();
    };
    if (!book.active) return;
    $("#statInfo").textContent =
      "Исключённые интервалы или счётчики · " +
      book.skipped +
      (book.trimmed ? " · Старые записи вытеснены" : "");
    if(names.length){
      const m=$("#statMonth")
      m.value=P.iso(when(Date.now()).at).slice(0,7)
      $("#bankWan").onclick=()=>{
        if(!/^\d{4}-\d{2}$/.test(m.value))return
        const a=document.createElement("a")
        a.href=URL.createObjectURL(new Blob([JSON.stringify(statement(book,$("#statName").value,m.value))],{type:"application/json"}))
        a.download="wan-"+m.value+".json";a.click();setTimeout(()=>URL.revokeObjectURL(a.href),3000)
      }
    }
    const mb = (n) => (n / 1e6).toFixed(3) + " МБ";
    let offset = 0;
    function history() {
      const result = P.series(
        [...book.records.values()].filter((r) => r.plan === "Wi-Fi"),
        $("#statSpan").value,
        offset,
        $("#statMAC").value,
        when(Date.now()).at,
      );
      $("#statHistory").textContent =
        P.iso(result.from) +
        " — " +
        P.iso(result.to - 1) +
        "\n" +
        (result.bins
          .map((v) => v.key + " · ↓ " + mb(v.rx) + " ↑ " + mb(v.tx))
          .join("\n") || "Нет замеров.");
      $("#laterStat").disabled = !offset;
      $("#olderStat").disabled = offset >= 365;
    }
    $("#olderStat").onclick = () => {
      offset++;
      history();
    };
    $("#laterStat").onclick = () => {
      offset--;
      history();
    };
    $("#statMAC").onchange = $("#statSpan").onchange = () => {
      offset = 0;
      history();
    };
    history();
    function balance() {
      $("#statBalance").textContent = [...book.plans]
        .map(([name, r]) => {
          const m = book.summary(name);
          return (
            name +
            " · обновление " +
            P.iso(m.to) + (m.incomplete ? " · неполная сводка, часть периода вытеснена" : "") +
            " · платно " +
            mb(m.paid) +
            " · бесплатно " +
            mb(m.free) +
            " · остаток " +
            mb(m.left) +
            (r.entered
              ? " · разница с оператором " + mb(m.paid - r.operator)
              : "")
          );
        })
        .join("\n");
    }
    balance();
    if (!names.length) return;
    const field = (k) => $("#stat" + k);
    function edit() {
      const plan = book.plans.get(field("Name").value) || {
        limit: 5e9,
        bill: 1,
        begin: 0,
        end: 360,
      };
      for (const [k, v] of Object.entries({
        Limit: plan.limit / 1e6,
        Bill: plan.bill,
        Begin: plan.begin / 60,
        End: plan.end / 60,
        Operator: plan.entered ? plan.operator / 1e6 : "",
      }))
        field(k).value = v;
      field("Night").checked = !!plan.night;
    }
    edit();
    field("Name").onchange = edit;
    field("Plan").onsubmit = (e) => {
      e.preventDefault();
      try {
        const messages = book.set(field("Name").value, {
          limit: 1e6 * field("Limit").value,
          bill: +field("Bill").value,
          night: field("Night").checked,
          begin: 60 * field("Begin").value,
          end: 60 * field("End").value,
          operator: Math.round(1e6 * field("Operator").value),
          entered: field("Operator").value !== "",
        });
        field("Alert").textContent = messages.join(" · ") || "Тариф сохранён.";
        balance();
      } catch (err) {
        field("Alert").textContent = err.message;
      }
    };
  }
  return {
    ledger,statement,
    routing,
    path,
    panel,
    reset() {
      book = ledger();
    },
    pause() {
      book.pause();
    },
    observe(s) {
      return book.observe(s);
    },
  };
})();
