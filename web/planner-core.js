"use strict";
// Calculators for the local planning workspace. No network or storage access.
const NetworkPlan = (() => {
  const check = (ok, why) => {
    if (!ok) throw new Error(why);
  };
  function number(value, min = 0, max = 1e9, integer = false) {
    check(
      typeof value === "number" ||
        (typeof value === "string" && /^-?\d+(?:[.,]\d+)?$/.test(value.trim())),
      "Нужно число",
    );
    const n = Number(String(value).replace(",", "."));
    check(
      Number.isFinite(n) &&
        n >= min &&
        n <= max &&
        (!integer || Number.isSafeInteger(n)),
      "Ожидается " + (integer ? "целое " : "") + "от " + min + " до " + max,
    );
    return n;
  }
  function rows(text, len, decode) {
    const data = String(text).trim();
    if (!data) return [];
    const lines = data.split(/\r?\n/);
    check(lines.length <= 2048, "Допустимо до 2048 строк");
    return lines.map((s, i) => {
      try {
        const parts = s.split(";").map((v) => v.trim());
        check(
          parts.length === len &&
            parts.every((v) => v.length > 0 && v.length <= 90),
          "Нужно " + len + " полей, разделённых точкой с запятой",
        );
        return decode(parts, i);
      } catch (e) {
        throw new Error("Строка " + (i + 1) + " · " + e.message);
      }
    });
  }
  function ip(addr) {
    check(
      typeof addr === "string" &&
        /^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/.test(addr),
      "Проверьте IPv4",
    );
    return addr
      .split(".")
      .reduce((v, k) => 256 * v + number(k, 0, 255, true), 0);
  }
  function network(cidr, max = 32) {
    const parts = cidr.split("/");
    check(parts.length === 2 && /^(0|[1-9]\d?)$/.test(parts[1]), "Ожидается сеть IPv4 с целой длиной маски");
    const size = 2 ** (32 - number(parts[1], 0, max, true));
    const base = Math.floor(ip(parts[0]) / size) * size;
    return {
      base,
      end: base + size - 1,
      contains: (v) => v >= base && v < base + size,
    };
  }
  function pool({
    lan,
    router,
    first,
    last,
    reserved,
    clients,
    now = Date.now(),
    candidate,
  }) {
    const net = network(lan, 30),
      gw = ip(router),
      lo = ip(first),
      hi = ip(last);
    const host = (n) => net.base < n && n < net.end;
    check(
      host(gw) && host(lo) && host(hi) && lo <= hi,
      "Проверьте шлюз и границы пула в выбранной подсети",
    );
    const byAddress = new Map(),
      leases = [];
    function assign(addr, id) {
      if (!byAddress.has(addr)) byAddress.set(addr, new Set());
      byAddress.get(addr).add(id.toLowerCase());
    }
    for (const c of clients) {
      let n;
      try {
        n = ip(c.ip);
      } catch {
        continue;
      }
      if (!host(n) || (c.expiry != null && c.expiry <= now)) continue;
      const id = c.mac || c.name || "?";
      leases.push({ ip: c.ip, id, expiry: c.expiry });
      assign(c.ip, id);
    }
    assign(router, "Шлюз");
    const records = rows(reserved, 2, ([addr, id]) => {
      check(
        host(ip(addr)) && addr !== router,
        "Адрес за пределами подсети, занят шлюзом или служебный",
      );
      assign(addr, id);
      return { addr, id };
    });
    const conflicts = [...byAddress].filter(([, owners]) => owners.size > 1);
    const total = hi - lo + 1;
    const used = [...byAddress.keys()].filter(
      (s) => ip(s) >= lo && ip(s) <= hi,
    ).length;
    const busy = candidate ? byAddress.get(candidate) : null;
    const allowed = !!candidate && host(ip(candidate)) && !busy;
    return { records, leases, total, used, conflicts, allowed, busy };
  }
  const weekdays = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
  function clock(s) {
    check(/^([01]\d|2[0-3]):[0-5]\d$/.test(s), "Нужно время ЧЧ:ММ");
    return Number(s.slice(0, 2)) * 60 + Number(s.slice(-2));
  }
  function hourWindow(from, to, minute) {
    const a = clock(from),
      b = clock(to);
    return (
      a === b || (a < b ? minute >= a && minute < b : minute >= a || minute < b)
    );
  }
  function access(days, from, to, date, extension) {
    const minute = date.getHours() * 60 + date.getMinutes(),
      i = (date.getDay() + 6) % 7;
    const a = clock(from),
      b = clock(to);
    check(a !== b, "Для расписания задайте разное время начала и окончания");
    const starts = (d) => days[d] && minute >= a;
    const active =
      a < b
        ? starts(i) && minute < b
        : starts(i) || (days[(i + 6) % 7] && minute < b);
    return {
      active: !!active || extension > +date,
      week: weekdays.map(
        (d, j) =>
          d + " · " + (days[j] ? from + "–" + to + (a > b ? " +1" : "") : "—"),
      ),
    };
  }
  function dnsName(label) {
    check(
      /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(label),
      "Для имени нужны буквы A–Z, дефис и цифры",
    );
    return label.toLowerCase() + ".home.arpa";
  }
  function service({ source, target, controller, printer, port }) {
    [source, target, controller, printer].forEach(ip);
    check(controller !== printer, "Контроллер и принтер должны различаться");
    if (source === target) return false;
    return (
      (controller === target && port === 8883) ||
      (printer === target && port === 631)
    );
  }
  function survey(raw, allowed) {
    const channels = allowed
      .split(/[, ]+/)
      .filter(Boolean)
      .map((s) => number(s, 1, 196, true));
    check(channels.length, "Укажите список разрешённых каналов");
    const stats = new Map();
    const samples = rows(raw, 4, ([ch, total, busy, own]) => {
      const channel = number(ch, 1, 196, true),
        ms = number(total, 0.001);
      busy = number(busy, 0, ms);
      own = number(own, 0, busy);
      const row = stats.get(channel) || { channel, busy: 0, total: 0, own: 0 };
      row.total += ms;
      row.busy += busy;
      row.own += own;
      stats.set(channel, row);
      return { channel, total: ms, busy, own };
    });
    const ranking = [...stats.values()]
      .filter((v) => channels.includes(v.channel))
      .sort(
        (a, b) => a.busy / a.total - b.busy / b.total || a.channel - b.channel,
      );
    return { samples, ranking };
  }
  function clientsRF(raw) {
    return rows(raw, 7, ([id, attempts, retries, rx, tx, ms, mib]) => {
      attempts = number(attempts, 1, 1e12, true);
      retries = number(retries, 0, attempts, true);
      rx = number(rx);
      tx = number(tx);
      return {
        id,
        attempts,
        ratio: retries / attempts,
        high: attempts >= 100 && retries / attempts >= 0.15,
        rx,
        tx,
        ms: number(ms),
        mib: number(mib),
      };
    }).sort((a, b) => b.ms - a.ms);
  }
  function rooms(points, id) {
    const table = new Map();
    for (const p of points) {
      if (p.id !== id) continue;
      const stats = table.get(p.room) || [[], []];
      stats[p.phase].push(p.signal);
      table.set(p.room, stats);
    }
    const mean = (xs) =>
      xs.length ? xs.reduce((sum, v) => sum + v, 0) / xs.length : null;
    return [...table].map(([room, [before, after]]) => {
      const a = mean(before),
        b = mean(after);
      return { room, a, b, delta: a != null && b != null ? b - a : null };
    });
  }
  // Civil dates are encoded as UTC day numbers. The operator's local billing
  // clock is supplied separately so daylight saving changes cannot skip a day.
  const day = 86400000;
  const iso = (n) => new Date(n * day).toISOString().slice(0, 10);
  function date(s) {
    check(
      /^(19|20|21)\d\d-\d\d-\d\d$/.test(s) && Number.isFinite(Date.parse(s)),
      "Нужна дата ГГГГ-ММ-ДД",
    );
    const n = Date.parse(s) / day;
    check(iso(n) === s, "Некорректная дата");
    return n;
  }
  function monthAt(n, delta, bill = 1, short = "last") {
    const d = new Date(n * day),
      y = d.getUTCFullYear(),
      m = d.getUTCMonth() + delta;
    const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    return (
      Date.UTC(y, m, bill <= last ? bill : short === "next" ? last + 1 : last) /
      day
    );
  }
  function period(today, bill, short) {
    number(bill, 1, 31, true);
    const edges = [-2, -1, 0, 1, 2].map((i) => monthAt(today, i, bill, short));
    return {
      from: Math.max(...edges.filter((x) => x <= today)),
      to: Math.min(...edges.filter((x) => x > today)),
    };
  }
  function journal(raw, today) {
    return rows(raw, 5, ([when, plan, id, rx, tx]) => {
      check(/^[AB]$/.test(plan), "Укажите A или B");
      const parts = when.split(" ");
      check(parts.length === 2, "Нужны дата и время");
      const at = date(parts[0]);
      check(at <= today, "Дата позже дня расчёта");
      return {
        at,
        minute: clock(parts[1]),
        plan,
        id,
        rx: number(rx),
        tx: number(tx),
      };
    });
  }
  function usage(items, today, plan, config) {
    const { from, to } = period(today, config.bill, config.short);
    // Usage accepts both integer byte counters and decimal GiB. Accumulate
    // decimal values at a common scale before comparing with the limit.
    let places = 0, scale = 1n, paidUnits = 0n, freeUnits = 0n, fullUnits = 0n;
    const units = (value) => {
      if (Number.isSafeInteger(value)) return BigInt(value) * scale;
      check(Number.isFinite(value) && value >= 0, "Некорректный объём");
      const [mantissa, exponent = 0] = String(value).split("e");
      const [whole, fraction = ""] = mantissa.split(".");
      const digits = fraction.length - Number(exponent);
      if (digits > places) {
        const factor = 10n ** BigInt(digits - places);
        paidUnits *= factor;
        freeUnits *= factor;
        fullUnits *= factor;
        scale *= factor;
        places = digits;
      }
      return BigInt(whole + fraction) * 10n ** BigInt(places - digits);
    };
    const dates = new Set();
    for (const e of items) {
      if (e.plan !== plan || e.at < from || e.at > today) continue;
      const exempt =
        config.night && hourWindow(config.begin, config.end, e.minute);
      for (const value of [e.rx, e.tx]) {
        const part = units(value);
        if (exempt) freeUnits += part;
        else {
          paidUnits += part;
          if (e.at < today && config.complete) fullUnits += part;
        }
      }
      if (e.at < today && config.complete) {
        dates.add(e.at);
      }
    }
    const limit = units(config.limit);
    const volume = value => Number(String(value) + "e-" + places);
    const paid = volume(paidUnits), free = volume(freeUnits), complete = volume(fullUnits);
    const left = Math.max(0, volume(limit - paidUnits));
    const days = dates.size;
    return {
      from,
      to,
      free,
      paid,
      days,
      left,
      remaining: days && complete ? left / (complete / days) : null,
      thresholds: [50, 80, 100].filter((v) => 100n * paidUnits >= BigInt(v) * limit),
    };
  }
  function series(items, span, offset, client, today) {
    const week = today - ((new Date(today * day).getUTCDay() + 6) % 7);
    const from =
      span === "month"
        ? monthAt(today, -offset)
        : span === "week"
          ? week - offset * 7
          : today - offset;
    const to =
      span === "month"
        ? monthAt(today, 1 - offset)
        : from + (span === "week" ? 7 : 1);
    const bins = new Map();
    for (const e of items) {
      if (e.at < from || e.at >= to || (client && e.id !== client)) continue;
      const key = e.id + " · " + e.plan,
        v = bins.get(key) || { key, rx: 0, tx: 0 };
      v.rx += e.rx;
      v.tx += e.tx;
      bins.set(key, v);
    }
    return { from, to, bins: [...bins.values()] };
  }
  function failover({
    policy,
    up,
    reserveActive,
    stable,
    hold,
    selected,
    limit,
    paid,
  }) {
    if (up && (!reserveActive || stable >= hold)) return "main";
    if (!policy) return "choose";
    if (policy === "never" || !selected || (policy === "cap" && paid >= limit))
      return "deny";
    return "reserve";
  }
  // Max-min sharing, capped at each request. Flow count doesn't affect a
  // client's allocation. Unused guarantees return to the common budget.
  function share(budget, demand, weights = demand.map(() => 1)) {
    const allocation = demand.map(() => 0);
    let pending = demand.map((_, i) => i);
    while (pending.length && budget > 1e-7) {
      const sum = pending.reduce((n, i) => n + weights[i], 0),
        unit = budget / sum;
      const remaining = [];
      for (const i of pending) {
        const part = Math.min(demand[i] - allocation[i], unit * weights[i]);
        allocation[i] += part;
        budget -= part;
        if (allocation[i] < demand[i] - 1e-7) remaining.push(i);
      }
      if (remaining.length === pending.length) break;
      pending = remaining;
    }
    return allocation;
  }
  function distribute(capacity, raw, priority, backup, cap) {
    const groups = new Map(),
      ids = new Set();
    const list = rows(raw, 5, ([id, group, guarantee, load, flows]) => {
      check(!ids.has(id), "Повтор устройства");
      ids.add(id);
      guarantee = number(guarantee);
      load = number(load);
      const g = groups.get(group) || {
        name: group,
        guarantee,
        clients: [],
        load: 0,
      };
      check(g.guarantee === guarantee, "У группы разные гарантии");
      const row = {
        id,
        group,
        load: id === backup ? Math.min(load, cap) : load,
        flows: number(flows, 1, 1e6, true),
      };
      g.clients.push(row);
      g.load += row.load;
      groups.set(group, g);
      return row;
    });
    const all = [...groups.values()],
      deficit = Math.max(
        0,
        all.reduce((s, g) => s + g.guarantee, 0) - capacity,
      );
    if (deficit) return { deficit, list: [] };
    const floor = all.map((g) => Math.min(g.guarantee, g.load));
    const extra = share(
      Math.max(0, capacity - floor.reduce((a, b) => a + b, 0)),
      all.map((g, i) => g.load - floor[i]),
      all.map((g) => (g.clients.some((c) => priority === c.id) ? 2 : 1)),
    );
    all.forEach((g, i) => {
      const actual = share(
        floor[i] + extra[i],
        g.clients.map((c) => c.load),
        g.clients.map((c) => (priority === c.id ? 2 : 1)),
      );
      g.clients.forEach((item, j) => (item.rate = actual[j]));
    });
    return { deficit, list };
  }
  function latency(raw) {
    const sequence = raw
      .trim()
      .split(/[ ;]+/)
      .map((v) => number(v, 0, 6e4))
      .sort((a, b) => a - b);
    check(sequence.length >= 3, "Нужно от трёх измерений в миллисекундах");
    const middle = Math.floor(sequence.length / 2);
    return (
      (sequence[middle] + sequence[Math.floor((sequence.length - 1) / 2)]) / 2
    );
  }
  function links(raw) {
    const names = new Set();
    return rows(raw, 5, ([name, status, age, rx, tx]) => {
      check(
        /^[A-Za-z0-9_-]{1,24}$/.test(name) &&
          !names.has(name) &&
          !["wan", "deny"].includes(name),
        "Проверьте имена туннелей",
      );
      names.add(name);
      check(["up", "down"].includes(status), "Состояние up или down");
      return {
        name,
        status,
        age: age === "-" ? null : number(age, 0, 1e10),
        rx: number(rx),
        tx: number(tx),
      };
    });
  }
  function policies(raw, tunnels) {
    return rows(raw, 7, ([profile, from, to, link, fail, start, end], i) => {
      check(["home", "work"].includes(profile), "Профиль home или work");
      check(
        ["wan", "deny"].includes(link) || tunnels.some((t) => t.name === link),
        "Нет такого туннеля",
      );
      check(["wan", "deny"].includes(fail), "Резервный выход wan или deny");
      clock(start);
      clock(end);
      return {
        idx: i + 1,
        profile,
        from: network(from),
        to: network(to),
        link,
        fail,
        start,
        end,
      };
    });
  }
  function decide({ source, target, profile, minute, policies, links, local }) {
    const a = ip(source),
      b = ip(target);
    const matches = policies.filter(
      (r) =>
        r.profile === profile &&
        r.from.contains(a) &&
        r.to.contains(b) &&
        hourWindow(r.start, r.end, minute),
    );
    const direct = local.find((s) => network(s).contains(b));
    if (direct) return { route: "lan", direct, matches };
    if (!matches.length) return { route: "wan", matches };
    const top = matches[0],
      peer = links.find((t) => t.name === top.link);
    // The age of the last handshake alone cannot prove the tunnel is down.
    const down = peer?.status === "down";
    return { matches, route: down ? top.fail : top.link, down };
  }
  return {
    check,
    number,
    rows,
    ip,
    network,
    pool,
    weekdays,
    clock,
    hourWindow,
    access,
    dnsName,
    service,
    survey,
    clientsRF,
    rooms,
    date,
    iso,
    period,
    journal,
    usage,
    series,
    failover,
    share,
    distribute,
    latency,
    links,
    policies,
    decide,
  };
})();
if (typeof module !== "undefined") module.exports = NetworkPlan;
