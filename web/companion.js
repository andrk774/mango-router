"use strict";
// Single-tab exchange. Imported notices are annotations, not evidence of an outage.
const Companion = (() => {
  let incident = null,
    plan = null,
    sheet = "";
  const validTime = (t) => Number.isSafeInteger(t) && t > 0 && t < 4102444800;
  function read(input) {
    if (typeof input !== "string" || input.length > 512)
      throw Error("Слишком длинная запись");
    let value;
    try {
      value = JSON.parse(input);
    } catch {
      throw Error("Вставьте JSON целиком, без подписи");
    }
    if (value && typeof value === "object") {
      const keys = Object.keys(value).sort().join(" ");
      if (
        keys === "end start type" &&
        value.type === "mango-outage-v1" &&
        validTime(value.start) &&
        (value.end === null ||
          (validTime(value.end) && value.end > value.start))
      )
        return value;
      if (
        keys === "down type up" &&
        value.type === "mango-plan-v1" &&
        [value.down, value.up].every(
          (n) => Number.isFinite(n) && n >= 0.001 && n <= 100000,
        )
      )
        return value;
    }
    throw Error("Проверьте тип записи, границы аварии и скорость тарифа");
  }
  function report(tariff, notes) {
    if (!tariff) throw Error("Сначала вставьте тариф из бота");
    const rows = notes.trim().split(/\r?\n/);
    if (rows.length > 366) throw Error("Слишком много замеров");
    const dates = new Map();
    for (const row of rows) {
      const fields = row
        .trim()
        .split(";")
        .map((v) => v.trim());
      const day = fields[0],
        stamp = Date.parse(day + "T00:00:00Z");
      const speed = fields.slice(1).map(Number);
      if (
        fields.length !== 3 ||
        !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
        !Number.isFinite(stamp) ||
        new Date(stamp).toISOString().slice(0, 10) !== day ||
        stamp > Date.now() + 86400000 ||
        fields.slice(1).some((v) => !/^\d+(\.\d+)?$/.test(v)) ||
        speed.some((v) => v > 100000)
      )
        throw Error(
          "Проверьте строку " +
            (rows.indexOf(row) + 1) +
            ". Дата;загрузка;отдача",
        );
      if (!dates.has(day)) dates.set(day, [[], []]);
      speed.forEach((n, i) => dates.get(day)[i].push(n));
    }
    const median = (arr) => {
      arr.sort((a, b) => a - b);
      return (
        (arr[Math.floor(arr.length / 2)] + arr[Math.ceil(arr.length / 2) - 1]) /
        2
      );
    };
    const ratios = ([a, b]) =>
      [a, b]
        .map(
          (n, i) =>
            n.toFixed(2) +
            " (" +
            ((100 * n) / [tariff.down, tariff.up][i]).toFixed(1) +
            "%)",
        )
        .join(" / ");
    const daily = [[], []],
      lines = [];
    for (const day of [...dates.keys()].sort()) {
      const values = dates.get(day).map(median);
      values.forEach((v, i) => daily[i].push(v));
      lines.push(day + " · " + ratios(values));
    }
    return [
      "Дней · " + dates.size + " · замеров " + rows.length,
      ...lines,
      dates.size > 1
        ? "Медиана по дням · " + ratios(daily.map(median))
        : "Добавьте ещё один день для сравнения",
    ].join("\n");
  }
  function marker(now, span) {
    if (!incident) return "";
    const a = incident.start * 1000,
      b = incident.end === null ? now : incident.end * 1000;
    if (a > now || b < now - span) return "";
    const x = (t) =>
      Math.min(640, Math.max(0, (640 * (t - now + span)) / span));
    return (
      '<g class="botMark"><title>Сообщение провайдера</title><rect x="' +
      x(a) +
      '" width="' +
      (x(b) - x(a)) +
      '" height="150" fill="var(--orange)" opacity=".18"/><path d="M' +
      Math.min(639, x(a)) +
      ' 0v150" stroke="var(--orange)" stroke-width="3" stroke-dasharray="6 4"/></g>'
    );
  }
  const date = (t) =>
    new Date(t * 1000).toLocaleString("ru-RU", { timeZoneName: "short" });
  const label = () =>
    incident
      ? "Сообщение провайдера · " +
        date(incident.start) +
        " — " +
        (incident.end ? date(incident.end) : "окончание неизвестно")
      : "";
  function reset() {
    incident = plan = null;
    sheet = "";
  }
  function note(end) {
    if (!validTime(end) || end <= Date.now() / 1000)
      throw Error("Нет действующего срока");
    return (
      "Гостевой Wi-Fi · Mango-Guest. Выберите сеть на устройстве, получите пароль лично у хозяина. Доступ действует до " +
      new Date(end * 1000).toISOString().replace("T", " ").slice(0, 16) +
      " UTC.\n" +
      JSON.stringify({ type: "mango-guest-v1", end })
    );
  }
  function codes(s, offline) {
    const codes = [];
    if (offline) codes.push("SESSION");
    if (s.wan?.up === false || s.wan?.route === false) codes.push("WAN");
    if (s.devices === null) codes.push("DHCP");
    return codes.map((code) => "MR-010-" + code);
  }
  function open() {
    show(
      "Связь с Super Bot",
      `
   <p>Обмен без доступа бота к роутеру. Данные видны в этой вкладке до выхода. Вставляйте только записи без личных данных. Сообщение о работах добавляет отметку на график WAN. Оно не подтверждает причину сбоя.</p>
   <label>Запись тарифа или аварии из бота<input id="botRecord" maxlength="512" autocomplete="off"></label>
   <button type="button" class="primary" id="botImport">Прочитать запись</button>
   <p id="botReceipt" role="status"></p><p id="botIncident"></p>
   <h3>Проводные замеры</h3><p id="botPlan"></p>
   <p>Используйте свой тест по кабелю при отсутствии фоновой нагрузки. Скорость WAN на главной показывает текущий трафик, а не предел линии. Для каждого дня считаем медианы по направлениям, затем сравниваем дни с равным весом.</p>
   <label>Дата;загрузка;отдача · Мбит/с<textarea id="botSheet" rows=4 maxlength="16000" placeholder="2025-12-10;90;40" style="width:100%"></textarea></label>
   <button class="primary" id="botRun" type="button">Сравнить с тарифом</button>
   <pre id="botStats" role="status" style="white-space:pre-wrap;overflow-wrap:anywhere"></pre>
   <h3>Коды для бота · 0.1.0 Preview</h3>
   <p>${codes(state, failure).join(", ") || "Сейчас нет явных ошибок из списка."}</p>
   <p>MR-010-WAN · нет линии или маршрута<br>MR-010-SESSION · связь с панелью<br>MR-010-DHCP · недоступны аренды<br>MR-010-DNS · проверка имён</p>
   <p>Отправляйте только короткий код, без пароля или адреса. Памятка гостю доступна при действующем заезде в разделе Wi-Fi на AX3600.</p>
   <button type="button" id="botClear">Удалить записи и снять отметку</button>`,
    );
    const sync = () => {
      $("#botIncident").textContent = label();
      $("#botPlan").textContent = plan
        ? "Загрузка " + plan.down + " / отдача " + plan.up + " Мбит/с"
        : "Тариф не загружен";
      $("#botSheet").value = sheet;
      $("#botStats").textContent = "";
    };
    sync();
    $("#botImport").onclick = () => {
      try {
        const value = read($("#botRecord").value);
        if (value.type === "mango-plan-v1") plan = value;
        else incident = value;
        $("#botRecord").value = "";
        $("#botReceipt").textContent = "Запись принята";
        sync();
        render();
      } catch (error) {
        $("#botReceipt").textContent = error.message;
      }
    };
    $("#botSheet").oninput = (e) => {
      sheet = e.target.value;
      $("#botStats").textContent = "";
    };
    $("#botRun").onclick = () => {
      try {
        $("#botStats").textContent = report(plan, sheet);
      } catch (error) {
        $("#botStats").textContent = error.message;
      }
    };
    $("#botClear").onclick = () => {
      reset();
      sync();
      $("#botRecord").value = "";
      $("#botReceipt").textContent = "Записи удалены";
      render();
    };
  }
  return { open, marker, label, reset, read, report, note, codes };
})();
