"use strict";
// Client-side event log, bounded to this tab. Do not store network identifiers.
const Incidents = (() => {
  const history = [];
  const keys = (v, allowed) =>
    v !== null &&
    typeof v === "object" &&
    !Array.isArray(v) &&
    Object.keys(v).sort().join(",") === allowed;
  const time = (v) => Number.isSafeInteger(v) && v > 0 && v < 8640000000000000;
  const range = (v, max) => Number.isFinite(v) && v >= 0 && v <= max;
  function add(wan, elapsed, complete) {
    history.push({
      at: Date.now(),
      ms: elapsed == null ? null : Math.round(elapsed),
      wan: wan === true ? "up" : wan === false ? "down" : "unknown",
      full: complete,
    });
    if (history.length > 1600) history.shift();
  }
  function inspect(v) {
    if (
      !keys(v, "at,demo,end,events,model,rates,schema,span,start") ||
      v.schema !== "mango-wan-session-1" ||
      typeof v.demo !== "boolean" ||
      !["AX3600", "BE7000"].includes(v.model) ||
      ![1, 5, 15].includes(v.span) ||
      !time(v.at) ||
      !Array.isArray(v.events) ||
      v.events.length > 1600 ||
      !Array.isArray(v.rates) ||
      v.rates.length > 1200 ||
      ((v.start !== null || v.end !== null) &&
        (!time(v.start) || !time(v.end) || v.start >= v.end))
    )
      throw Error("Проверьте формат сеанса WAN и границы работ.");
    const start = v.at - v.span * 60000;
    const rejected = [],
      events = [],
      rates = [];
    for (const [i, event] of v.events.entries()) {
      if (!keys(event, "at,full,ms,wan"))
        throw Error("Неизвестные поля наблюдения.");
      if (
        !time(event.at) ||
        event.at < start ||
        event.at > v.at ||
        event.at < (events.at(-1)?.at ?? 0) ||
        !["up", "down", "unknown"].includes(event.wan) ||
        typeof event.full !== "boolean" ||
        (event.ms !== null && !range(event.ms, 600000))
      ) {
        rejected.push(
          "Опрос " + (i + 1) + " · некорректное время, статус или длительность",
        );
        continue;
      }
      events.push(event);
    }
    for (const [i, rate] of v.rates.entries()) {
      if (!keys(rate, "at,down,ms,up"))
        throw Error("Неизвестные поля скорости.");
      if (
        !time(rate.at) ||
        !range(rate.ms, 40000) ||
        rate.ms === 0 ||
        rate.at > v.at ||
        rate.at <= start ||
        rate.at - rate.ms < (rates.at(-1)?.at ?? 0) ||
        ![rate.down, rate.up].every((x) => range(x, 1e8))
      ) {
        rejected.push(
          "Скорость " + (i + 1) + " · недопустимый интервал или скорость",
        );
        continue;
      }
      rates.push(rate);
    }
    return { events, rates, rejected, start };
  }
  function metrics(v) {
    const { events, rates, rejected, start } = inspect(v);
    const lines = [];
    const stamp = (t) => new Date(t).toLocaleString("ru-RU");
    lines.push(
      v.model +
        (v.demo ? " · демонстрация" : "") +
        " · " +
        stamp(start) +
        " — " +
        stamp(v.at),
    );
    for (const full of [true, false]) {
      const success = events.filter((e) => e.full === full && e.ms != null);
      const ms = success.reduce((sum, x) => sum + x.ms, 0);
      lines.push(
        (full ? "Полный" : "Краткий") +
          " опрос панели · " +
          (success.length
            ? (ms / success.length).toFixed(1) + " мс"
            : "нет данных") +
          " · ответов " +
          success.length,
      );
    }
    lines.push("Без ответа · " + events.filter((e) => e.ms == null).length);
    const windows =
      v.start === null
        ? [[start, v.at, "За период"]]
        : [
            [start, Math.min(v.start, v.at), "До работ"],
            [Math.max(start, v.start), Math.min(v.at, v.end), "Во время работ"],
            [Math.max(start, v.end), v.at, "После работ"],
          ];
    if (v.start !== null)
      lines.push(
        "Владелец указал работы · " + stamp(v.start) + " — " + stamp(v.end),
      );
    let cursor = start;
    const gaps = [];
    for (const point of rates) {
      if (point.at - point.ms > cursor)
        gaps.push([cursor, point.at - point.ms]);
      cursor = point.at;
    }
    if (cursor < v.at) gaps.push([cursor, v.at]);
    for (const [a, b, label] of windows) {
      let ms = 0,
        inbound = 0,
        outbound = 0;
      for (const r of rates) {
        const dt = Math.max(0, Math.min(r.at, b) - Math.max(a, r.at - r.ms));
        ms += dt;
        inbound += dt * r.down;
        outbound += dt * r.up;
      }
      lines.push(
        label +
          " · " +
          (ms
            ? (inbound / ms).toFixed(2) +
              " / " +
              (outbound / ms).toFixed(2) +
              " Мбит/с"
            : "нет измерений"),
      );
    }
    for (const [a, b] of gaps.slice(0, 30))
      lines.push("Нет замеров скорости · " + stamp(a) + " — " + stamp(b));
    if (gaps.length > 30) lines.push("Всего пропусков · " + gaps.length);
    const changes = events.filter(
      (e, i) => i === 0 || events[i - 1].wan !== e.wan,
    );
    for (const item of changes.slice(0, 50))
      lines.push(stamp(item.at) + " · WAN " + item.wan);
    lines.push(
      "Отклонено записей · " + rejected.length,
      ...rejected.slice(0, 15),
    );
    return lines.join("\n");
  }
  function session(span, source, model, demo, start, end) {
    const at = Date.now(),
      since = at - span * 60000;
    const events = history.filter((e) => e.at >= since && e.at <= at);
    const rates = source
      .filter((p) => p.t > since && p.t <= at && p.duration && p.r)
      .map((p) => ({ at: p.t, ms: p.duration, down: p.r[0], up: p.r[1] }));
    return {
      schema: "mango-wan-session-1",
      model,
      demo,
      at,
      span,
      start,
      end,
      events,
      rates,
    };
  }
  function compare(pair) {
    if (
      pair.length === 2 &&
      ["span", "demo", "model"].some((k) => pair[0][k] !== pair[1][k])
    )
      throw Error(
        "Сравнивайте только одинаковые профили, режимы и длительность.",
      );
    return pair.map(metrics).join("\n\n");
  }
  function localDay(events, day, zone) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw Error("Выберите дату");
    const format = new Intl.DateTimeFormat("sv-SE", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    const clock = new Intl.DateTimeFormat("ru-RU", {
      timeZone: zone,
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      timeZoneName: "shortOffset",
    });
    // Locate the day's actual bounds. A local day can be 23 or 25 hours.
    function boundary(after) {
      const middle = Date.parse(day + "T00:00:00Z");
      if (!Number.isFinite(middle)) throw Error("Проверьте дату");
      let a = middle - 36 * 3600000,
        b = middle + 48 * 3600000;
      while (b - a > 1) {
        const mid = Math.floor((a + b) / 2);
        const date = format.format(mid);
        if (after ? date > day : date >= day) b = mid;
        else a = mid;
      }
      return b;
    }
    const from = boundary(false),
      to = boundary(true);
    let total = 0;
    const rows = [];
    for (let i = 0; i < events.length; i++) {
      const a = events[i],
        b = events[i + 1];
      if (a.wan !== "down") continue;
      if (!b || b.wan === "unknown" || b.at - a.at > 60000 || b.at < a.at) {
        if (a.at >= from && a.at < to)
          rows.push(clock.format(a.at) + " · нет непрерывного наблюдения");
        continue;
      }
      const x = Math.max(a.at, from),
        y = Math.min(b.at, to);
      if (y <= x) continue;
      total += y - x;
      rows.push(
        clock.format(x) +
          " — " +
          clock.format(y) +
          " · " +
          ((y - x) / 1000).toFixed(1) +
          " с",
      );
    }
    return { total, rows };
  }
  function open() {
    show(
      "Журнал WAN",
      `<p>Последние ${minutes} мин. Браузер измеряет длительность запроса к панели, а роутер сообщает статус и счётчики WAN. Отсутствие ответа панели не доказывает сбой интернета.</p>
      <details><summary>Отключения по дням</summary>
      <label>День<input id="wanDay" type="date"></label><label>Часовой пояс IANA<input id="wanZone" maxlength="60"></label>
      <p>Только эта вкладка, до 1600 наблюдений. Интервал от отключения до следующего известного статуса оценивается по опросам с промежутком до минуты. Это состояние WAN, доступность интернета отдельно не проверяется.</p>
      <pre style="white-space:pre-wrap;overflow-wrap:anywhere" id="wanDayText"></pre></details>
      <p>Время работ провайдера указывается вручную по часам этого устройства.</p>
      <form id="incident"><label>Начало работ<input type="datetime-local" name="start"></label>
      <label>Окончание<input type="datetime-local" name="end"></label>
      <pre style="white-space:pre-wrap;overflow-wrap:anywhere" id="incidentText"></pre>
      <details><summary>Проверить весь файл</summary><pre style="white-space:pre-wrap;overflow-wrap:anywhere;max-height:220px;overflow:auto" id="incidentFile"></pre></details>
      <button class="primary">Скачать сеанс</button></form>
      <label>Открыть один или два сеанса WAN, до 300 КБ каждый<input id="compareWan" type="file" accept=".json" multiple></label>
      <pre id="readWan" style="white-space:pre-wrap;overflow-wrap:anywhere"></pre>`,
    );
    const day = $("#wanDay"),
      zone = $("#wanZone"),
      out = $("#wanDayText");
    zone.value = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    day.value = new Intl.DateTimeFormat("sv-SE").format(Date.now());
    day.onchange = zone.onchange = () => {
      try {
        const d = localDay(history, day.value, zone.value.trim());
        out.textContent = d.rows.length
          ? ["Оценка · " + (d.total / 1000).toFixed(1) + " с", ...d.rows].join(
              "\n",
            )
          : "Отключений за выбранный день в журнале нет";
      } catch {
        out.textContent =
          "Проверьте дату и часовой пояс, например Europe/Moscow";
      }
    };
    day.onchange();
    const form = $("#incident"),
      target = $("#readWan");
    const update = () => {
      try {
        const date = (name) =>
          form.elements[name].value ? form.elements[name].valueAsNumber : null;
        const local = (name) =>
          date(name) === null ? null : Date.parse(form.elements[name].value);
        const v = session(
          minutes,
          samples,
          stock ? "BE7000" : "AX3600",
          demo,
          local("start"),
          local("end"),
        );
        $("#incidentText").textContent = metrics(v);
        $("#incidentFile").textContent = JSON.stringify(v);
        form.querySelector("button").disabled = false;
      } catch (e) {
        $("#incidentText").textContent = e.message;
        $("#incidentFile").textContent = "";
        form.querySelector("button").disabled = true;
      }
    };
    form.oninput = update;
    update();
    form.onsubmit = (e) => {
      e.preventDefault();
      if (!$("#incidentFile").textContent) return;
      const blob = new Blob([$("#incidentFile").textContent], {
        type: "application/json",
      });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "mango-wan-session.json";
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 30000);
    };
    let revision = 0;
    $("#compareWan").onchange = async (e) => {
      const id = ++revision;
      target.textContent = "";
      try {
        const files = [...e.target.files];
        if (
          !files.length ||
          files.length > 2 ||
          files.some((f) => f.size > 300000)
        )
          throw Error("Выберите один или два JSON до 300 КБ.");
        const values = await Promise.all(
          files.map(async (f) => JSON.parse(await f.text())),
        );
        if (id === revision) target.textContent = compare(values);
      } catch (error) {
        if (id === revision)
          target.textContent =
            error instanceof SyntaxError ? "Повреждён JSON." : error.message;
      }
    };
  }
  return {
    add,
    reset: () => {
      history.length = 0;
    },
    open,
    metrics,
    localDay,
    compare,
    session,
  };
})();
