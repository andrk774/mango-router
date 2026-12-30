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
function monitorStay(title, revision, until) {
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
      const latest = await backend.local("stay", {}, current);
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
  const title = "Mango-Guest";
  localDialog(title, async (current) => {
    const info = await backend.local(action, params, current);
    return () => {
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
        ${active ? '<div class="actions"><button id="checkout">Завершить проживание</button></div>' : ""}`,
      );
      const revision = info.revision;
      if ($("#stayForm"))
        $("#stayForm").onsubmit = (e) => {
          e.preventDefault();
          const until = Date.parse(e.target.elements.until.value) / 1000;
          const now = Date.now() / 1000;
          if (
            !Number.isSafeInteger(until) ||
            until <= Math.max(now + 30, info.until) ||
            until > now + 28 * 86400
          ) {
            errMsg(Error(stayErrors.date));
            return;
          }
          openStay(active ? "extend" : "issue", { revision, until });
        };
      if (active) {
        $("#checkout").onclick = () => {
          show(
            title,
            '<p>Отключить всех гостей этой брони и отозвать пароль?</p><button id="revoke" class="primary">Отозвать доступ</button>',
          );
          $("#revoke").onclick = () => openStay("checkout", { revision });
        };
        monitorStay(title, revision, info.until);
      }
    };
  });
}
