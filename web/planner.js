"use strict";
const Planner = (() => {
  const P = NetworkPlan;
  let shell,
    devices = [], reservations=[],
    stock = false,
    example = false,
    tab = "lan",
    ticker,
    model;
  const q = (id) => shell.querySelector("#" + id);
  const v = (id) => q(id).value.trim();
  const yes = (id) => q(id).checked;
  const n = (id, a, b, whole = false) => P.number(v(id), a, b, whole);
  const field = (id, title, value = "", kind = "text", extra = "") =>
    "<label>" +
    title +
    '<input id="' +
    id +
    '" type="' +
    kind +
    '" value="' +
    esc(value) +
    '" ' +
    extra +
    "></label>";
  const number = (id, title, value) =>
    field(id, title, value, "text", 'inputmode="decimal" maxlength="16"');
  const time = (id, title, value) => field(id, title, value, "time");
  const pick = (id, title, options) =>
    "<label>" +
    title +
    '<select id="' +
    id +
    '">' +
    options
      .map(([a, b]) => '<option value="' + esc(a) + '">' + esc(b) + "</option>")
      .join("") +
    "</select></label>";
  const flag = (id, title, active = false) =>
    '<label class="inline"><input type="checkbox" id="' +
    id +
    '" ' +
    (active ? "checked" : "") +
    ">" +
    title +
    "</label>";
  const area = (id, title, placeholder) =>
    "<label>" +
    title +
    '<textarea spellcheck="false" id="' +
    id +
    '" placeholder="' +
    esc(placeholder) +
    '" maxlength="120000"></textarea></label>';
  const row = (...fields) => '<div class="prow">' + fields.join("") + "</div>";
  const button = (id, title, main = false) =>
    '<button type="button" id="' +
    id +
    '" class="' +
    (main ? "pgo" : "") +
    '">' +
    title +
    "</button>";
  const tools = (...buttons) =>
    '<div class="ptools">' + buttons.join("") + "</div>";
  const card = (title, body, result, wide = false) =>
    '<section class="' +
    (wide ? "wide" : "") +
    '"><h3>' +
    title +
    "</h3>" +
    body +
    '<div class="presult" aria-live="polite" id="' +
    result +
    '"></div></section>';
  const p = (s) => "<p>" + s + "</p>";
  const lines = (items) =>
    '<div class="plines">' +
    items.map((t) => "<span>" + esc(t) + "</span>").join("") +
    "</div>";
  const table = (headers, rows) =>
    rows.length
      ? '<div class="ptbl"><table><thead><tr>' +
        headers.map((t) => "<th>" + esc(t) + "</th>").join("") +
        "</tr></thead><tbody>" +
        rows
          .map(
            (cells) =>
              "<tr>" +
              cells.map((t) => "<td>" + esc(t) + "</td>").join("") +
              "</tr>",
          )
          .join("") +
        "</tbody></table></div>"
      : "";
  const percent = (ratio) => fmt(100 * ratio) + "%";
  const bar = (first, second = 0) =>
    '<div class="pbar"><i style="width:' +
    Math.min(100, Math.max(0, 100 * first)) +
    '%"></i><i style="width:' +
    Math.max(0, Math.min(100, second * 100)) +
    '%"></i></div>';
  const pack = (key, content) =>
    '<div class="pdeck" data-section="' +
    key +
    '" hidden>' +
    content +
    "</div>";
  const tickText = (ms) =>
    Math.floor(ms / 3600000) +
    " ч " +
    Math.floor((ms % 3600000) / 60000) +
    " мин " +
    Math.floor((ms % 60000) / 1000) +
    " с";
  const clientOptions = () =>
    devices.filter((d) => d.ip).map((d) => [d.ip, d.name + " · " + d.ip]);
  const dateNow = () => {
    const d = new Date();
    return [
      d.getFullYear(),
      String(d.getMonth() + 1).padStart(2, "0"),
      String(d.getDate()).padStart(2, "0"),
    ].join("-");
  };
  function layout() {
    const sampleDevice = devices[0]?.ip || "192.168.1.21";
    const tabs = [
      ["lan", "Адреса"],
      ["access", "Доступ"],
      ["radio", "Эфир"],
      ["rooms", "Комнаты"],
      ...(!stock ? [["mobile", "Тарифы"]] : []),
      ["qos", "Скорость"],
      ["paths", "Маршруты"],
      ["measure", "Измерения"],
    ];
    return (
      '<p class="hint"><span class="local">Локальный расчёт · ' +
      (stock ? "BE7000 · только чтение" : "AX3600") +
      "</span><br>" +
      (example
        ? "Демонстрационные устройства. "
        : "Список устройств взят из последнего снимка. ") +
      "Остальные значения вводятся вручную. Начальные настройки приведены для примера. План не меняет работу роутера и очищается при выходе или обновлении страницы.</p>" +
      '<div class="ptabs">' +
      tabs
        .map(
          ([id, label]) =>
            '<button type="button" data-planner="' +
            id +
            '">' +
            label +
            "</button>",
        )
        .join("") +
      "</div>" +
      '<div class="notes" id="pnotice" role="status"></div>' +
      pack(
        "lan",
        card(
          "Адресное пространство",
          p(
            "Для расчёта укажите фактическую сеть и диапазон DHCP. Занятые адреса учитываются один раз.",
          ) +
            row(
              field("pllan", "Подсеть", "192.168.1.0/24"),
              field("plgw", "Шлюз", "192.168.1.1"),
            ) +
            row(
              field("plfirst", "Начало", "192.168.1.20"),
              field("pllast", "Конец", "192.168.1.219"),
            ) +
            area(
              "plres",
              "План резервов · IP и MAC или метка",
              "192.168.1.70;Принтер",
            ) +
            row(
              field("plcand", "Проверить IPv4", "192.168.1.70"),
              field("plid", "MAC или метка", "Принтер"),
            ) +
            button("pladd", "Внести в план", true),
          "plcapacity",
        ) +
          card(
            "Действующие адреса",
            p(
              stock
                ? "BE7000 не передаёт сведения об арендах. Учтены только видимые адреса."
                : "До конца аренды по данным DHCP. Обновление возможно раньше. Фактический момент выдачи новых параметров зависит от клиента. Неизвестный срок считается занятым.",
            ),
            "plleases",
          ) +
          card(
            "Имена и DNS",
            p(
              "Проверка локальной записи home.arpa и выдачи DNS для профиля при следующем запросе DHCP.",
            ) +
              row(
                field("pllabel", "Имя", "backup"),
                field("plhost", "Локальный адрес", sampleDevice),
                field("plquery", "Проверить имя", "backup.home.arpa"),
              ) +
              row(
                field("plgroup", "Профиль", "Детский"),
                field("plmembers", "IP профиля через пробел", sampleDevice),
                field("pldns", "Резолвер IPv4", "192.168.1.1"),
              ) +
              row(
                field("pldnsclient", "IP клиента", sampleDevice),
                pick("plscope", "Запрос", [
                  ["local", "Из домашней сети"],
                  ["public", "Из интернета"],
                ]),
              ),
            "pldnsresult",
            true,
          ),
      ) +
      pack(
        "access",
        card(
          "Изоляция и печать",
          p(
            "Макет межсетевого экрана для исходящего TCP. Датчики получают только MQTT через TLS до контроллера. Компьютеры получают только IPP до принтера.",
          ) +
            field(
              "plsensors",
              "Адреса датчиков через пробел",
              "192.168.20.12",
            ) +
            field(
              "plprinters",
              "Адреса компьютеров через пробел",
              sampleDevice,
            ) +
            row(
              field("plcontroller", "Контроллер", "192.168.1.9"),
              field("plprinter", "Принтер", "192.168.1.70"),
            ) +
            row(
              field("plfrom", "Откуда", sampleDevice),
              field("plto", "Куда", "192.168.1.70"),
              number("plport", "Порт", 631),
            ),
          "plservice",
        ) +
          card(
            "Календарь устройства",
            p(
              "Время браузера. Интервал может заканчиваться на следующий день. Действует только в модели.",
            ) +
              pick(
                "plcalendar",
                "Устройство",
                clientOptions().length
                  ? clientOptions()
                  : [[sampleDevice, sampleDevice]],
              ) +
              '<div class="prow">' +
              P.weekdays
                .map((day, i) => flag("plday" + i, day, i < 5))
                .join("") +
              "</div>" +
              row(time("plbegin", "С", "08:00"), time("plend", "До", "20:00")) +
              tools(
                button("plextend", "+20 минут", true),
                button("plstop", "Убрать исключение"),
              ),
            "placcess",
          ),
      ) +
      pack(
        "radio",
        card(
          "План канала",
          p(
            "Разрешённые каналы определяются страной и драйвером. Указывайте интервалы в мс, не накопительные счётчики. Своя передача входит в общее занятое время.",
          ) +
            field("plallowed", "Разрешённые номера", "1, 6, 11") +
            area(
              "plbusy",
              "Канал · замер · занято · своя передача",
              "1;1000;520;120\n6;1000;75;25",
            ) +
            button("plsample", "Пример измерений"),
          "plrank",
        ) +
          card(
            "Полоса и DFS",
            row(
              number("plfreq", "Центр полосы, МГц", 5210),
              pick(
                "plwidth",
                "Ширина, МГц",
                [20, 40, 80, 160].map((v) => [v, v]),
              ),
            ) +
              p(
                "Для DFS укажите состояние, которое сообщил драйвер. Завершение таймера не разрешает вещание.",
              ) +
              row(
                pick("pldfs", "Состояние", [
                  ["unknown", "Нет сведений"],
                  ["listen", "Прослушивание CAC"],
                  ["radar", "Обнаружен радар"],
                  ["ok", "Готово по данным драйвера"],
                ]),
                number("plseconds", "Осталось, с", 60),
              ) +
              button("plcac", "Запустить отсчёт по замеру"),
            "plband",
          ) +
          card(
            "Время эфира и повторы",
            p(
              "Для одной точки доступа за один интервал. Передачи включают повторы. Выделяются доли от 15% при 100 и более попытках. Скорости отражают согласование радиолинии.",
            ) +
              area(
                "plwire",
                "Клиент · попытки · повторы · приём и отправка, Мбит/с · эфир, мс · трафик, МиБ",
                "Планшет;200;10;144;72;160;3",
              ) +
              button("plrfexample", "Сравнить пример"),
            "plairtime",
            true,
          ),
      ) +
      pack(
        "rooms",
        card(
          "План помещения",
          p(
            "Локальное изображение PNG или JPEG до 4 МиБ. Измерений вне отмеченных точек нет. Выберите место на плане после ввода сигнала справа.",
          ) +
            field(
              "plfloorfile",
              "Открыть изображение",
              "",
              "file",
              'accept="image/png,image/jpeg"',
            ) +
            '<canvas id="plfloor" width=600 height=420 tabindex=0 aria-label="План без интерполяции"></canvas>',
          "plfloorstatus",
        ) +
          card(
            "Сравнение на одном устройстве",
            row(
              field("plphone", "Метка телефона", "Телефон"),
              field("plroom", "Комната", "Спальня"),
            ) +
              row(
                pick("plphase", "Расположение роутера", [
                  [0, "Исходное"],
                  [1, "После переноса"],
                ]),
                number("plsignal", "Сигнал, дБм", -68),
              ) +
              row(number("plx", "X, %", 50), number("ply", "Y, %", 50)) +
              tools(
                button("plplace", "Отметить", true),
                button("plundo", "Удалить последнюю точку"),
              ) +
              p(
                "Без плана можно использовать координаты в процентах. Сравнивается среднее показаний одного телефона в одной комнате.",
              ),
            "plroomstats",
          ),
      ) +
      (stock ? "" : mobileForm()) +
      speedForm() +
      routeForm(sampleDevice) +
      pack("measure",card("Разбор измерений",
        '<label>Задача<select id="measureKind"></select></label>' +
        '<p id="measureHint"></p>' +
        '<label>Данные JSON · сначала показан пример<textarea id="measureInput" spellcheck="false" rows="12" maxlength="120000"></textarea></label>' +
        p("Используйте условные метки. Не вводите пароли и персональные данные. Обработка выполняется в браузере.") +
        tools(button("measureRun","Рассчитать",true),button("measureExample","Вернуть пример"),'<button type="button" id="measureSave" disabled>Скачать результат</button>'),
        "measureResult",true))
    );
  }
  function panel(id, calc) {
    const el = q(id);
    let html = "",
      bad = false;
    try {
      html = calc();
    } catch (e) {
      html = esc(e.message);
      bad = true;
    }
    if (el.innerHTML !== html) el.innerHTML = html;
    el.classList.toggle("bad", bad);
  }
  function addresses(id) {
    const list = v(id).split(/\s+/).filter(Boolean);
    list.forEach(P.ip);
    return list;
  }
  function snapshot() {
    return P.pool({
      lan: v("pllan"),
      router: v("plgw"),
      first: v("plfirst"),
      last: v("pllast"),
      reserved: [v("plres"),...reservations.filter(r=>NetworkPlan.network(v("pllan"),30).contains(NetworkPlan.ip(r.ip))).map(r=>r.ip+";"+(r.mac||"Резерв UCI"))].filter(Boolean).join("\n"),
      clients: devices.filter(d=>!d.sources||d.sources.includes("DHCP")),
      candidate: v("plcand"),
    });
  }
  function lan() {
    q("pladd").disabled = true;
    panel("plcapacity", () => {
      const m = snapshot();
      q("pladd").disabled = !m.allowed;
      return (
        "<strong>" +
        m.used +
        " из " +
        m.total +
        " занято · свободно " +
        (m.total - m.used) +
        "</strong>" +
        bar(m.used / m.total) +
        (reservations.length?p("Резервов UCI на устройстве · "+reservations.length+". В расчёт входят адреса выбранной подсети."):"") +
        p(
          m.busy
            ? "Занято · " + esc([...m.busy].join(", "))
            : m.allowed
              ? "Адрес доступен в расчёте"
              : "Укажите свободный адрес внутри подсети",
        ) +
        (m.conflicts.length
          ? '<div class="flag">Совпадение адресов</div>' +
            table(
              ["IP", "Назначения"],
              m.conflicts.map(([s, owners]) => [s, [...owners].join(" · ")]),
            )
          : "")
      );
    });
    panel("plleases", () => {
      const now = Date.now(),
        list = snapshot().leases;
      return list.length
        ? table(
            ["IP", "Клиент", "Осталось"],
            list.map((d) => [
              d.ip,
              d.id,
              d.expiry == null ? "Неизвестно" : tickText(d.expiry - now),
            ]),
          )
        : "Нет действующих адресов в подсети";
    });
    panel("pldnsresult", () => {
      const name = P.dnsName(v("pllabel")),
        addr = v("plhost"),
        members = addresses("plmembers");
      const net = P.network(v("pllan"), 30),
        ip = P.ip(addr);
      P.check(
        ip > net.base && ip < net.end && addr !== v("plgw"),
        "Нужен адрес устройства в локальной сети",
      );
      P.ip(v("pldns"));
      P.ip(v("pldnsclient"));
      const result =
        v("plscope") === "local" &&
        name === v("plquery").replace(/\.$/, "").toLowerCase()
          ? addr
          : "Нет локального ответа";
      return (
        p(esc(name) + " → " + esc(result)) +
        p(
          "Следующий DHCP · " +
            (members.includes(v("pldnsclient"))
              ? esc(v("plgroup")) + " → " + esc(v("pldns"))
              : "Основной профиль"),
        )
      );
    });
  }
  function access() {
    panel("plservice", () => {
      const from = v("plfrom"),
        target = v("plto"),
        port = n("plport", 1, 65535, true);
      const printer = v("plprinter"),
        controller = v("plcontroller");
      const ok = P.service({ source: from, target, port, controller, printer });
      const sensor = addresses("plsensors").includes(from),
        pc = addresses("plprinters").includes(from);
      const allowed =
        ok &&
        ((sensor && !pc && target === controller) ||
          (pc && !sensor && target === printer));
      return (
        (allowed ? "Разрешено в плане" : "Запрещено в плане") +
        " · " +
        (pc && sensor
          ? "Конфликт групп"
          : sensor
            ? "Датчик"
            : pc
              ? "Компьютер"
              : "Нет разрешений")
      );
    });
    panel("placcess", () => {
      const d = new Date(),
        until = model.extensions.get(v("plcalendar"));
      const a = P.access(
        P.weekdays.map((_, i) => yes("plday" + i)),
        v("plbegin"),
        v("plend"),
        d,
        until,
      );
      return (
        lines(a.week) +
        p(a.active ? "Сейчас разрешено" : "Сейчас запрещено") +
        (until > +d
          ? p("Исключение до " + new Date(until).toLocaleTimeString("ru"))
          : "")
      );
    });
  }
  function radio() {
    panel("plrank", () => {
      const { samples, ranking } = P.survey(v("plbusy"), v("plallowed"));
      const first = ranking[0];
      return (
        (!first
          ? "Нет замеров разрешённых каналов"
          : "Минимум по взвешенным замерам · канал " +
            first.channel +
            " · " +
            percent(first.busy / first.total)) +
        p("Зелёный — своя передача. Оранжевый — остальная занятость.") +
        samples
          .map(
            (s, i) =>
              '<div class="channel"><span class="tag">#' +
              (i + 1) +
              " · " +
              s.channel +
              "</span>" +
              bar(s.own / s.total, (s.busy - s.own) / s.total) +
              " " +
              percent(s.busy / s.total) +
              "</div>",
          )
          .join("")
      );
    });
    panel("plband", () => {
      const center = n("plfreq", 2400, 7125),
        width = n("plwidth", 20, 160);
      const lo = center - width / 2,
        hi = center + width / 2;
      const pending = model.dfsUntil - Date.now();
      return (
        '<div style="text-align:center">' +
        lo +
        " — " +
        center +
        " — " +
        hi +
        " МГц</div>" +
        bar(width / 160) +
        p("Шкала до 160 МГц") +
        p(
          {
            unknown: "Нет данных DFS",
            ok: "Проверка завершена по вашему вводу",
            radar: "Радар обнаружен, канал недоступен",
            listen:
              "Точка молчит, пока проверяется наличие радара. " +
              (pending > 0
                ? tickText(pending)
                : "Уточните состояние у драйвера."),
          }[v("pldfs")],
        )
      );
    });
    panel("plairtime", () => {
      const list = P.clientsRF(v("plwire"));
      return list.length
        ? table(
            ["Клиент", "Повторы", "Приём / передача", "Эфир", "Трафик"],
            list.map((c) => [
              c.id,
              (c.high ? "⚠ " : "") +
                percent(c.ratio) +
                (c.attempts < 100 ? " · мало данных" : ""),
              c.rx +
                " / " +
                c.tx +
                " · " +
                (c.rx === c.tx
                  ? "равны"
                  : c.rx > c.tx
                    ? "ниже отправка"
                    : "ниже приём"),
              c.ms + " мс",
              c.mib + " МиБ",
            ]),
          )
        : "Введите счётчики радиолинии";
    });
  }
  function floor() {
    const canvas = q("plfloor"),
      c = canvas.getContext("2d"),
      w = canvas.width,
      h = canvas.height;
    c.fillStyle = "#e8eff4";
    c.fillRect(0, 0, w, h);
    if (model.image) c.drawImage(model.image, 0, 0, w, h);
    else {
      c.strokeStyle = "#c0d4e1";
      c.beginPath();
      for (let i = 0; i <= 10; i++) {
        c.moveTo((i * w) / 10, 0);
        c.lineTo((i * w) / 10, h);
        c.moveTo(0, (i * h) / 10);
        c.lineTo(w, (i * h) / 10);
      }
      c.stroke();
    }
    const points = model.points.filter(
      (p) => p.id === v("plphone") && p.phase === +v("plphase"),
    );
    for (const pt of points) {
      const x = (pt.x * w) / 100,
        y = (pt.y * h) / 100;
      c.fillStyle = "#113447";
      c.beginPath();
      c.arc(x, y, 11, 0, Math.PI * 2);
      c.fill();
      c.lineWidth = 4;
      c.strokeStyle = "#fff";
      c.stroke();
      const tx = Math.min(Math.max(x + 10, 4), w - 80),
        ty = Math.max(27, y - 9);
      c.fillStyle = "#113447";
      c.fillRect(tx, ty - 23, 76, 29);
      c.fillStyle = "#fff";
      c.font = "bold 21px sans-serif";
      c.fillText(pt.signal, tx + 6, ty);
    }
    panel("plfloorstatus", () =>
      points.length
        ? "Показано точек · " + points.length
        : "Для выбранной серии точек пока нет",
    );
    panel("plroomstats", () => {
      const values = P.rooms(model.points, v("plphone"));
      return values.length
        ? table(
            ["Комната", "До", "После", "Изменение"],
            values.map(({ room, a, b, delta }) => [
              room,
              fmt(a),
              fmt(b),
              delta === null
                ? "—"
                : (delta > 0 ? "+" : "") + fmt(delta) + " дБ",
            ]),
          )
        : "Добавьте первое измерение";
    });
  }

  const tariff = (id) =>
    "<h4>" +
    (id === "A" ? "A · Основной" : "B · Резерв") +
    "</h4>" +
    row(
      number("pllimit" + id, "Пакет, ГиБ", id === "A" ? 500 : 40),
      number("plbill" + id, "День списания", 1),
      number("plcounter" + id, "У оператора, ГиБ", ""),
    ) +
    pick("plshort" + id, "Если в месяце нет этого дня", [
      ["last", "Последний день месяца"],
      ["next", "Первое число следующего месяца"],
    ]) +
    flag("plnight" + id, "Бесплатные часы") +
    row(
      time("plnightStart" + id, "Бесплатно с", "23:00"),
      time("plnightEnd" + id, "До", "06:00"),
    );
  function mobileForm() {
    return pack(
      "mobile",
      card(
        "История устройств · ГиБ",
        p(
          "Укажите отсчёты за интервалы без пересечения в местном времени тарифа. Для нулевого дня добавьте строку с нулевым расходом. Для бесплатных часов делите замеры по границе периода.",
        ) +
          area(
            "plhistory",
            "Дата и время · тариф · устройство · загрузка · отдача",
            "2026-01-02 02:00;B;NAS;2.7;0.5",
          ) +
          tools(
            button("plhistoryExample", "Пример за неделю"),
            button("plhistoryReset", "Очистить пример"),
          ) +
          row(
            field("pltoday", "День расчёта", dateNow(), "date"),
            field("plfilter", "Устройство или пусто"),
            pick("plspan", "Шаг истории", [
              ["week", "Неделя"],
              ["day", "День"],
              ["month", "Месяц"],
            ]),
          ) +
          tools(
            button("plprev", "Раньше"),
            button("plnow", "Текущий период"),
            button("plnext", "Позже"),
          ) +
          flag(
            "plclosed",
            "За прошедшие даты с записями загружены полные сутки по указанным тарифам",
          ),
        "plseries",
        true,
      ) +
        ["A", "B"]
          .map((id) => card("Биллинг " + id, tariff(id), "plusage" + id))
          .join("") +
        card(
          "Выбор внешнего канала",
          p(
            "Просмотр сценария AX3600. Расчёт по состоянию в момент ввода. Переход на платное подключение требует явной политики.",
          ) +
            pick("plexpense", "Правило оплаты", [
              ["", "Сначала выберите правило"],
              ["never", "Не расходовать мобильный интернет"],
              ["cap", "Только в пределах пакета B"],
              ["allow", "Разрешить сверх пакета B"],
            ]) +
            row(
              pick("plprovider", "Основной канал", [
                ["up", "Есть связь"],
                ["down", "Нет связи"],
              ]),
              flag("plactive", "Уже на резерве"),
            ) +
            row(
              number("plstable", "Стабильно, с", 0),
              number("plhold", "Ждать, с", 60),
            ) +
            row(
              field("plsubset", "Разрешённые устройства через пробел", "NAS"),
              field("pltested", "Проверить устройство", "NAS"),
            ),
          "plswitch",
        ) +
        card(
          "События расходов",
          p(
            "Только в этой вкладке. Пороги 50%, 80% и 100% регистрируются при сверке один раз за период для каждого тарифа.",
          ) + button("plalert", "Сверить пороги", true),
          "plalerts",
        ),
    );
  }
  const historyData = () => P.journal(v("plhistory"), P.date(v("pltoday")));
  function tariffStats(id) {
    const today = P.date(v("pltoday")),
      limit = n("pllimit" + id, 0.001, 1e9);
    const config = {
      limit,
      bill: n("plbill" + id, 1, 31, true),
      short: v("plshort" + id),
      night: yes("plnight" + id),
      begin: v("plnightStart" + id),
      end: v("plnightEnd" + id),
      complete: yes("plclosed"),
    };
    P.check(
      !config.night || config.begin !== config.end,
      "Задайте разные границы бесплатных часов",
    );
    return { ...P.usage(historyData(), today, id, config), limit };
  }
  function mobile() {
    panel("plseries", () => {
      const { from, to, bins } = P.series(
        historyData(),
        v("plspan"),
        model.offset,
        v("plfilter"),
        P.date(v("pltoday")),
      );
      q("plnext").disabled = model.offset === 0;
      return (
        P.iso(from) +
        " — " +
        P.iso(to - 1) +
        (bins.length
          ? table(
              ["Устройство", "↓ ГиБ", "↑ ГиБ"],
              bins.map((d) => [d.key, fmt(d.rx, 3), fmt(d.tx, 3)]),
            )
          : p("Нет записей для этого периода"))
      );
    });
    for (const id of ["A", "B"])
      panel("plusage" + id, () => {
        const usage = tariffStats(id);
        const { from, to, free, paid, limit, left, days, remaining } = usage;
        const reported = v("plcounter" + id)
          ? n("plcounter" + id, 0, 1e10)
          : null;
        const forecast = !left
          ? "Пакет исчерпан"
          : remaining == null
            ? "Недостаточно завершённых суток с трафиком"
            : remaining >= to - P.date(v("pltoday"))
              ? "По среднему до обновления хватит"
              : "Хватит примерно на " + fmt(remaining, 1) + " сут.";
        return (
          p(P.iso(from) + " · обновление " + P.iso(to)) +
          bar(paid / limit) +
          p(
            "Учтено " +
              fmt(paid, 3) +
              " из " +
              limit +
              " ГиБ · осталось " +
              fmt(left, 3) +
              " · бесплатно " +
              fmt(free, 3),
          ) +
          (reported != null
            ? p(
                "Учтено минус счётчик оператора · " +
                  fmt(paid - reported, 3) +
                  " ГиБ",
              )
            : "") +
          p("Полных суток · " + days + " · " + forecast)
        );
      });
    panel("plswitch", () => {
      const { paid, limit } = tariffStats("B");
      const stable = n("plstable", 0, 1e9, true),
        hold = n("plhold", 0, 1e9, true);
      const result = P.failover({
        policy: v("plexpense"),
        up: v("plprovider") === "up",
        reserveActive: yes("plactive"),
        stable,
        hold,
        paid,
        limit,
        selected:
          !!v("pltested") && v("plsubset").split(/\s+/).includes(v("pltested")),
      });
      return (
        {
          choose: "Нужно выбрать правило оплаты",
          main: "Основной канал A",
          reserve: "Мобильный резерв B",
          deny: "Нет разрешённого выхода",
        }[result] +
        (yes("plactive") && v("plprovider") === "up" && hold > stable
          ? p(
              "До возврата на A осталось " +
                (hold - stable) +
                " с устойчивой связи",
            )
          : "")
      );
    });
    panel("plalerts", () =>
      model.events.size
        ? [...model.events]
            .reverse()
            .map((t) => p(esc(t)))
            .join("")
        : "Нет событий",
    );
  }
  function speedForm() {
    return pack(
      "qos",
      card(
        "Профили SQM",
        p(
          "Предварительная проверка очередей. При настройке лимита оставьте запас относительно измеренной пропускной способности линии.",
        ) +
          row(
            pick("plqueue", "Очередь", [
              ["cake", "CAKE"],
              ["fq", "fq_codel"],
              ["off", "Без SQM"],
            ]),
            pick("ploffload", "Ускорение", [
              ["none", "Отключено"],
              ["sw", "Программное"],
              ["hw", "Аппаратное"],
            ]),
          ) +
          row(
            number("pldownA", "A · ↓ Мбит/с", 100),
            number("plupA", "A · ↑ Мбит/с", 20),
          ) +
          row(
            number("pldownB", "B · ↓ Мбит/с", 20),
            number("plupB", "B · ↑ Мбит/с", 5),
          ) +
          pick("plselected", "Для расчёта", [
            ["A", "Канал A"],
            ["B", "Канал B"],
          ]) +
          field("plcores", "Загрузка каждого ядра, % через пробел") +
          p(
            "Укажите реальные замеры при включённом SQM. Средняя нагрузка роутера не даёт статистики отдельных ядер.",
          ) +
          row(
            number("pldownMeasured", "Фактическая ↓", ""),
            number("plupMeasured", "Фактическая ↑", ""),
          ),
        "plconflict",
      ) +
        card(
          "Задержка при передаче",
          p(
            "Тест не запускает передачу. Введите серии задержек до одного узла, измеренные с разрешения владельца сети в одинаковых условиях.",
          ) +
            field("plidle", "Без передачи, мс через пробел") +
            field("plstress", "Под нагрузкой, мс через пробел") +
            flag("plconsent", "Тест согласован, серии сопоставимы"),
          "pllatency",
        ) +
        card(
          "Распределение полосы",
          p(
            "Модель ограниченной полосы. Укажите устройства по одному в строке. Повторяйте одинаковую гарантию у участников одной группы, она учитывается однократно. Значения в Мбит/с.",
          ) +
            area(
              "pldemand",
              "Устройство · группа · гарантия группы · спрос · число потоков",
              "Ноутбук;Дом;10;80;1\nNAS;Дом;10;80;10",
            ) +
            tools(button("plqexample", "Пример распределения")) +
            row(
              pick("pldir", "Направление", [
                ["down", "Загрузка"],
                ["up", "Отдача"],
              ]),
              field("plmeeting", "Рабочее устройство", "Ноутбук"),
              number("plminutes", "Встреча, мин", 30),
            ) +
            tools(
              button("plstartmeeting", "Удвоить вес на время встречи"),
              button("plfinishmeeting", "Закончить встречу"),
            ) +
            row(
              field("plnas", "Сервер копий", "NAS"),
              number("pldaycap", "Предел днём", 10),
              number("plnightcap", "Ночью", 80),
            ) +
            row(
              time("plfreefrom", "Ночь с", "23:00"),
              time("plfreeto", "До", "06:00"),
              field("plsimulate", "Часы модели или текущее время", "", "time"),
            ) +
            p(
              "Между группами делится остаток после гарантий. Свободная доля перераспределяется. Внутри группы полоса делится между устройствами независимо от количества потоков.",
            ),
          "plallocation",
          true,
        ),
    );
  }
  function speed() {
    const channel = v("plselected");
    panel("plconflict", () => {
      const down = n("pldown" + channel, 0.001, 1e7),
        up = n("plup" + channel, 0.001, 1e7);
      const sqm = v("plqueue") !== "off";
      const cores = v("plcores")
        ? v("plcores")
            .split(/\s+/)
            .map((x) => P.number(x, 0, 100))
        : [];
      const measured = v("pldownMeasured") && v("plupMeasured");
      return (
        (sqm && v("ploffload") !== "none"
          ? '<strong class="flag">Ускорение может обходить очереди. Перед применением отключите его и повторите измерение.</strong>'
          : sqm
            ? "Конфликта с ускорением не видно"
            : "SQM отключён в плане") +
        p("Профиль " + channel + " · ↓ " + down + " · ↑ " + up + " Мбит/с") +
        (sqm && measured
          ? p(
              "Измерено · ↓ " +
                n("pldownMeasured", 0, 1e7) +
                " · ↑ " +
                n("plupMeasured", 0, 1e7) +
                " Мбит/с",
            )
          : "") +
        (sqm && cores.length
          ? cores
              .map(
                (v, i) => p("Ядро " + (i + 1) + " · " + v + "%") + bar(v / 100),
              )
              .join("")
          : "")
      );
    });
    panel("pllatency", () => {
      if (!yes("plconsent")) return "Ожидание подтверждения замеров";
      const idle = P.latency(v("plidle")),
        stress = P.latency(v("plstress"));
      return (
        "Медианы · " +
        fmt(idle) +
        " → " +
        fmt(stress) +
        " мс · Δ " +
        (stress > idle ? "+" : "") +
        fmt(stress - idle) +
        " мс"
      );
    });
    panel("plallocation", () => {
      const date = new Date(),
        minute = v("plsimulate")
          ? P.clock(v("plsimulate"))
          : date.getHours() * 60 + date.getMinutes();
      const night = P.hourWindow(v("plfreefrom"), v("plfreeto"), minute);
      P.check(
        v("plfreefrom") !== v("plfreeto"),
        "Интервал ночи должен быть короче суток",
      );
      const active = model.meetingUntil > +date;
      const capacity = n("pl" + v("pldir") + channel, 0.001, 1e7);
      const cap = n(night ? "plnightcap" : "pldaycap", 0, 1e7);
      const result = P.distribute(
        capacity,
        v("pldemand"),
        active ? model.meeting : "",
        v("plnas"),
        cap,
      );
      const title =
        p(
          channel +
            " · " +
            capacity +
            " Мбит/с · " +
            (night ? "ночь" : "день") +
            " · лимит сервера " +
            cap +
            " Мбит/с",
        ) +
        (active
          ? p(
              "Встреча · " +
                esc(model.meeting) +
                " · до " +
                new Date(model.meetingUntil).toLocaleTimeString("ru"),
            )
          : "");
      return (
        title +
        (result.deficit
          ? '<strong class="flag">Не хватает ' +
            fmt(result.deficit, 3) +
            " Мбит/с для гарантий</strong>"
          : result.list.length
            ? table(
                ["Устройство", "Группа", "Потоки", "Запрос с лимитом", "Доля"],
                result.list.map((x) => [
                  x.id,
                  x.group,
                  x.flows,
                  fmt(x.load, 3),
                  fmt(x.rate, 3),
                ]),
              )
            : "Укажите устройства и их потребности")
      );
    });
  }
  function routeForm(sample) {
    return pack(
      "paths",
      card(
        "WireGuard · состояние",
        p(
          "Без ключей и паролей. Используйте up или down. Возраст последнего обмена в секундах либо знак «−» для отсутствия данных. Объёмы в МиБ.",
        ) +
          area(
            "pltunnels",
            "Имя · состояние · давность · загрузка · отдача",
            "wg0;up;60;12.5;2",
          ) +
          button("pltunnelExample", "Заполнить пример"),
        "pllinks",
      ) +
        card(
          "Проход пакета",
          p(
            "Моделирование IPv4 без отправки пакета. Локальные исключения выше остальных правил. Внутри профиля выбирается первое совпадение. Без совпадения используется WAN.",
          ) +
            row(
              field("plsource", "Источник", sample),
              field("pldest", "Назначение", "203.0.113.51"),
            ) +
            field(
              "pldirect",
              "Локальные исключения CIDR через пробел",
              "192.168.1.0/24",
            ) +
            row(
              pick("plview", "Профиль", [
                ["home", "Дом"],
                ["work", "Работа"],
              ]),
              field("pltesttime", "Местное время или текущее", "", "time"),
            ) +
            tools(
              button("plswap", "Посмотреть другой профиль"),
              button("plconfirm", "Выбрать для расчёта", true),
            ),
          "pldecision",
        ) +
        card(
          "Назначение маршрутов",
          p(
            "Профиль home или work. Правила задаются в порядке приоритета. Выходом служит имя туннеля, wan или deny. При падении туннеля разрешите прямой выход wan или выберите deny. Совпадающие начало и конец означают круглые сутки.",
          ) +
            area(
              "plrules",
              "Профиль · от CIDR · до CIDR · выход · при разрыве · начало · конец",
              "work;192.168.1.0/24;0.0.0.0/0;wg0;deny;09:00;18:00",
            ) +
            p(
              "Проверка назначений /32 в локальном списке. Удаление из плана не удаляет устройство из сети. Отсутствующий в снимке адрес мог просто отключиться.",
            ) +
            field(
              "plroster",
              "Адреса через пробел",
              clientOptions()
                .map((c) => c[0])
                .join(" "),
            ) +
            button("plremove", "Убрать источник из плана"),
          "plassigned",
          true,
        ),
    );
  }
  function tunnels() {
    return P.links(v("pltunnels"));
  }
  function routeRequest() {
    const links = tunnels(),
      now = new Date();
    const local = v("pldirect").split(/\s+/).filter(Boolean);
    local.forEach((s) => P.network(s));
    return {
      source: v("plsource"),
      target: v("pldest"),
      profile: v("plview"),
      minute: v("pltesttime")
        ? P.clock(v("pltesttime"))
        : now.getHours() * 60 + now.getMinutes(),
      policies: P.policies(v("plrules"), links),
      links,
      local,
    };
  }
  function paths() {
    panel("pllinks", () => {
      const list = tunnels();
      return list.length
        ? table(
            ["Туннель", "Состояние", "Приём", "Отдача"],
            list.map((peer) => [
              peer.name,
              peer.status === "down"
                ? "Интерфейс отключён"
                : peer.age == null
                  ? "Включён, нет данных об обмене"
                  : peer.age +
                    " с назад" +
                    (peer.age > 180 ? " · давно не было обмена" : " · включён"),
              fmt(peer.rx, 3) + " МиБ",
              fmt(peer.tx, 3) + " МиБ",
            ]),
          )
        : "Сведения о туннелях не введены";
    });
    panel("pldecision", () => {
      const req = routeRequest(),
        result = P.decide(req);
      const other = req.profile === "home" ? "work" : "home";
      const preview = P.decide({ ...req, profile: other });
      const label = (value) =>
        value === "deny"
          ? "Запрещено"
          : value === "lan"
            ? "Локально"
            : value === "wan"
              ? "Прямой WAN"
              : esc(value);
      return (
        "<strong>" +
        esc(req.source) +
        " → " +
        esc(req.target) +
        " → " +
        label(result.route) +
        "</strong>" +
        p(
          result.direct
            ? "Прямое исключение · " + esc(result.direct)
            : result.matches.length
              ? "Выбрано правило №" +
                result.matches[0].idx +
                (result.down ? " · туннель выключен" : "")
              : "Нет совпадений",
        ) +
        (result.matches.length > 1
          ? p(
              "Совпадают в порядке приоритета · " +
                result.matches.map((r) => "№" + r.idx).join(", "),
            )
          : "") +
        (model.preview
          ? p(
              "После перехода в профиль " +
                (other === "work" ? "Работа" : "Дом") +
                " · " +
                label(preview.route),
            )
          : "")
      );
    });
    panel("plassigned", () => {
      const req = routeRequest(),
        present = addresses("plroster").map(P.ip);
      const check = req.policies.filter(
        (r) => r.from.base === r.from.end && !present.includes(r.from.base),
      );
      const diff = [];
      P.check(present.length <= 500, "Укажите не более 500 адресов");
      for (const src of addresses("plroster")) {
        const home = P.decide({ ...req, source: src, profile: "home" }),
          work = P.decide({ ...req, source: src, profile: "work" });
        diff.push([src, home.route, work.route]);
      }
      return (
        p(
          "Напрямую по LAN · " + esc(req.local.join(" · ") || "нет исключений"),
        ) +
        (check.length
          ? '<strong class="flag">Проверьте правила ' +
            check.map((r) => "№" + r.idx).join(", ") +
            " · адреса отсутствуют в списке</strong>"
          : "") +
        p("Для " + esc(req.target) + " по введённым правилам") +
        table(["Адрес клиента", "Дом", "Работа"], diff)
      );
    });
  }

  function render() {
    for (const el of shell.querySelectorAll("[data-section]"))
      el.hidden = el.dataset.section !== tab;
    for (const b of shell.querySelectorAll("[data-planner]"))
      b.setAttribute("aria-pressed", String(tab === b.dataset.planner));
    ({ lan, access, radio, rooms: floor, mobile, qos: speed, paths, measure:()=>{} })[tab]();
  }
  async function loadImage() {
    const owner = model,
      file = q("plfloorfile").files[0];
    if (!file) return;
    const ticket = ++model.imageTicket;
    P.check(
      ["image/png", "image/jpeg"].includes(file.type) &&
        file.size <= 4 * 1024 * 1024,
      "Допустимы PNG и JPEG до 4 МиБ",
    );
    if (
      model.points.length &&
      !confirm("Смена плана очистит прежние отметки. Открыть новый план?")
    )
      return;
    const head = new Uint8Array(await file.slice(0, 8).arrayBuffer());
    const png = [137, 80, 78, 71, 13, 10, 26, 10].every(
      (x, i) => head[i] === x,
    );
    P.check(
      png || (head[0] === 255 && head[1] === 216),
      "Файл не является PNG или JPEG",
    );
    const image = await createImageBitmap(file);
    if (owner !== model || ticket !== model.imageTicket) {
      image.close();
      return;
    }
    if (
      image.width * image.height > 16e6 ||
      image.width / image.height > 5 ||
      image.height / image.width > 5
    ) {
      image.close();
      throw Error(
        "Слишком большой или вытянутый план. Допустимо 16 Мп и пропорции от 1:5 до 5:1",
      );
    }
    model.image?.close();
    model.image = image;
    model.points = [];
    const canvas = q("plfloor");
    const ratio = 800 / Math.max(image.width, image.height);
    canvas.width = Math.round(image.width * ratio);
    canvas.height = Math.round(image.height * ratio);
    floor();
  }
  function addPoint() {
    const id = v("plphone"),
      room = v("plroom");
    P.check(
      id && room && id.length <= 80 && room.length <= 80,
      "Нужны короткие имена телефона и комнаты",
    );
    P.check(model.points.length < 500, "Не более 500 точек");
    model.points.push({
      id,
      room,
      x: n("plx", 0, 100),
      y: n("ply", 0, 100),
      signal: n("plsignal", -140, -1),
      phase: +v("plphase"),
    });
  }
  const replace = (id, text) => {
    if (v(id) && !confirm("Заменить содержимое поля примером?")) return false;
    q(id).value = text;
    return true;
  };
  function command(e) {
    q("pnotice").textContent = "";
    const b = e.target.closest("button");
    if (b?.dataset.planner) {
      tab = b.dataset.planner;
      return render();
    }
    switch (b?.id || e.target.id) {
      case "pladd": {
        P.check(snapshot().allowed, "Укажите свободный адрес в подсети");
        const id = v("plid");
        P.check(
          id && id.length < 90 && !/[;\n]/.test(id),
          "Укажите MAC или короткую метку без разделителей",
        );
        q("plres").value = [v("plres"), v("plcand") + ";" + id]
          .filter(Boolean)
          .join("\n");
        q("plcand").value = "";
        break;
      }
      case "plextend":
        model.extensions.set(v("plcalendar"), Date.now() + 1200000);
        break;
      case "plstop":
        model.extensions.delete(v("plcalendar"));
        break;
      case "plsample":
        replace(
          "plbusy",
          "1;1000;525;200\n6;1000;240;80\n11;1000;470;50\n1;500;330;120",
        );
        break;
      case "plrfexample":
        replace(
          "plwire",
          "Телефон;240;15;144;122;125;3\nТВ;460;123;144;36;360;1\nЧасы;15;6;24;12;8;0.01",
        );
        break;
      case "plcac": {
        P.check(
          v("pldfs") === "listen",
          "Выберите прослушивание CAC по сведениям драйвера",
        );
        model.dfsUntil = Date.now() + n("plseconds", 1, 3600, true) * 1000;
        break;
      }
      case "plfloor": {
        const rect = q("plfloor").getBoundingClientRect();
        q("plx").value = (((e.clientX - rect.x) * 100) / rect.width).toFixed(1);
        q("ply").value = (((e.clientY - rect.y) * 100) / rect.height).toFixed(
          1,
        );
        addPoint();
        break;
      }
      case "plplace":
        addPoint();
        break;
      case "plundo":
        model.points.pop();
        break;
      case "plhistoryExample": {
        const today = P.date(v("pltoday"));
        const sample = Array.from(
          { length: 7 },
          (_, i) =>
            P.iso(today - i) +
            " 10:15;A;NAS;10;1\n" +
            P.iso(today - i) +
            " 02:30;B;NAS;1;0.5\n" +
            P.iso(today - i) +
            " 13:00;B;Телефон;3.0;0.4",
        ).join("\n");
        if (replace("plhistory", sample)) {
          model.lastSample = sample;
          model.offset = 0;
          q("plclosed").checked = true;
        }
        break;
      }
      case "plhistoryReset":
        P.check(
          v("plhistory") === model.lastSample,
          "Очистка доступна только для неизменённого примера",
        );
        q("plhistory").value = "";
        q("plclosed").checked = false;
        model.lastSample = null;
        break;
      case "plprev":
        model.offset = Math.min(480, model.offset + 1);
        break;
      case "plnext":
        model.offset = Math.max(0, model.offset - 1);
        break;
      case "plnow":
        model.offset = 0;
        break;
      case "plalert": {
        const before = model.events.size,
          plans = ["A", "B"].map((id) => [id, tariffStats(id)]);
        for (const [id, t] of plans)
          for (const threshold of t.thresholds)
            model.events.add(
              id + " · " + P.iso(t.from) + " · " + threshold + "%",
            );
        q("pnotice").textContent =
          "Новых событий · " + (model.events.size - before);
        break;
      }
      case "plqexample":
        replace(
          "pldemand",
          "Ноутбук;Дом;10;90;1\nТелефон;Дом;10;90;10\nNAS;Копии;4;80;2",
        );
        break;
      case "plstartmeeting":
        P.check(
          v("plmeeting") &&
            v("pldemand")
              .split("\n")
              .some((s) => s.split(";")[0].trim() === v("plmeeting")),
          "Выберите устройство из расчёта полосы",
        );
        model.meetingUntil = Date.now() + 60000 * n("plminutes", 1, 1440, true);
        model.meeting = v("plmeeting");
        break;
      case "plfinishmeeting":
        model.meetingUntil = 0;
        break;
      case "pltunnelExample": {
        const source = v("plsource");
        P.ip(source);
        if (
          (v("pltunnels") || v("plrules")) &&
          !confirm("Заменить туннели и правила примером?")
        )
          return;
        q("pltunnels").value = "wg0;up;160;73;8\nwg1;down;-;14;3";
        q("plrules").value =
          "work;" +
          source +
          "/32;0.0.0.0/0;wg0;deny;09:00;18:00\nwork;" +
          source +
          "/32;203.0.113.0/24;wg1;wan;09:00;18:00";
        q("pltesttime").value = "10:00";
        q("plview").value = "work";
        break;
      }
      case "plswap":
        model.preview = true;
        break;
      case "plconfirm":
        P.check(model.preview, "Сначала просмотрите разницу");
        routeRequest();
        q("plview").value = v("plview") === "work" ? "home" : "work";
        model.preview = false;
        break;
      case "plremove":
        q("plroster").value = addresses("plroster")
          .filter((id) => id !== v("plsource"))
          .join(" ");
        break;
      default:
        return;
    }
    render();
  }
  function open(state, be, demo) {
    stock = be;
    example = demo;
    reservations = state.reservations||[];
    devices = (state.devices || []).filter((d) => {
      try {
        P.ip(d.ip);
        return true;
      } catch {
        return false;
      }
    });
    if (!shell) {
      model = {
        points: [],
        imageTicket: 0,
        extensions: new Map(),
        events: new Set(),
        offset: 0,
      };
      shell = document.createElement("div");
      shell.className = "plan";
      shell.innerHTML = layout();
      Measurements.mount(shell);
      shell.addEventListener("click", (e) => {
        try {
          command(e);
        } catch (err) {
          q("pnotice").textContent = err.message;
        }
      });
      shell.addEventListener("input", (e) => {
        if (e.target.id === "plfloorfile") return;
        if (e.target.id === "plcalendar") loadWeek();
        if (
          e.target.id === "plbegin" ||
          e.target.id === "plend" ||
          /^plday[0-6]$/.test(e.target.id)
        )
          saveWeek();
        if (e.target.id === "pldfs") model.dfsUntil = 0;
        if (e.target.id === "plspan") model.offset = 0;
        if (tab === "paths") model.preview = false;
        q("pnotice").textContent = "";
        render();
      });
      q("plfloorfile").onchange = () =>
        loadImage().catch((e) => {
          if (shell) q("pnotice").textContent = e.message;
        });
      model.weeks = new Map();
      if(!demo&&state.profileNet?.lan){
        q("pllan").value=state.profileNet.lan;
        q("plgw").value=state.profileNet.router;
      }
    }
    show("Планировщик сети", "");
    modal.append(shell);
    modal.scrollTop = 0;
    const earlier = v("plcalendar");
    {
      const list = clientOptions();
      if (!list.length) list.push(["192.168.1.21", "Пример · 192.168.1.21"]);
      q("plcalendar").replaceChildren(
        ...list.map(([ip, title]) => new Option(title, ip)),
      );
      if (clientOptions().some(([ip]) => ip === earlier))
        q("plcalendar").value = earlier;
      loadWeek();
    }
    render();
    clearInterval(ticker);
    ticker = setInterval(() => {
      if (!shell?.isConnected || !modal.open) {
        clearInterval(ticker);
        return;
      }
      if (tab === "access") access();
      if (tab === "lan") lan();
      if (tab === "radio" && model.dfsUntil > 0) radio();
      if (tab === "qos" && (model.meetingUntil > 0 || !v("plsimulate")))
        speed();
      if (
        tab === "paths" &&
        !v("pltesttime") &&
        model.currentMinute !== new Date().getMinutes()
      ) {
        model.currentMinute = new Date().getMinutes();
        paths();
      }
    }, 1000);
    modal.addEventListener("close", () => clearInterval(ticker), {
      once: true,
    });
  }
  function saveWeek() {
    model.weeks.set(v("plcalendar"), {
      from: v("plbegin"),
      end: v("plend"),
      days: P.weekdays.map((_, i) => yes("plday" + i)),
    });
  }
  function loadWeek() {
    const week = model.weeks.get(v("plcalendar"));
    q("plbegin").value = week?.from || "08:00";
    q("plend").value = week?.end || "20:00";
    P.weekdays.forEach(
      (_, i) => (q("plday" + i).checked = week ? week.days[i] : i < 5),
    );
  }
  function reset() {
    clearInterval(ticker);
    model?.image?.close();
    reservations=[];
    model = null;
    shell = null;
    devices = [];
    tab = "lan";
  }
  return { open, reset };
})();
