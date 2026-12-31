"use strict";
const Guide = (() => {
  let hidden = new Set(),
    first = "graph",
    large = 0,
    session = 0,
    history = [],
    seen = new Map(),
    ports = [],
    samplesByDevice = new Map(),
    lesson = null,
    outcome = "",
    guestPlans = [],
    unsafe = false;
  const labels = {
    graph: "Скорость",
    router: "Роутер",
    clients: "Устройства",
    wifi: "Сети Wi-Fi",
  };
  const glossary = {
    speed: [
      "Скорость WAN",
      "Мбит/с — мегабиты за секунду. При загрузке файла скорость растёт, в простое близка к нулю. Пустой участок означает отсутствие замера.",
    ],
    traffic: [
      "Объём",
      "ГиБ — объём с момента старта счётчика. После переподключения показание может стать меньше. Значение не обязано совпадать с тарифом провайдера.",
    ],
    cpu: [
      "Нагрузка",
      "Средняя длина очереди выполняемых и ожидающих задач за минуту. Значение 1 на четырёх ядрах само по себе не говорит о перегрузке.",
    ],
    ram: [
      "Оперативная память",
      "Процент занятой памяти. Сравните показания при одинаковой нагрузке. Разовый пик не доказывает утечку.",
    ],
    uptime: [
      "В работе",
      "Время с загрузки системы. Если после перерыва значение уменьшилось, проверьте журнал перезагрузок.",
    ],
    wifi: [
      "Радиосеть",
      "Номер канала и режим защиты относятся к локальной связи. Включённый Wi-Fi не означает доступность внешней сети.",
    ],
  };
  const B = (id, label) =>
    '<button type="button" class="guideBtn" id="' +
    id +
    '">' +
    label +
    "</button>";
  const block = (title, body) =>
    '<section class="card pentry"><h2>' +
    title +
    '</h2><div class="guideActions">' +
    body +
    "</div></section>";
  const form = (title, html) => {
    show(
      title,
      '<section class="miniGuide">' + html + '<p role="alert"></p></section>',
    );
  };
  const hook = (id, fn) => {
    const el = $("#" + id);
    if (el) el.onclick = fn;
  };
  const ticks = (id, label, check = false) =>
    '<label class="inline"><input type="checkbox" id="' +
    id +
    '" ' +
    (check ? "checked" : "") +
    ">" +
    label +
    "</label>";
  const bindInput = (id, fn) => {
    const el = $("#" + id);
    const draw = () => {
      try {
        $("#" + id + "Result").textContent = fn();
      } catch (e) {
        $("#" + id + "Result").textContent = e.message;
      }
    };
    el.oninput = draw;
    draw();
  };
  const opts = (items) =>
    items
      .map(
        ([key, title]) =>
          '<option value="' + esc(key) + '">' + esc(title) + "</option>",
      )
      .join("");
  const card = (name, body) =>
    "<details><summary>" + name + "</summary>" + body + "</details>";
  const format = (v) => (v == null ? "нет данных" : String(v));
  const time = (n) => new Date(n).toLocaleTimeString("ru");
  const metrics = () => [
    ["speed", fmt(samples.at(-1)?.r?.[0], 2) + " Мбит/с"],
    ["traffic", bytes(state.wan.rx)],
    ["cpu", fmt(state.load, 2)],
    [
      "ram",
      state.ramTotal ? fmt((100 * state.ramUsed) / state.ramTotal) + "%" : "—",
    ],
    ["uptime", elapsed(state.uptime)],
  ];
  const focus = () => {
    const [key, value] = metrics()[large];
    return (
      '<div class="focusMeter">' +
      B("backMeter", "←") +
      '<button data-metric="' +
      key +
      '">' +
      glossary[key][0] +
      "<strong>" +
      esc(value) +
      "</strong></button>" +
      B("moreMeter", "→") +
      "</div>"
    );
  };
  function privacy(active = !unsafe) {
    if (pending) return;
    unsafe = active;
    if (unsafe) {
      search = "";
      if (modal.open) modal.close();
      modal.textContent = "";
      $("#toast").hidden = true;
      GuestDesk.reset();
    }
    render();
  }
  let channel;
  try {
    if (location.protocol !== "file:") {
      channel = new BroadcastChannel(
        "mango-router-change-" + location.pathname,
      );
      channel.onmessage = (e) => {
        if (
          !connected ||
          pending ||
          e.data?.stock !== stock ||
          e.data?.demo !== demo
        )
          return;
        if (e.data.type === "mask") return privacy(true);
        if (e.data.type !== "changed") return;
        if (modal.open && modal.querySelector("#edit,#bothNames,#block,#axProfile")) {
          if ($("#otherSession")) return;
          const message = document.createElement("p");
          message.id = "otherSession";
          message.setAttribute("role", "alert");
          message.textContent =
            "В другой вкладке сохранены настройки. Закройте форму и обновите состояние.";
          modal.prepend(message);
          modal.querySelector(".primary").disabled = true;
          modal.scrollTop = 0;
        } else if (!modal.open) refresh();
      };
    }
  } catch {}
  const broadcast = (type = "changed") =>
    channel?.postMessage({ type, stock, demo });
  function observe(s) {
    if (!s) return;
    const row = {
      at: Date.now(),
      speed: s.portSpeed,
      up: s.wan.up,
      uptime: s.uptime,
      rx: s.wan.rx,
      tx: s.wan.tx,
      free: s.ramTotal - s.ramUsed,
    };
    if (
      row.speed &&
      history.at(-1)?.speed &&
      row.speed !== history.at(-1).speed
    ) {
      ports.push({
        at: row.at,
        before: history.at(-1).speed,
        after: row.speed,
      });
      if (ports.length > 20) ports.shift();
    }
    history.push(row);
    if (history.length > 5000) history.shift();
    for (const d of s.devices || []) {
      if (!validMac(d.mac) || !d.network) continue;
      const before = seen.get(d.mac);
      if (before !== d.network) {
        const events = samplesByDevice.get(d.mac) || [];
        events.push([row.at, d.network]);
        if (events.length > 80) events.shift();
        samplesByDevice.set(d.mac, events);
        seen.set(d.mac, d.network);
      }
    }
  }
  function demoAdjust(s) {
    if (!lesson || !demo || !s) return;
    if (lesson === "wan") s.wan.up = false;
    if (lesson === "wifi") for (const row of s.wifi || []) row.up = false;
    if (lesson === "ram") s.ramUsed = Math.floor(s.ramTotal * 0.975);
    if (lesson === "speed") s.portSpeed = 100;
  }
  function bar() {
    return (
      '<div class="guideTabs"><button class="guideBtn" data-action="privacy">' +
      (unsafe ? "Показать данные" : "Скрыть данные") +
      "</button>" +
      B("aboutMetrics", "Справочник") +
      (unsafe
        ? ""
        : (page === "home" ? B("myView", "Настроить обзор") : "") +
          (demo ? B("instructor", "Тренировка") : "")) +
      (unsafe
        ? "<span>♦ Приватный показ</span>"
        : lesson
          ? "<span>⚠ Учебный сбой</span>"
          : "") +
      "</div>"
    );
  }
  function home(parts) {
    return (
      [first, ...Object.keys(labels).filter((x) => x !== first)]
        .filter((x) => !hidden.has(x))
        .map((name) => parts[name]())
        .join("") +
      '<section class="card pentry">' +
      focus() +
      "</section>"
    );
  }
  function privatePage() {
    return (
      block(
        "Данные скрыты",
        "<p>Названия, адреса, учётные данные, списки клиентов и баланс скрыты. Для изменения настроек завершите приватный показ.</p>",
      ) +
      '<section class="card pentry">' +
      focus() +
      "</section>"
    );
  }
  function wireless() {
    return block(
      "Домашние сети",
      B("sameWifi", "Общее имя диапазонов") +
        B("radioPlan", "Сценарии Wi-Fi") +
        (demo ? B("hotel", "Тренажёр гостевого доступа") : ""),
    );
  }
  function devicesView() {
    return block(
      "Подключения",
      B("mapPorts", "Интерфейсы и клиенты") +
        B("restoreNames", "Перенести подписи") +
        B("anonymous", "Анонимная ведомость"),
    );
  }
  function system() {
    return block(
      "Мастерская",
      B("restoreLab", "Проверка копии и перенос") +
        B("fieldLab", "Журнал стенда") +
        B("statusLab", "Проверка версии"),
    );
  }
  function link() {
    const info = stock
      ? (state.routes || [])
          .map(
            (r) =>
              "<p>" +
              (state.wan.name === r.name ? "✓ На графике · " : "") +
              esc(r.name) +
              " · метрика " +
              esc(r.metric) +
              "</p>",
          )
          .join("")
      : (state.prefixes || [])
          .map(
            (p) =>
              "<p>IPv6 · " +
              esc(p.label) +
              " · " +
              (p.until > Date.now()
                ? elapsed((p.until - Date.now()) / 1000)
                : "срок истёк") +
              "</p>",
          )
          .join("") +
        (state.portSpeed
          ? "<p>Порт WAN · " + fmt(state.portSpeed) + " Мбит/с</p>"
          : "") +
        ports
          .map(
            (e) =>
              "<p>⚠ " +
              time(e.at) +
              " · " +
              fmt(e.before) +
              " → " +
              fmt(e.after) +
              " Мбит/с</p>",
          )
          .join("");
    return info
      ? block(
          stock ? "Маршруты IPv4 по умолчанию" : "Префиксы и проводная линия",
          info,
        )
      : "";
  }
  function homeEditor() {
    form(
      "Настроить обзор",
      '<label>В начало<select id="leading">' +
        opts(Object.entries(labels)) +
        "</select></label>" +
        Object.entries(labels)
          .map(([k, title]) => ticks("keep" + k, title, !hidden.has(k)))
          .join("") +
        B("arrange", "Применить до выхода"),
    );
    $("#leading").value = first;
    hook("arrange", () => {
      first = $("#leading").value;
      hidden = new Set(
        Object.keys(labels).filter(
          (k) => !$("#keep" + k).checked && first !== k,
        ),
      );
      modal.close();
      render();
    });
  }
  function reference(key = "speed") {
    form(
      "Как читать показатели",
      '<label>Показатель<select id="metric">' +
        opts(Object.entries(glossary).map(([k, v]) => [k, v[0]])) +
        '</select></label><p id="metricText"></p>',
    );
    const sel = $("#metric");
    sel.value = key;
    sel.onchange = () =>
      ($("#metricText").textContent = glossary[sel.value][1]);
    sel.onchange();
  }
  function names() {
    const rows = state.wifi || [];
    const pick = (band) =>
      opts(
        rows.flatMap((v, i) =>
          v.band === band ? [[i, v.ssid + " · " + v.id]] : [],
        ),
      );
    if (!pick("2g") || !pick("5g"))
      return form("Общее имя", "Нужны две домашние точки 2,4 и 5 ГГц.");
    form(
      "Общее имя",
      '<form id="bothNames"><label>2,4 ГГц<select name="low">' +
        pick("2g") +
        '</select></label><label>5 ГГц<select name="high">' +
        pick("5g") +
        '</select></label><label>Новое имя<input required maxlength=32 name="newName"></label><p>Меняются только имена двух выбранных точек. Гостевой Mango-Guest исключён. Пароли и защита не меняются. Для роуминга согласуйте их заранее. Подключитесь по кабелю.</p><button class="primary">Применить с подтверждением</button></form>',
    );
    $("#bothNames").onsubmit = (e) => {
      e.preventDefault();
      const f = e.target.elements,
        choice = [rows[f.low.value], rows[f.high.value]];
      if (choice.some((v) => !v)) return;
      change(() => backend.joinNames(choice, f.newName.value));
    };
  }
  function radioScenarios() {
    const usb = (state.devices || []).filter((d) => validMac(d.mac));
    const list = usb
      .map((d, i) => ticks("capable" + i, esc(d.name), modelKnown.has(d.mac)))
      .join("");
    form(
      "Сценарии Wi-Fi",
      card(
        "Старый датчик 2,4 ГГц",
        "<p>Проверьте поддержку WPA2 с AES на приборе. Создайте отдельную изолированную сеть 2,4 ГГц с уникальным паролем. Закройте доступ к управлению. Для приборов без WPA2 выберите контроллер с защищённым подключением. Сохраните защиту основной сети.</p>",
      ) +
        card(
          "Проверка до включения WPA3",
          '<p>Поставьте отметки только после проверки поддержки на самом устройстве.</p><div id="saeChecks">' +
            list +
            '</div><output id="saeChecksResult"></output>',
        ) +
        card(
          "Мастерская и видеозвонки",
          '<div id="scheduleWifi">' +
            "<p>Расчёт времени на день в часовом поясе браузера. Параметры точек здесь не меняются.</p>" +
            '<label>Запасная точка с<input id="openAt" type=time value="08:00"></label><label>До<input type=time id="closeAt" value="17:00"></label>' +
            '<label>Проверить время<input id="simulateAt" type=time value="11:00"></label><label>Звонок с<input id="callAt" type=time value="10:00"></label><label>До<input type=time id="callEnd" value="12:00"></label></div><output id="scheduleWifiResult"></output>',
        ),
    );
    bindInput("saeChecks", () => {
      const todo = [];
      usb.forEach((d, i) => {
        if ($("#capable" + i).checked) modelKnown.add(d.mac);
        else {
          modelKnown.delete(d.mac);
          todo.push(d.name);
        }
      });
      return !usb.length
        ? "Нет устройств для проверки"
        : todo.length
          ? "Поддержка WPA3 не подтверждена · " + todo.join(", ")
          : "Все устройства отмечены владельцем";
    });
    bindInput("scheduleWifi", () => {
      const t = NetworkPlan.clock($("#simulateAt").value),
        check = (a, b) =>
          NetworkPlan.hourWindow($("#" + a).value, $("#" + b).value, t);
      return (
        "Основная включена · запасная " +
        (check("openAt", "closeAt") ? "включена" : "выключена") +
        " · " +
        (check("callAt", "callEnd")
          ? "отложить смену канала до " + $("#callEnd").value
          : "смена канала по плану")
      );
    });
  }
  const modelKnown = new Set();
  function mapPorts() {
    const lines = devices().map((d) => {
      const events = samplesByDevice.get(d.mac);
      return (
        "<li>" +
        esc(d.name) +
        " · " +
        (d.network ? esc(d.network) : "Подключение неизвестно") +
        (d.portSpeed ? " · " + fmt(d.portSpeed) + " Мбит/с" : "") +
        (events
          ? "<small>" +
            events
              .map(([at, name]) => time(at) + " · " + esc(name))
              .join(" → ") +
            "</small>"
          : "") +
        "</li>"
      );
    });
    form(
      "Схема подключений",
      "<p>Маршрут IPv4 → " +
        esc(state.wan.name) +
        "</p><p>При отсутствии данных интерфейса связь устройства с портом неизвестна. Для радиосети здесь хранится только история наблюдаемых подключений, краткие переходы между опросами могут быть пропущены.</p><ul>" +
        lines.join("") +
        "</ul>",
    );
  }
  function exportFile(name, rows) {
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(rows, null, 2)], { type: "application/json" }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
  }
  function anonymous() {
    const labels = new Map();
    const report = devices().map((d) => {
      const id = d.mac || d.ip || d;
      if (!labels.has(id))
        labels.set(
          id,
          "Клиент " +
            Array.from(crypto.getRandomValues(new Uint8Array(6)), (k) =>
              k.toString(16).padStart(2, "0"),
            ).join(""),
        );
      return {
        label: labels.get(id),
        lease: Boolean(d.ip),
        blocked: state.blocked ? state.blocked.includes(d.mac) : null,
        observations: (samplesByDevice.get(d.mac) || []).length,
      };
    });
    form(
      "Анонимная ведомость",
      "<p>Случайные обозначения действуют до закрытия ведомости. Перед повторной выгрузкой откройте её снова.</p><pre>" +
        esc(JSON.stringify(report, null, 2)) +
        "</pre>" +
        B("getAnonymous", "Скачать и закрыть"),
    );
    hook("getAnonymous", () => {
      exportFile("clients.json", report);
      modal.close();
    });
  }
  function restoreNames() {
    const labels = [...household.notes.entries()].map(([mac, entry]) => [
      mac,
      entry.name || "",
      entry.room || "",
    ]);
    form(
      "Перенос подписей",
      "<p>Файл содержит MAC, подписи и комнаты. Не передавайте посторонним. При импорте меняются только подписи этой вкладки, правила сохраняются.</p>" +
        B("saveNames", "Выгрузить подписи") +
        '<label>Выбрать копию<input id="labelFile" type=file accept=".json"></label><output id="howMany"></output>' +
        B("applyLabels", "Перенести известные"),
    );
    hook("saveNames", () => exportFile("private-names.json", labels));
    let staged = [];
    const apply = $("#applyLabels"),
      file = $("#labelFile");
    apply.disabled = true;
    file.onchange = async () => {
      apply.disabled = true;
      const selected = file.files[0];
      try {
        if (!selected || selected.size > 32000) throw Error();
        const data = JSON.parse(await selected.text());
        if (!file.isConnected || file.files[0] !== selected) return;
        if (
          !Array.isArray(data) ||
          data.length > 250 ||
          data.some(
            (r) =>
              !Array.isArray(r) ||
              r.length !== 3 ||
              !validMac(r[0]) ||
              r.slice(1).some((s) => typeof s !== "string" || s.length > 80),
          )
        )
          throw Error();
        staged = data.filter(([mac]) => devices().some((d) => d.mac === mac));
        $("#howMany").textContent = "К переносу · " + staged.length;
        apply.disabled = !staged.length;
      } catch {
        if (file.isConnected)
          $("#howMany").textContent = "Проверьте файл подписей";
      }
    };
    apply.onclick = () => {
      for (const [mac, name, room] of staged)
        household.notes.set(mac, { ...household.notes.get(mac), name, room });
      modal.close();
      render();
    };
  }

  function training() {
    if (!demo) return;
    const cases = [
      ["", "Обычный режим"],
      ["wan", "Нет связи WAN"],
      ["ram", "Мало свободной памяти"],
      ...(!stock
        ? [
            ["wifi", "Радиомодуль выключен"],
            ["speed", "Линия 100 Мбит/с"],
          ]
        : []),
    ];
    form(
      "Учебная панель",
      "<p>Выберите сбой перед передачей экрана ученику. Во время упражнения доступны обычные разделы с демонстрационными показаниями.</p>" +
        (!lesson
          ? '<label>Сценарий<select id="failureChoice">' +
            opts(cases) +
            "</select></label>" +
            B("startDrill", "Начать")
          : '<label>Что произошло?<select id="answerChoice">' +
            opts(cases) +
            "</select></label>" +
            B("gradeDrill", "Проверить ответ") +
            '<p id="explain"></p>' +
            B("endDrill", "Завершить упражнение")) +
        (stock
          ? ""
          : "<h3>Возврат при потере связи</h3><p>В демо имя одной сети изменится на 8 секунд. Не подтверждайте его, чтобы увидеть возврат предыдущего имени. Домашний роутер не затрагивается.</p>" +
            B("lostDemo", "Репетиция отключения")),
    );
    const set = async (key) => {
      lesson = key;
      modal.close();
      await refresh();
    };
    hook("startDrill", () => set($("#failureChoice").value));
    hook(
      "gradeDrill",
      () =>
        ($("#explain").textContent =
          $("#answerChoice").value === lesson
            ? "✓ Верно · " + cases.find((x) => x[0] === lesson)[1]
            : "Проверьте обзор, Интернет и Wi-Fi ещё раз"),
    );
    hook("endDrill", () => set(null));
    hook("lostDemo", () => {
      if (!demo || !backend.state?.wifi?.length) return;
      const row = backend.state.wifi[0],
        old = row.ssid,
        next = "Учебная сеть";
      // Use the demo transaction itself. Never stage a real UCI operation.
      const original = row.ssid;
      backend.before = structuredClone(backend.state);
      row.ssid = next;
      const end = Date.now() + 8000;
      const api = backend;
      pending = true;
      show(
        "Демо · связь потеряна",
        "<p>Новое имя · " +
          esc(next) +
          '</p><p>Нет подтверждения. Автоматический откат через <strong id="drillTime">8 с</strong></p>' +
          B("undoDemo", "Вернуть сейчас"),
      );
      const tick = async () => {
        if (api !== backend) {
          clearInterval(loop);
          return;
        }
        const remaining = end - Date.now();
        if ($("#drillTime"))
          $("#drillTime").textContent =
            Math.max(0, Math.ceil(remaining / 1000)) + " с";
        if (remaining <= 0) {
          clearInterval(loop);
          await api.resolve(false);
          pending = false;
          show(
            "Откат выполнен",
            '<p id="rollbackResult">✓ Восстановлено · ' +
              esc(api.state.wifi[0].ssid) +
              "</p>",
          );
          state = await api.snapshot();
          render();
        }
      };
      const loop = setInterval(tick, 200);
      hook("undoDemo", async () => {
        clearInterval(loop);
        await api.resolve(false);
        pending = false;
        modal.close();
        refresh();
      });
    });
  }
  function hotel() {
    if (!demo || stock) return;
    if (!guestPlans.length)
      guestPlans = [0, 1].map(() => ({
        until: 0,
        count: 0,
        limit: 3,
        band: 10,
      }));
    form(
      "Тренажёр двух гостевых точек",
      '<p>Независимые виртуальные точки. Действия в этом тренажёре не изменяют брони Mango-Guest.</p><label>Общая скорость, Мбит/с<input type=number id="hotelSpeed" value=50 min=1 max=10000></label>' +
        guestPlans
          .map(
            (r, i) =>
              '<fieldset id="unit' +
              i +
              '"><legend>Апартаменты ' +
              (i + 1) +
              "</legend>" +
              '<label>Максимум устройств<input type=number min=1 max=100 id="max' +
              i +
              '" value="' +
              r.limit +
              '"></label>' +
              '<label>Общий предел, Мбит/с<input type=number min=1 max=10000 id="band' +
              i +
              '" value="' +
              r.band +
              '"></label>' +
              B("checkIn" + i, "Бронь на сутки") +
              B("connect" + i, "Добавить устройство") +
              B("leave" + i, "Выезд") +
              '<output id="info' +
              i +
              '"></output></fieldset>',
          )
          .join("") +
        '<p id="ownerRate"></p>',
    );
    const update = () => {
      let sum = 0;
      guestPlans.forEach((r, i) => {
        if (r.until <= Date.now()) {
          r.until = 0;
          r.count = 0;
        }
        if (r.until) sum += r.band;
        $("#info" + i).textContent = r.until
          ? r.count +
            " / " +
            r.limit +
            " · максимум на всех " +
            r.band +
            " Мбит/с"
          : "Свободно";
        $("#checkIn" + i).disabled = !!r.until;
        $("#connect" + i).disabled = $("#leave" + i).disabled = !r.until;
        $("#max" + i).disabled = $("#band" + i).disabled = !!r.until;
      });
      $("#ownerRate").textContent =
        "Запас владельцу при полной нагрузке · " +
        Math.max(0, $("#hotelSpeed").valueAsNumber - sum) +
        " Мбит/с";
      $("#hotelSpeed").disabled = sum > 0;
    };
    guestPlans.forEach((r, i) => {
      hook("checkIn" + i, () => {
        const cap = $("#band" + i).valueAsNumber,
          total = $("#hotelSpeed").valueAsNumber;
        if (
          !Number.isInteger(total) ||
          !Number.isInteger(cap) ||
          cap < 1 ||
          total > 10000 ||
          cap + guestPlans[1 - i].band * Number(guestPlans[1 - i].until > 0) >=
            total ||
          !$("#max" + i).reportValidity() ||
          !$("#max" + i).value
        )
          return ($("#ownerRate").textContent = "Оставьте запас владельцу");
        r.limit = $("#max" + i).valueAsNumber;
        r.band = cap;
        r.until = Date.now() + 86400000;
        update();
      });
      hook("connect" + i, () => {
        update();
        if (!r.until) return;
        if (r.count >= r.limit)
          return ($("#info" + i).textContent =
            "Отказ · достигнут лимит устройств");
        r.count++;
        update();
      });
      hook("leave" + i, () => {
        r.until = 0;
        update();
      });
    });
    $("#hotelSpeed").onchange = update;
    update();
  }
  function bind() {
    hook("myView", homeEditor);
    hook("aboutMetrics", () => reference());
    hook("restoreNames", restoreNames);
    hook("instructor", training);
    hook("hotel", hotel);
    hook("anonymous", anonymous);
    hook("radioPlan", radioScenarios);
    hook("sameWifi", names);
    hook("mapPorts", mapPorts);
    hook("restoreLab", () => Lab.restore());
    hook("fieldLab", () => Lab.field(history));
    hook("statusLab", () => Lab.status(history));
    const container = $(".focusMeter");
    if (container) {
      const shift = (d) => {
        large = (large + metrics().length + d) % metrics().length;
        render();
      };
      hook("moreMeter", () => shift(1));
      hook("backMeter", () => shift(-1));
      let start;
      container.ontouchstart = (e) => {
        const p = e.touches[0];
        start = [p.clientX, p.clientY];
      };
      container.ontouchend = (e) => {
        const p = e.changedTouches[0];
        if (!p || !start) return;
        const dx = start[0] - p.clientX;
        if (Math.abs(dx) > 35 && Math.abs(dx) > Math.abs(start[1] - p.clientY))
          shift(Math.sign(dx));
      };
    }
    for (const [selector, k] of [
      [".meters>div:first-child", "uptime"],
      [".meters>div:nth-child(2)", "ram"],
      [".meters>div:last-child", "cpu"],
      [".rates>div", "speed"],
      ["[data-metric]", null],
    ]) {
      for (const el of root.querySelectorAll(selector)) {
        el.tabIndex = 0;
        el.setAttribute("role", "button");
        el.onclick = () => reference(k || el.dataset.metric);
        if (el.tagName !== "BUTTON")
          el.onkeydown = (e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              el.click();
            }
          };
      }
    }
  }
  function reset() {
    unsafe = false;
    lesson = null;
    hidden.clear();
    first = "graph";
    large = 0;
    history = [];
    ports = [];
    samplesByDevice.clear();
    seen.clear();
    modelKnown.clear();
    guestPlans = [];
    Lab.reset();
  }
  return {
    bar,
    home,
    system,
    link,
    wireless,
    devices: devicesView,
    bind,
    training,
    reset,
    observe,
    demoAdjust,
    privatePage,
    get masked() {
      return unsafe;
    },
    privacy() {
      privacy();
      if (unsafe) broadcast("mask");
    },
    broadcast,
  };
})();
