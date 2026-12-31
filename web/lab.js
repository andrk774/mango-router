"use strict";
const Lab = (() => {
  let records = [];
  const B = (id, label) =>
    '<button type="button" class="guideBtn" id="' +
    id +
    '">' +
    label +
    "</button>";
  const showForm = (title, body) =>
    show(
      title,
      '<div class="miniGuide">' +
        body +
        '<p id="labError" role=alert></p></div>',
    );
  function check(ok, s) {
    if (!ok) throw Error(s);
  }
  const field = (id, title, value = "", type = "text") =>
    "<label>" +
    title +
    '<input type="' +
    type +
    '" id="' +
    id +
    '" value="' +
    esc(value) +
    '"></label>';
  const pick = (id, title, choices) =>
    "<label>" +
    title +
    '<select id="' +
    id +
    '">' +
    choices
      .map(([k, v]) => '<option value="' + k + '">' + esc(v) + "</option>")
      .join("") +
    "</select></label>";
  const checkBox = (id, title) =>
    '<label class="inline"><input type="checkbox" id="' +
    id +
    '">' +
    title +
    "</label>";
  const selectDate = () => new Date().toLocaleString("ru");
  const select = (id) => $("#" + id).value.trim();
  const number = (id, hi = 1e10) => NetworkPlan.number(select(id), 0, hi);
  const issue = (e) => {
    if ($("#labError")) $("#labError").textContent = e.message;
  };
  const read = (id) => $("#" + id).checked;
  function bind(key, fn) {
    const button = $("#" + key);
    button.onclick = async () => {
      try {
        $("#labError").textContent = "";
        await fn();
      } catch (e) {
        if (button.isConnected) issue(e);
      }
    };
  }
  function section(title, fields, id) {
    return (
      "<details><summary>" +
      title +
      "</summary>" +
      fields +
      '<output id="' +
      id +
      '"></output></details>'
    );
  }
  const input = (key, label) =>
    "<label>" +
    label +
    '<textarea spellcheck=false id="' +
    key +
    '" maxlength=180000 rows=5></textarea></label>';
  const answer = (key, fn) => {
    const target = $("#" + key);
    try {
      target.textContent = fn();
    } catch (e) {
      target.textContent = e.message;
    }
  };
  function save(name, report, type = "application/json") {
    const a = document.createElement("a");
    a.download = name;
    a.href = URL.createObjectURL(
      new Blob(
        [
          type === "application/json"
            ? JSON.stringify(report, null, 2)
            : report,
        ],
        { type },
      ),
    );
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  // Read selected sections from an OpenWrt config archive in memory. Never
  // extract paths, follow links or return the original lines to the caller.
  function tar(data) {
    const decoder = new TextDecoder();
    const name = (i, n) =>
      decoder.decode(data.subarray(i, i + n)).split("\0")[0];
    const files = new Map();
    check(data.length % 512 === 0, "Блок архива обрезан");
    let at = 0,
      ended = false;
    while (at + 512 <= data.length) {
      const header = data.subarray(at, at + 512);
      if (!header.some(Boolean)) {
        check(
          at + 1024 <= data.length && !data.subarray(at).some(Boolean),
          "Нет завершающих блоков TAR",
        );
        ended = true;
        break;
      }
      const size = name(at + 124, 12).trim(),
        checkSum = name(at + 148, 8).trim();
      check(
        /^[0-7]+$/.test(size) && /^[0-7]+$/.test(checkSum),
        "Неверный заголовок TAR",
      );
      const sum = header.reduce(
        (v, b, i) => v + (i >= 148 && i < 156 ? 32 : b),
        0,
      );
      check(parseInt(checkSum, 8) === sum, "Контрольная сумма TAR не совпала");
      const length = parseInt(size, 8),
        path = name(at, 100).replace(/^\.\//, "");
      check(at + 512 + length <= data.length, "Файл в архиве обрезан");
      if (
        (!header[156] || header[156] === 48) &&
        /^etc\/config\/(wireless|network|dhcp|firewall)$/.test(path) &&
        !name(at + 345, 155)
      ) {
        check(
          !files.has(path) && length < 512 * 1024,
          "Повтор или слишком большой раздел",
        );
        files.set(path, uci(data.subarray(at + 512, at + 512 + length)));
      }
      at += 512 + 512 * Math.ceil(length / 512);
    }
    check(ended && files.size, "Не найдены обычные разделы OpenWrt");
    return files;
  }
  function uci(bytes) {
    const sections = [],
      names = new Set();
    let active;
    let current = new Set();
    const body = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    check(!body.includes("\0"), "Раздел UCI содержит бинарные данные");
    const supported = new Set([
      "ssid",
      "encryption",
      "disabled",
      "device",
      "network",
      "interface",
      "ip",
      "start",
      "limit",
      "ipaddr",
      "src",
      "dest",
      "name",
      "in",
      "out",
      "target",
      "netmask",
    ]);
    let number = 0;
    for (const raw of body.split("\n")) {
      number++;
      const line = raw.trim();
      if (!line || line.startsWith("#")) continue;
      const bad = "Некорректная или неподдерживаемая строка UCI № " + number;
      check(line.length <= 8192, bad);
      const cfg =
        /^config\s+([a-zA-Z0-9_-]+)(?:\s+(?:'([a-zA-Z0-9_-]+)'|"([a-zA-Z0-9_-]+)"|([a-zA-Z0-9_-]+)))?\s*(?:#.*)?$/.exec(
          line,
        );
      if (cfg) {
        const id = cfg[2] || cfg[3] || cfg[4];
        check(!id || !names.has(id), "Повторное имя секции UCI № " + number);
        if (id) names.add(id);
        active = { type: cfg[1], name: id || String(sections.length + 1) };
        current = new Set();
        sections.push(active);
        continue;
      }
      const row =
        /^(option|list)\s+([a-zA-Z0-9_-]+)\s+(?:'([^']*)'|"([^"]*)"|([^'"\s]+))\s*(?:#.*)?$/.exec(
          line,
        );
      check(row && active, bad);
      const key = row[2];
      check(
        row[1] === "list" || !current.has(key),
        "Повторный параметр UCI № " + number,
      );
      current.add(key);
      if (!supported.has(key)) continue;
      const value = row[3] ?? row[4] ?? row[5];
      check(value.length <= 500, bad);
      if (key === "name") {
        if (active.type === "zone") active.zone = value;
      } else if (row[1] === "list") {
        const prev = active[key] || "";
        check(prev.length + value.length < 16000, bad);
        active[key] = (prev + " " + value).trim();
      } else active[key] = value;
    }
    check(sections.length, "Пустой или нечитаемый раздел UCI");
    return sections;
  }
  async function archive(file) {
    check(
      file && file.size > 0 && file.size <= 4 * 1024 * 1024,
      "Выберите резервную копию tar.gz до 4 МиБ",
    );
    const reader = file
      .stream()
      .pipeThrough(new DecompressionStream("gzip"))
      .getReader();
    const chunks = [];
    let count = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        count += value.length;
        if (count > 8 * 1024 * 1024) {
          await reader.cancel();
          throw Error();
        }
        chunks.push(value);
      }
    } catch {
      throw Error("Архив повреждён, не gzip или больше 8 МиБ после распаковки");
    }
    return tar(new Uint8Array(await new Blob(chunks).arrayBuffer()));
  }
  function report(files, cidr, first, last) {
    const net = NetworkPlan.network(cidr, 30);
    const a = NetworkPlan.ip(first),
      b = NetworkPlan.ip(last);
    check(a <= b && a > net.base && b < net.end, "Исправьте границы DHCP");
    const lines = [
      "Проверена структура архива. Настройки сохранены только в файле.",
    ];
    for (const path of ["network", "wireless", "dhcp", "firewall"])
      lines.push(
        path +
          " · " +
          (files.get("etc/config/" + path)?.length || "нет данных"),
      );
    const zones = files.get("etc/config/network") || [];
    const names = new Set(
      zones.filter((s) => s.type === "interface").map((s) => s.name),
    );
    for (const s of zones.filter(
      (v) => v.type === "rule" || v.type === "route",
    )) {
      if (s.interface && !names.has(s.interface))
        lines.push(
          "Сначала восстановите интерфейс " +
            s.interface +
            " · " +
            s.type +
            " " +
            s.name,
        );
    }
    const fw = files.get("etc/config/firewall") || [];
    const refs = (s) => (s || "").split(/\s+/).filter(Boolean);
    const networks = new Map(
      fw
        .filter((x) => x.type === "zone" && x.zone)
        .map((x) => [x.zone, refs(x.network)]),
    );
    const requireNet = (label, ref) => {
      for (const n of refs(ref))
        if (n !== "*" && !names.has(n))
          lines.push(label + " · сначала восстановите интерфейс " + n);
    };
    for (const item of fw) {
      if (item.type === "zone")
        requireNet("Зона " + (item.zone || item.name), item.network);
      if (!["rule", "redirect", "forwarding"].includes(item.type)) continue;
      for (const zone of [item.src, item.dest].filter(Boolean)) {
        if (zone === "*") continue;
        const label = item.type + " " + item.name;
        if (!networks.has(zone))
          lines.push(label + " · сначала восстановите зону " + zone);
        else
          for (const n of networks.get(zone))
            requireNet(label + " → " + zone, n);
      }
    }
    for (const item of zones) {
      if (item.type === "rule") {
        requireNet(item.name, item.in);
        requireNet(item.name, item.out);
      }
    }
    for (const item of files.get("etc/config/wireless") || []) {
      if (item.type === "wifi-iface")
        requireNet("Радиосеть " + item.name, item.network);
    }
    const seen = new Map();
    const record = (addr, key) => {
      if (seen.has(addr))
        lines.push("Конфликт " + addr + " · " + key + " и " + seen.get(addr));
      seen.set(addr, key);
    };
    for (const s of zones.filter((x) => x.type === "interface" && x.ipaddr)) {
      for (const item of refs(s.ipaddr)) {
        const addr = item.split("/")[0];
        if (addr.includes(":")) continue;
        try {
          const n = NetworkPlan.ip(addr);
          record(addr, "интерфейс " + s.name);
          lines.push(
            addr +
              " · интерфейс " +
              s.name +
              " · " +
              (n === net.base || n === net.end
                ? "служебный адрес"
                : n >= a && n <= b
                  ? "пересечение DHCP"
                  : net.contains(n)
                    ? "в новой сети"
                    : "вне новой сети"),
          );
        } catch {
          lines.push("Проверьте интерфейс " + s.name);
        }
      }
    }
    const hosts = files.get("etc/config/dhcp") || [];
    for (const h of hosts.filter((s) => s.type === "host" && s.ip)) {
      try {
        const n = NetworkPlan.ip(h.ip);
        record(h.ip, "резерв " + h.name);
        lines.push(
          h.ip +
            " · " +
            (!net.contains(n)
              ? "вне новой сети"
              : n === net.base || n === net.end
                ? "служебный адрес"
                : n >= a && n <= b
                  ? "пересечение DHCP"
                  : "в новой сети"),
        );
      } catch {
        lines.push("Проверьте адрес записи " + h.name);
      }
    }
    lines.push(
      "Радиодрайвер, привязки портов и загрузку устройства нужно проверить отдельно.",
    );
    return lines.join("\n");
  }
  function compare(a, b) {
    const group = (m) =>
      new Map(
        (m.get("etc/config/wireless") || [])
          .filter((x) => x.type === "wifi-iface")
          .map((x) => [
            x.name,
            JSON.stringify([
              x.ssid,
              x.encryption,
              x.device,
              x.network,
              x.disabled || "0",
            ]),
          ]),
      );
    const x = group(a),
      y = group(b);
    const keys = [...new Set([...x.keys(), ...y.keys()])];
    check(keys.length, "Нет сопоставимых сетей Wi-Fi");
    return keys
      .map(
        (k) =>
          k +
          " · " +
          (x.get(k) === y.get(k)
            ? "без изменений"
            : (x.get(k) || "—") + " → " + (y.get(k) || "—")),
      )
      .join("\n");
  }
  function restore() {
    showForm(
      "Проверка переноса",
      "<p>Проверки выполняются локально. Файлы в роутер не записываются. Учитываются обычные секции UCI из архива OpenWrt. Нестандартные директивы требуют ручной проверки, символьные ссылки игнорируются.</p>" +
        B("printRoute", "Памятка входа по LAN") +
        section(
          "Пробное чтение резервной копии",
          field("archiveA", "OpenWrt tar.gz", "", "file") +
            field("labNet", "Новая сеть", "192.168.1.0/24") +
            field("labStart", "Начало DHCP", "192.168.1.20") +
            field("labEnd", "Конец DHCP", "192.168.1.220") +
            B("readArchive", "Проверить структуру и адреса") +
            field("archiveB", "Вторая копия для сравнения", "", "file") +
            B("diffArchive", "Сравнить Wi-Fi без паролей"),
          "archiveReport",
        ) +
        section(
          "Пробное восстановление на отдельном стенде",
          "<p>Отметьте только проведённую проверку. Предварительное чтение архива не заменяет пробную загрузку.</p>" +
            checkBox(
              "testedRestore",
              "Копия восстановлена на отдельном устройстве",
            ) +
            B("markRestore", "Отметить проверку на стенде") +
            B("saveProof", "Сохранить дату и отпечаток без содержимого") +
            field(
              "restoreProof",
              "Сверить запись прошлой проверки",
              "",
              "file",
            ) +
            B("readProof", "Сопоставить с открытой копией"),
          "restoreStatus",
        ) +
        section(
          "Подготовка обновления",
          field("spaceFree", "Свободно, МиБ", "", "number") +
            field("spaceImage", "Распакованный образ, МиБ", "", "number") +
            field("spaceWork", "Временные файлы, МиБ", "", "number") +
            input(
              "upgradeText",
              "Сохранённый вывод sysupgrade -T без секретов",
            ) +
            B("upgradePlan", "Оценить место и причины отказа"),
          "upgradeReport",
        ) +
        section(
          "Сравнение после переноса",
          "<p>Проверьте панель, DNS и шлюз в той же сети до и после переноса. Введите измеренные задержки в мс или знак «-» при отсутствии ответа.</p>" +
            input(
              "transferResults",
              "По строке до и после. Панель, DNS, шлюз через точку с запятой",
            ) +
            B("compareTransfer", "Сопоставить результаты"),
          "transferResult",
        ),
    );
    let loaded = null,
      verified = "";
    bind("printRoute", () => {
      check(!demo, "В демоверсии нет действующего адреса панели");
      const url = new URL(location.href);
      const host = esc(url.origin + url.pathname),
        port = esc(url.port || (url.protocol === "https:" ? "443" : "80"));
      save(
        "lan-access.html",
        '<!DOCTYPE html><html lang="ru"><meta charset="utf-8"><title>Локальный вход</title><h1>Вход по кабелю</h1><p>Адрес ' +
          host +
          "</p><p>Порт " +
          port +
          "</p><p>Подключите компьютер кабелем к LAN, отключите Wi-Fi и получите адрес по DHCP. " +
          (stock
            ? "Сначала запустите проверенную надстройку BE7000 и локальный туннель."
            : "Если LAN изменился, проверьте новый адрес шлюза.") +
          "</p></html>",
        "text/html",
      );
    });
    const current = $("#archiveA");
    function stateOfFile() {
      const file = current.files[0];
      loaded = null;
      verified = "";
      $("#testedRestore").checked = false;
      $("#archiveReport").textContent = "";
      $("#restoreStatus").textContent = file
        ? "Дата файла · " +
          new Date(file.lastModified).toLocaleString("ru") +
          " · не проверена на стенде"
        : "";
    }
    current.onchange = stateOfFile;
    bind("readArchive", async () => {
      stateOfFile();
      const file = current.files[0];
      const files = await archive(file);
      if (!current.isConnected || current.files[0] !== file) return;
      $("#archiveReport").textContent = report(
        files,
        select("labNet"),
        select("labStart"),
        select("labEnd"),
      );
      loaded = files;
    });
    bind("diffArchive", async () => {
      check(loaded, "Сначала прочитайте первую копию");
      const other = $("#archiveB").files[0],
        first = loaded;
      const result = compare(first, await archive(other));
      if (
        current.isConnected &&
        first === loaded &&
        other === $("#archiveB").files[0]
      )
        $("#archiveReport").textContent = result;
    });
    bind("markRestore", () => {
      check(
        loaded && read("testedRestore"),
        "Нужны прочитанный архив и подтверждение проверки",
      );
      verified = new Date().toISOString();
      $("#restoreStatus").textContent =
        "Дата файла · " +
        new Date(current.files[0].lastModified).toLocaleString("ru") +
        " · восстановление подтверждено оператором " +
        verified;
    });
    const digest = async (file) => {
      check(file && loaded, "Сначала прочтите резервную копию");
      check(crypto.subtle, "Для сверки нужен защищённый контекст браузера");
      const bytes = new Uint8Array(
        await crypto.subtle.digest("SHA-256", await file.arrayBuffer()),
      );
      return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    };
    bind("saveProof", async () => {
      const file = current.files[0],
        stamp = verified;
      check(stamp, "Сначала подтвердите восстановление");
      const hash = await digest(file);
      if (
        current.isConnected &&
        file === current.files[0] &&
        stamp === verified
      )
        save("Mango-restore.json", {
          hash,
          stamp,
          demo,
          profile: stock ? "BE7000" : "AX3600",
        });
    });
    bind("readProof", async () => {
      const file = current.files[0],
        proof = $("#restoreProof").files[0];
      check(proof && proof.size < 1024, "Выберите запись проверки JSON");
      const row = JSON.parse(await proof.text());
      const hash = await digest(file);
      check(
        row &&
          row.hash === hash &&
          row.profile === (stock ? "BE7000" : "AX3600") &&
          row.demo === demo &&
          Number.isFinite(Date.parse(row.stamp)) &&
          new Date(row.stamp).toISOString() === row.stamp &&
          Date.parse(row.stamp) <= Date.now(),
        "Другая копия, модель, режим или неверная дата",
      );
      if (
        !current.isConnected ||
        proof !== $("#restoreProof").files[0] ||
        file !== current.files[0]
      )
        return;
      $("#restoreStatus").textContent =
        "Копия совпадает · проверка по записи оператора " +
        row.stamp +
        " · достоверность записи не проверялась";
    });
    bind("upgradePlan", () => {
      const diff =
        number("spaceFree") - number("spaceImage") - number("spaceWork");
      const log = select("upgradeText");
      const hints = [
        [
          /not supported|unsupported|board mismatch/i,
          "Модель или формат образа не поддерживается",
        ],
        [/checksum|hash mismatch/i, "Не совпала контрольная сумма"],
        [/signature|public key/i, "Не подтверждена подпись"],
        [/too large|no space/i, "Недостаточно места"],
        [
          /invalid image|image check failed|magic/i,
          "Формат образа не прошёл проверку",
        ],
      ];
      const found = hints
        .filter(([re]) => re.test(log))
        .map(([, hint]) => hint);
      $("#upgradeReport").textContent =
        (diff < 0 ? "Не хватает " : "Запас ") +
        fmt(Math.abs(diff), 2) +
        " МиБ по указанным величинам. Разделы не проверены.\n" +
        (found.join("\n") ||
          "Причину по этому выводу определить не удалось. Это не разрешение на установку.");
    });
    bind("compareTransfer", () => {
      const rows = NetworkPlan.rows(select("transferResults"), 3, (cells) =>
        cells.map((v) => (v === "-" ? null : NetworkPlan.number(v, 0, 60000))),
      );
      check(rows.length === 2, "Нужны две строки");
      $("#transferResult").textContent = ["Панель", "DNS", "Шлюз"]
        .map((label, i) => {
          const a = rows[0][i],
            b = rows[1][i];
          return (
            label +
            " · " +
            (a == null ? "нет ответа" : a + " мс") +
            " → " +
            (b == null ? "нет ответа" : b + " мс")
          );
        })
        .join("\n");
    });
  }

  function fieldTests(history) {
    showForm(
      "Журнал стенда",
      "<p>Используйте фактические измерения. Журнал не запускает тесты на живом оборудовании. Сведения действуют до выхода из панели.</p>" +
        section(
          "Статус загрузки",
          pick("method", "Метод", [
            ["demo", "Модель"],
            ["vm", "QEMU"],
            ["real", "Физическая плата"],
          ]) +
            checkBox("started", "Запуск наблюдался") +
            B("checkBoot", "Отметить"),
          "bootResult",
        ) +
        section(
          "Матрица телефонов",
          pick("osName", "Система", [
            ["Android", "Android"],
            ["iOS", "iOS"],
          ]) +
            field("osVersion", "Версия") +
            checkBox("entered", "Вход проверен") +
            checkBox("switched", "Смена сети проверена") +
            checkBox("returned", "Повторный вход проверен") +
            B("savePhone", "Добавить версию"),
          "phones",
        ) +
        section(
          "Десять переходов на резерв",
          input(
            "cases",
            "Секунды восстановления или минус при неудаче, одна попытка в строке",
          ) + B("scoreFailover", "Сводка"),
          "scored",
        ) +
        section(
          "Ускорение потока",
          field("trafficA", "Один файл без ускорения, байт", "", "number") +
            field("trafficB", "Тот же файл с ускорением, байт", "", "number") +
            B("deltaCount", "Сравнить счётчики"),
          "deltaResult",
        ) +
        section(
          "Нагрев и вентиляция",
          input(
            "heat",
            "Время ЧЧ:ММ, температура помещения в °C, нагрузка в %, вентиляция через точку с запятой",
          ) + B("heatRecord", "Показать режимы"),
          "heatResult",
        ) +
        section(
          "Минимум памяти за сутки",
          input(
            "resources",
            "Час 0–23, свободно МиБ при одной и пяти вкладках через точку с запятой",
          ) + B("resourceRecord", "Сверить 24 часа"),
          "resourceResult",
        ) +
        section(
          "Доступность за неделю",
          input(
            "watch",
            "Дата, минуты наблюдения, подтверждённые перезагрузки через точку с запятой",
          ) + B("watchWeek", "Проверить журнал"),
          "watchResult",
        ),
    );
    bind(
      "checkBoot",
      () =>
        ($("#bootResult").textContent =
          select("method") === "real" && read("started")
            ? "Загрузка платы подтверждена оператором"
            : "Физическая загрузка не проверена" +
              (read("started") ? " · запуск симуляции отмечен" : "")),
    );
    const list = () =>
      ($("#phones").textContent = records
        .map((r) =>
          [
            r.os,
            r.version,
            ...r.checks.map(
              (v, i) => ["Вход", "Сеть", "Возврат"][i] + (v ? " ✓" : " —"),
            ),
          ].join(" · "),
        )
        .join("\n"));
    list();
    bind("savePhone", () => {
      const version = select("osVersion");
      check(/^[0-9.]{1,15}$/.test(version), "Укажите номер версии");
      records.push({
        os: select("osName"),
        version,
        checks: ["entered", "switched", "returned"].map(read),
      });
      list();
    });
    bind("scoreFailover", () => {
      const rows = NetworkPlan.rows(select("cases"), 1, ([s]) =>
        s === "-" ? null : NetworkPlan.number(s),
      );
      check(rows.length === 10, "Нужны десять попыток");
      const ok = rows.filter((v) => v !== null);
      $("#scored").textContent =
        ok.length +
        " / 10 возвратов · худшее время " +
        (ok.length ? Math.max(...ok) + " с" : "не измерено");
    });
    bind("deltaCount", () => {
      const a = number("trafficA", 1e15),
        b = number("trafficB", 1e15);
      check(a > 0, "Нужен ненулевой объём");
      $("#deltaResult").textContent =
        b - a + " байт · " + fmt(((b - a) * 100) / a, 3) + "%";
    });
    bind(
      "heatRecord",
      () =>
        ($("#heatResult").textContent = NetworkPlan.rows(
          select("heat"),
          4,
          ([t, v, load, air]) => {
            NetworkPlan.clock(t);
            return (
              t +
              " · " +
              NetworkPlan.number(v, -60, 80) +
              " °C · " +
              NetworkPlan.number(load, 0, 100) +
              "% · " +
              air
            );
          },
        ).join("\n")),
    );
    bind("resourceRecord", () => {
      const rows = NetworkPlan.rows(select("resources"), 3, ([h, a, b]) => [
        NetworkPlan.number(h, 0, 23, true),
        NetworkPlan.number(a),
        NetworkPlan.number(b),
      ]);
      check(
        rows.length === 24 && new Set(rows.map((r) => r[0])).size === 24,
        "Нужен замер для каждого из 24 часов",
      );
      $("#resourceResult").textContent =
        "Минимум 1 / 5 вкладок · " +
        [1, 2].map((i) => Math.min(...rows.map((r) => r[i]))).join(" / ") +
        " МиБ";
    });
    bind("watchWeek", () => {
      const rows = NetworkPlan.rows(select("watch"), 3, ([d, a, b]) => [
        NetworkPlan.date(d),
        NetworkPlan.number(a, 0, 1440, true),
        NetworkPlan.number(b, 0, 1000, true),
      ]);
      check(
        rows.length === 7 && rows.every(([n], i) => n === rows[0][0] + i),
        "Нужны семь последовательных дат",
      );
      $("#watchResult").textContent =
        "Вне наблюдения " +
        rows.reduce((sum, r) => sum + 1440 - r[1], 0) +
        " мин · подтверждено перезагрузок " +
        rows.reduce((sum, r) => sum + r[2], 0);
    });
  }
  let roms = [];
  function status(history) {
    const w = state.wan;
    const current = state.os || "—";
    const memory = state.agentPeak
      ? "Пик процесса " + fmt(state.agentPeak / 1048576, 2) + " МиБ · "
      : "Пик процесса недоступен · ";
    showForm(
      "Проверка наблюдения",
      "<p>" +
        esc(memory) +
        "Память устройства свободно " +
        fmt((state.ramTotal - state.ramUsed) / 1048576, 1) +
        " МиБ</p>" +
        "<p>" +
        ["rx", "tx"]
          .map(
            (key) =>
              key +
              " · " +
              (w[key] == null
                ? "нет показаний, сверка остановлена"
                : "доступен"),
          )
          .join(" · ") +
        "</p>" +
        field("labelModel", "Маркировка на корпусе") +
        field("versionBoard", "Ревизия") +
        pick("kindROM", "Основание", [
          ["virtual", "Виртуальная проверка"],
          ["real", "Реальное устройство"],
        ]) +
        B("saveROM", "Занести в протокол") +
        '<pre id="roms"></pre>' +
        B("saveLog", "Выгрузить таблицу ROM") +
        field("readLog", "Таблица из предыдущего сеанса JSON", "", "file") +
        B("loadLog", "Заменить таблицу из файла") +
        section(
          "Счётчики штатной панели",
          input(
            "xiaomi",
            "Две строки. Приём и отдача в байтах за одинаковый интервал у Xiaomi и Mango через точку с запятой",
          ) + B("compareCounters", "Разница"),
          "romDelta",
        ) +
        section(
          "Контроль изменений",
          field("prior", "Ревизия настроек до запуска") +
            field("later", "Ревизия после выхода") +
            B("compareVersions", "Сравнить"),
          "versionResult",
        ) +
        section(
          "Завершение сеанса",
          checkBox("agentStopped", "Остановка процесса проверена в терминале") +
            checkBox("tabClosed", "Остальные вкладки и туннель закрыты") +
            B("checkEnd", "Осталось"),
          "finishList",
        ),
    );
    function draw() {
      $("#roms").textContent = roms
        .map(
          (r) =>
            r +
            (r.includes(" · " + current + " · ")
              ? ""
              : " · перепроверить после смены версии"),
        )
        .join("\n");
    }
    draw();
    bind("saveLog", () => {
      check(roms.length, "Нет протоколов");
      save("Mango-ROM.json", {
        demo,
        model: stock ? "BE7000" : "AX3600",
        roms,
      });
    });
    bind("loadLog", async () => {
      const el = $("#readLog"),
        file = el.files[0];
      check(file && file.size <= 250000, "Выберите таблицу до 250 кБ");
      const saved = JSON.parse(await file.text());
      if (!el.isConnected || file !== el.files[0]) return;
      check(
        saved?.model === (stock ? "BE7000" : "AX3600") &&
          saved.demo === demo &&
          Array.isArray(saved.roms) &&
          saved.roms.length <= 200 &&
          saved.roms.every(
            (v) =>
              typeof v === "string" &&
              v.length < 1000 &&
              !/[\x00-\x1f]/.test(v),
          ),
        "Проверьте таблицу, модель и режим",
      );
      roms = saved.roms;
      draw();
    });
    bind("saveROM", () => {
      const label = select("labelModel"),
        rev = select("versionBoard"),
        expected = stock ? "BE7000" : "AX3600";
      check(
        label &&
          rev &&
          [label, rev].every((v) => v.length <= 70 && !v.includes("·")),
        "Укажите маркировку и ревизию",
      );
      check(roms.length < 200, "В таблице уже 200 записей");
      check(
        !demo || select("kindROM") !== "real",
        "В демонстрации недоступно подтверждение физического испытания",
      );
      roms.push(
        [
          selectDate(),
          current,
          label,
          state.model,
          rev,
          label.toUpperCase().includes(expected)
            ? "совпадает"
            : "сверить модель",
          select("kindROM") === "real"
            ? "на устройстве"
            : "без физической проверки",
        ].join(" · "),
      );
      draw();
    });
    bind("compareCounters", () => {
      const rows = NetworkPlan.rows(select("xiaomi"), 2, (cols) =>
        cols.map((n) => NetworkPlan.number(n, 0, 1e15)),
      );
      check(rows.length === 2, "Нужны две строки");
      $("#romDelta").textContent =
        "Mango минус Xiaomi · ↓ " +
        (rows[1][0] - rows[0][0]) +
        " · ↑ " +
        (rows[1][1] - rows[0][1]) +
        " байт";
    });
    bind("compareVersions", () => {
      check(select("prior") && select("later"), "Нужны обе ревизии");
      $("#versionResult").textContent =
        select("prior") === select("later")
          ? "Введённые ревизии совпадают"
          : "Ревизия изменилась, проверьте конфигурацию";
    });
    bind(
      "checkEnd",
      () =>
        ($("#finishList").textContent =
          (read("agentStopped") ? "" : "Проверьте остановку процесса. ") +
          (read("tabClosed") ? "" : "Закройте прочие вкладки и туннель. ") +
          "Затем закройте эту страницу."),
    );
  }
  return {
    field: fieldTests,
    status,
    restore,
    tar,
    report,
    compare,
    reset() {
      records = [];
      roms = [];
    },
  };
})();
if (typeof module !== "undefined") module.exports = Lab;
