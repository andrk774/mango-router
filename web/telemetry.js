"use strict";
// Store whitelisted counters only. Client association is sampled, never inferred
// from a lease, and a new counter epoch is started after sleep or reboot.
const Telemetry = (() => {
  const mac = (v) => typeof v === "string" && validMac(v);
  const num = (v) => Number.isSafeInteger(v) && v >= 0;
  const list = (v) => (Array.isArray(v) ? v : []);
  const addr = (v) =>
    typeof v === "string" &&
    v.split(".").length === 4 &&
    v.split(".").every((x) => /^(0|[1-9]\d?\d?)$/.test(x) && +x <= 255);
  function reservations(config) {
    if (!config) return null;
    return Object.values(config)
      .filter(
        (r) => r?.[".type"] === "host" && r.disabled !== "1" && addr(r.ip),
      )
      .map((r) => ({
        ip: r.ip,
        mac:
          (Array.isArray(r.mac) ? r.mac : String(r.mac || "").split(/\s+/))
            .find(mac)
            ?.toUpperCase() || "",
      }));
  }
  function merge(leases, telemetry) {
    if (!leases && !telemetry) return null;
    const rows = (leases || []).map((d) => ({ ...d, sources: ["DHCP"] }));
    const byMAC = (m) => rows.filter((d) => d.mac === m);
    for (const peer of list(telemetry?.neighbors)) {
      if (!mac(peer.mac) || !addr(peer.ip)) continue;
      let d = rows.find((x) => x.mac === peer.mac && x.ip === peer.ip);
      if (!d) {
        d = { name: "Сосед LAN", ip: peer.ip, mac: peer.mac, sources: [] };
        rows.push(d);
      }
      if (!d.sources.includes("ARP")) d.sources.push("ARP");
    }
    for (const s of list(telemetry?.stations)) {
      if (!mac(s.mac) || typeof s.ap !== "string") continue;
      const devices = byMAC(s.mac);
      if (!devices.length) {
        const d = { name: "Клиент Wi-Fi", mac: s.mac, sources: [] };
        rows.push(d);
        devices.push(d);
      }
      for (const d of devices) {
        if (d.sources.includes("Wi-Fi")) {
          d.network = "Несколько точек";
          continue;
        }
        d.sources.push("Wi-Fi");
        d.network = s.ap;
      }
    }
    for (const d of rows) {
      const port = telemetry?.ports?.[d.mac];
      if (port?.port && !d.network) {
        d.sources.push("FDB");
        d.network = port.port;
        d.portSpeed = port.speed;
      }
    }
    return rows;
  }
  const reason = (d) => {
    if (!d.sources)
      return d.ip
        ? "DHCP" + (d.network ? " · " + d.network : "")
        : "Сохранённое правило без записи DHCP";
    return (
      d.sources.join(" · ") +
      (d.network ? " · " + d.network : "") +
      (d.portSpeed ? " · " + d.portSpeed + " Мбит/с" : "")
    );
  };
  function difference(now, prev) {
    return num(prev) && num(now) && prev <= now ? now - prev : null;
  }
  function compare(t, prev) {
    const cores = [];
    for (const [name, [sum, idle]] of Object.entries(t.cpu || {})) {
      const previous = prev?.cpu?.[name];
      const total = difference(sum, previous?.[0]),
        rest = difference(idle, previous?.[1]);
      if (total && rest !== null && rest <= total)
        cores.push([name, (100 * (total - rest)) / total]);
    }
    const channels = list(t.channels).map((row) => {
      const old = list(prev?.channels).find(
        (o) => o.ap === row.ap && o.stats?.mhz === row.stats?.mhz,
      );
      const delta = (k) => difference(row.stats?.[k], old?.stats?.[k]);
      const total = delta("active"),
        busy = delta("busy"),
        tx = delta("tx");
      const valid =
        total > 0 &&
        busy !== null &&
        busy <= total &&
        tx !== null &&
        tx <= total;
      return {
        name: row.ap,
        mhz: row.stats?.mhz,
        listening: row.listening,
        air: valid ? [(100 * busy) / total, (100 * tx) / total] : null,
      };
    });
    const clients = list(t.stations)
      .map((s) => {
        const prevStats = list(prev?.stations).find(
          (p) => p.mac === s.mac && p.ap === s.ap,
        )?.stats;
        const d = (k) => difference(s.stats?.[k], prevStats?.[k]);
        const rx = d("rx"),
          tx = d("tx"),
          rxUS = d("rxUS"),
          txUS = d("txUS"),
          r = d("retries"),
          p = d("sent");
        const attempts = r !== null && p !== null ? r + p : null;
        const share = attempts >= 100 ? (100 * r) / attempts : null;
        return {
          mac: s.mac,
          ap: s.ap,
          share,
          attempts,
          warn: share !== null && share >= 15,
          bytes: rx !== null && tx !== null ? rx + tx : null,
          us: rxUS !== null && txUS !== null ? rxUS + txUS : null,
        };
      })
      .sort((a, b) => (b.us ?? -1) - (a.us ?? -1));
    return { cores, clients, channels };
  }
  function tunnels(t, now) {
    return list(t.wg).map((w) => {
      const peers = list(w.peers).filter(num);
      const stamp = peers.length ? Math.max(...peers) : null;
      const age =
        stamp === null
          ? "нет данных об обмене"
          : !stamp
            ? "обмена ещё нет"
            : now < stamp
              ? "проверьте часы"
              : "последний обмен " + (now - stamp) + " с назад";
      return (
        w.name +
        " · " +
        (w.up ? "включён" : "выключен") +
        " · " +
        age +
        " · ↓ " +
        (num(w.rx) ? w.rx : "—") +
        " / ↑ " +
        (num(w.tx) ? w.tx : "—") +
        " байт"
      );
    });
  }
  let previous,
    history = [],
    latest;
  function observe(state, now = Date.now()) {
    const data = state.telemetry;
    if (data === previous?.data && data) return;
    const delta = previous && now - previous.at;
    if (
      !data ||
      !previous ||
      delta > 70000 ||
      delta <= 0 ||
      state.uptime < previous.uptime
    ) {
      previous = null;
      latest = null;
    }
    if (!data) return;
    latest = compare(data, previous?.data);
    latest.duration = previous ? delta : null;
    if (latest.channels.some((c) => c.air))
      history.push({ now, channels: latest.channels });
    if (history.length > 60) history.shift();
    previous = { data, at: now, uptime: state.uptime };
  }
  function age(t) {
    return Number.isFinite(t) && t > 0
      ? Math.max(0, Math.floor((Date.now() - t) / 1000)) + " с"
      : "нет данных";
  }
  function stamp() {
    return (
      "Состояние, WAN и память · " +
      age(lastSuccess) +
      " назад. Клиенты, Wi-Fi и счётчики · " +
      age(lastFull) +
      " назад."
    );
  }
  function showPanel() {
    const msg = (s) => "<p>" + esc(s) + "</p>";
    const reading = (n) => (num(n) ? n.toLocaleString("ru-RU") : "нет данных");
    const times = (t) => new Date(t).toLocaleTimeString("ru");
    const chart = history
      .slice()
      .reverse()
      .map(({ now, channels }) =>
        channels
          .filter((x) => x.air)
          .map(
            (c) =>
              msg(
                times(now) +
                  " · " +
                  c.name +
                  " · занято " +
                  fmt(c.air[0]) +
                  " % · передача " +
                  fmt(c.air[1]) +
                  " %",
              ) +
              '<div title="Общая занятость и передача" style="height:14px;background:var(--line)">' +
              '<div style="height:7px;width:' +
              c.air[0] +
              '%;background:var(--orange)"></div>' +
              '<div style="height:7px;width:' +
              c.air[1] +
              '%;background:var(--accent)"></div></div>',
          )
          .join(""),
      )
      .join("");
    const rates = samples.at(-1)?.r;
    show(
      "Счётчики AX3600",
      '<section class="miniGuide">' +
        msg((demo ? "Демонстрационный профиль. " : "") + stamp()) +
        msg(
          "Нужны два полных опроса в активной вкладке. При открытом окне опрос приостановлен. Если данных нет, закройте окно, подождите 30 секунд и обновите страницу кнопкой панели.",
        ) +
        "<h3>Линия и процессор</h3>" +
        msg(
          "WAN · ↓ " +
            fmt(rates?.[0], 2) +
            " / ↑ " +
            fmt(rates?.[1], 2) +
            " Мбит/с",
        ) +
        msg(
          latest?.cores.map(([k, p]) => k + " · " + fmt(p) + " %").join("  ") ||
            "— Нет интервальных замеров ядер",
        ) +
        "<h3>WireGuard</h3>" +
        (tunnels(state.telemetry || {}, Math.floor(Date.now() / 1000))
          .map(msg)
          .join("") || msg("— Нет доступных интерфейсов")) +
        "<h3>Точки и клиенты</h3>" +
        (latest?.channels
          .map((c) =>
            msg(
              c.name +
                " · " +
                (c.mhz ? c.mhz + " МГц" : "частота неизвестна") +
                (c.listening
                  ? " · DFS · Проверка на наличие радара, до ответа драйвера вещание приостановлено"
                  : ""),
            ),
          )
          .join("") || msg("— Нет статуса точек")) +
        msg(
          "Повторы / (пакеты + повторы) · оценка за последний интервал по данным iw. Предупреждение от 100 попыток и 15 %. Больше эфирного времени при малом объёме может означать слабый сигнал.",
        ) +
        (latest?.clients
          .map((c) =>
            msg(
              (c.warn ? "⚠ Много повторов · " : c.share !== null ? "✓ В норме · " : "— Нет данных · ") +
                c.mac +
                " · " +
                c.ap +
                " · повторов " +
                (c.share !== null
                  ? fmt(c.share) + " %"
                  : "недостаточно данных") +
                " · попыток " +
                reading(c.attempts) +
                " · эфир " +
                reading(c.us) +
                " мкс · объём " +
                reading(c.bytes) +
                " байт",
            ),
          )
          .join("") || msg("— Нужны данные станций")) +
        "<h3>Время эфира</h3>" +
        (chart ||
          msg("— Нет пары измерений со счётчиками survey на одной частоте")) +
        "</section>",
    );
  }
  function demoSample(t, devices) {
    const j = Math.floor(t * 1000) + 100;
    return {
      cpu: { cpu0: [j, Math.floor(j * 0.4)], cpu1: [j, Math.floor(j * 0.85)] },
      stations: devices
        .slice(0, 3)
        .map((d, i) => ({
          mac: d.mac,
          ap: d.network,
          stats: {
            rx: j,
            tx: j * (3 - i),
            sent: j,
            retries: Math.floor(j / (2 + i * 6)),
            rxUS: j,
            txUS: j * (2 + i),
          },
        })),
      channels: [
        {
          ap: "wifi0",
          stats: {
            mhz: 2437,
            active: j,
            busy: Math.floor(j * 0.59),
            tx: Math.floor(j * 0.1),
          },
        },
      ],
      wg: [
        {
          name: "wg-home",
          up: true,
          rx: j,
          tx: j * 2,
          peers: [Math.floor(Date.now() / 1000) - 60],
        },
      ],
    };
  }
  return {
    merge,
    reason,
    reservations,
    compare,
    tunnels,
    observe,
    showPanel,
    stamp,
    demoSample,
    clientMbps(mac) {
      const matched=latest?.clients.filter(c=>c.mac===mac);
      if(!latest?.duration || matched.length!==1 || matched[0].bytes===null || Date.now()-previous.at>70000)return null;
      return matched[0].bytes*8/(latest.duration*1000);
    },
    reset() {
      previous = null;
      latest = null;
      history = [];
    },
  };
})();
