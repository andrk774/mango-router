"use strict";
// Local calculators. No probes, storage, RPC or HTML produced from user input.
const Measurements = (() => {
  const cases = new Map();
  function add(key, title, hint, example, run) {
    cases.set(key, { title, hint, example, run });
  }
  function check(condition, message = "Проверьте поля примера") {
    if (!condition) throw Error(message);
  }
  function num(n, min = 0, max = 1e12) {
    check(
      Number.isFinite(n) && n >= min && n <= max,
      "Число вне диапазона " + min + "…" + max,
    );
    return n;
  }
  function count(n, min = 0, max = 1e9) {
    check(Number.isSafeInteger(n), "Нужно целое число");
    return num(n, min, max);
  }
  function name(s) {
    check(
      typeof s === "string" && s.trim().length > 0 && s.length <= 100,
      "Нужна короткая непустая метка",
    );
    return s.trim();
  }
  function list(a, min = 1, max = 2000) {
    check(
      Array.isArray(a) && a.length >= min && a.length <= max,
      "Нужно записей от " + min + " до " + max,
    );
    return a;
  }
  function bool(v) {
    check(typeof v === "boolean", "Нужно true или false");
    return v;
  }
  const sum = (a) => a.reduce((s, v) => s + v, 0);
  const round = (n) => Math.round(n * 1e6) / 1e6;
  function unique(items) {
    return [...new Set(items)];
  }
  function ordered(items, field = "t") {
    list(items).forEach((r, i) => {
      num(r[field]);
      if (i) check(items[i - 1][field] < r[field], "Проверьте хронологию");
    });
    return items;
  }
  const group = (values, key) => {
    const g = new Map();
    for (const x of values) {
      const k = key(x);
      if (!g.has(k)) g.set(k, []);
      g.get(k).push(x);
    }
    return [...g];
  };
  const day = (t) => Math.floor(t / 86400);
  const unit = (x) => {
    check(["GB", "GiB"].includes(x));
    return x === "GB" ? 1e9 : 1073741824;
  };
  // Seconds since Monday 00:00 in the operator's local schedule.
  add(
    "bill",
    "Пакет и стоимость",
    "Пакет общий для всех SIM. Время в секундах от понедельника. Стоимость в копейках за начатый блок. Перенос действует до expires, бесплатный период задаётся часами в пределах суток. Границы периода в записи с неизвестным распределением дают две оценки.",
    {
      unit: "GB",
      limit: 50,
      carry: 1,
      expires: 86400,
      now: 100000,
      daily: 1000,
      rates: [{ t: 0, block: 1000000, price: 1, weekend: 2, free: [0, 6] }],
      sessions: [
        { id: "A1", sim: "A", from: 21600, to: 22000, bytes: 12000000000 },
        { id: "B1", sim: "B", from: 95000, to: 95100, bytes: 8000000000 },
      ],
    },
    (d) => {
      const size = unit(d.unit),
        limit = Math.round(size * num(d.limit, 0, 1e6)),
        carry = Math.round(size * num(d.carry, 0, 1e6));
      const rates = ordered(d.rates);
      num(d.expires);
      num(d.now);
      num(d.daily);
      for (const r of rates) {
        num(r.block, 1);
        count(r.price);
        count(r.weekend);
        count(r.free[0], 0, 23);
        count(r.free[1], 0, 24);
      }
      function rate(t) {
        const r = rates.findLast((x) => x.t <= t);
        check(r, "Не задан тариф на дату сессии");
        const h = (t % 86400) / 3600,
          [a, b] = r.free;
        return {
          r,
          free: a !== b && (a < b ? h >= a && h < b : h >= a || h < b),
          price: day(t) % 7 >= 5 ? r.weekend : r.price,
        };
      }
      const seen = new Map(),
        bySim = new Map(),
        rows = [];
      for (const e of list(d.sessions)
        .slice()
        .sort((a, b) => a.from - b.from)) {
        const key = JSON.stringify([name(e.sim), name(e.id)]);
        check(
          num(e.from) <= num(e.to) && e.to <= d.now && e.to - e.from <= 86400,
          "Сессия должна завершиться в течение суток до момента расчёта",
        );
        count(e.bytes, 0, 1e12);
        const value = [e.from, e.to, e.bytes].join();
        if (seen.has(key)) {
          check(seen.get(key) === value, "Разные строки с одним ID");
          continue;
        }
        seen.set(key, value);
        const times = [
          e.from,
          ...rates.filter((r) => r.t > e.from && r.t < e.to).map((r) => r.t),
        ];
        if (d.expires > e.from && d.expires < e.to) times.push(d.expires);
        for (let i = Math.floor(e.from / 3600) + 1; i * 3600 < e.to; i++)
          times.push(i * 3600);
        const bounds = times.map((t) => {
          const { r, free, price } = rate(t);
          return {
            t,
            free,
            price: free ? 0 : Math.ceil(e.bytes / r.block) * price,
          };
        });
        const low = Math.min(...bounds.map((b) => b.price)),
          high = Math.max(...bounds.map((b) => b.price));
        check(Number.isSafeInteger(high), "Слишком большая сумма");
        rows.push({ e, low, high, bounds });
        bySim.set(e.sim, (bySim.get(e.sim) || 0) + e.bytes);
      }
      function scenario(max) {
        let balance = carry,
          paid = 0,
          cost = 0,
          today = 0;
        for (const { e, bounds, low, high } of rows) {
          const possible = bounds.filter((x) => !x.free);
          const used = (
            max ? possible.length > 0 : possible.length === bounds.length
          )
            ? e.bytes
            : 0;
          const amount = (max ? Math.max : Math.min)(
            ...bounds.map((b) => (day(b.t) === day(d.now) ? b.price : 0)),
          );
          if (
            used &&
            (max
              ? possible.every((b) => b.t < d.expires)
              : possible.some((b) => b.t < d.expires))
          ) {
            const take = Math.min(balance, used);
            balance -= take;
            paid += used - take;
          } else paid += used;
          cost += max ? high : low;
          today += amount;
          check(Number.isSafeInteger(cost), "Слишком большая сумма");
        }
        const left =
          Math.max(0, limit - paid) + (d.now < d.expires ? balance : 0);
        return {
          Остаток: round(left / size),
          "Стоимость, коп.": cost,
          "За сегодня, коп.": today,
          Резерв: left > 0 && today < d.daily ? "доступен" : "запрещён",
        };
      }
      return {
        "Пакет, байт": limit,
        Единица: d.unit,
        "Байты по SIM": Object.fromEntries(bySim),
        Сессий: rows.length,
        "Минимальный расход": scenario(false),
        "Максимальный расход": scenario(true),
        "Оценки по сессиям": rows.map(({ e, low, high }) => [
          e.sim,
          e.id,
          low,
          high,
        ]),
      };
    },
  );

  add(
    "wan",
    "Резерв и возврат",
    "Строки описывают последовательные проверки в секундах. Число успешных проб сравнивается с кворумом. Поля ip, dns и http относятся к текущему наблюдению. Результат моделирует решения, без изменения таблиц маршрутизации.",
    {
      holds: [0, 30],
      quorum: 2,
      samples: [
        { t: 0, ok: 3, ip: true, dns: true, http: true },
        { t: 5, ok: 0, ip: false, dns: false, http: false },
        { t: 10, ok: 2, ip: true, dns: false, http: false },
        { t: 15, ok: 0, ip: false, dns: false, http: false },
        { t: 20, ok: 3, ip: true, dns: true, http: true },
        { t: 50, ok: 3, ip: true, dns: true, http: true },
      ],
    },
    (d) => {
      const rows = ordered(d.samples),
        q = count(d.quorum, 1);
      for (const r of rows) {
        count(r.ok);
        bool(r.ip);
        bool(r.http);
        bool(r.dns);
      }
      return list(d.holds, 1, 30).map((hold) => {
        let since = null,
          spare = null,
          returns = 0,
          relapses = 0,
          ip = null,
          dns = null,
          failures = 0;
        const episodes = [],
          decisions = [];
        for (const r of rows) {
          let changed = false;
          if (r.ok < q) {
            if (spare === null) {
              spare = r.t;
              changed = true;
            }
            if (since !== null) relapses++;
            since = null;
          } else if (spare !== null) {
            since ??= r.t;
            if (r.t - since >= num(hold)) {
              episodes.push(r.t - spare);
              returns++;
              spare = since = null;
              changed = true;
            }
          }
          if (!r.http && !changed) failures++;
          if (spare !== null || changed) {
            if (r.ip && ip === null) ip = r.t;
            if (r.dns && dns === null) dns = r.t;
          }
          decisions.push([
            r.t,
            spare === null ? "основной" : "резерв",
            r.dns,
            r.http,
          ]);
        }
        return {
          "Ожидание, с": hold,
          "Завершённые эпизоды, с": episodes,
          "Открытый с": spare,
          Возвраты: returns,
          "Срывы до возврата": relapses,
          "HTTP-сбои без переключения": failures,
          "Первый IP": ip,
          "Первый DNS": dns,
          "Время, решение, DNS, HTTP": decisions,
        };
      });
    },
  );

  add(
    "cell",
    "Модем и сеть",
    "Укажите условные метки профиля и модема (device), без PIN и IMEI. Автоввод исключён. После отказа отметьте pinRejected до ручной проверки. Сигнал сравнивается внутри одной соты и полосы.",
    {
      profile: "sim1",
      device: "modemA",
      remaining: 2,
      simReady: false,
      attempts: 3,
      pinRejected: true,
      roaming: null,
      registered: true,
      session: false,
      error: "APN",
      driver: "cdc_mbim",
      modes: ["MBIM", "QMI"],
      ports: [{ port: "usb2", profile: "sim1", device: "modemA" }],
      samples: [
        { t: 0, cell: "1", band: 3, tech: "4G", rsrp: -93, sinr: 12, load: 2 },
        { t: 10, cell: "1", band: 3, tech: "4G", rsrp: -115, sinr: 1, load: 9 },
      ],
    },
    (d) => {
      const ports = list(d.ports, 0),
        key = name(d.profile),
        matches = ports.filter(p => name(p.profile) === key && d.device && p.device === name(d.device)),
        port = matches.length === 1 && name(matches[0].port),
        bound = port && ports.filter(p => name(p.port) === port || p.device === d.device).length === 1,
        left = d.remaining == null ? null : count(d.remaining,0,10),
        blocked = bool(d.pinRejected) || d.error === "PIN" || left === 0,
        attempts = count(d.attempts),
        changes = [];
      check(!("pin" in d || "imei" in d));
      check(!d.session || d.registered, "Сеанс без регистрации");
      const rows = ordered(d.samples);
      rows.forEach((r, i) => {
        num(r.rsrp, -160, 0);
        num(r.sinr, -50, 80);
        num(r.load);
        count(r.band);
        name(r.cell);
        name(r.tech);
        if (i && r.tech !== rows[i - 1].tech) changes.push([r.t, r.tech]);
      });
      return {
        Этап: !bool(d.registered)
          ? "ожидание регистрации"
          : bool(d.session)
            ? "передача данных"
            : "зарегистрирована без сеанса",
        Сеть:
          d.roaming === null
            ? "роуминг неизвестен"
            : bool(d.roaming)
              ? "роуминг · проверьте стоимость"
              : "домашняя",
        Подсказка:
          new Map([
            ["APN", "Сверьте профиль подключения"],
            ["SIM", "Проверьте установку SIM"],
            ["PIN", "Запросите ввод у владельца"],
          ]).get(d.error) || "Нет известной ошибки",
        Порт: bound ? port : "нет однозначного совпадения",
        "Попыток SIM": left,
        "Повтор связи": !!bound && !blocked && attempts<3 && d.simReady===true && !d.session,
        Восстановление: left === 0 ? "PIN исчерпан · обратитесь к оператору"
          : blocked ? "остановлено · PIN проверяет владелец"
          : !bound ? "сверьте модем"
          : attempts >= 3
            ? "остановлено после трёх отказов"
            : d.simReady!==true ? "проверьте SIM"
            : d.session ? "сеанс уже открыт"
            : "допустима попытка",
        Драйвер: name(d.driver),
        Режимы: list(d.modes).filter((s) =>
          ["QMI", "MBIM", "ECM", "NCM"].includes(s),
        ),
        "Смена технологии": changes,
        "Сота, диапазон · время, RSRP, SINR, нагрузка": group(
          rows,
          (r) => r.cell + "/" + r.band,
        ).map(([k, g]) => [k, g.map((r) => [r.t, r.rsrp, r.sinr, r.load])]),
      };
    },
  );
  function ipv6(text) {
    check(
      /^[\da-f:]+$/i.test(name(text)) && text.includes(":"),
      "Нужен адрес IPv6",
    );
    const host = new URL("http://[" + text + "]/").hostname.slice(1, -1);
    const halves = host.split("::"),
      left = halves[0] ? halves[0].split(":") : [],
      right = halves[1] ? halves[1].split(":") : [];
    const words = [
      ...left,
      ...Array(8 - left.length - right.length).fill("0"),
      ...right,
    ];
    return {
      host,
      bits: words
        .map((x) => parseInt(x, 16).toString(2).padStart(16, "0"))
        .join(""),
    };
  }
  add(
    "ipv6",
    "Префиксы и маршруты IPv6",
    "Укажите делегированную сеть и адреса зон /64. Время в секундах, ожидание IPv4 в миллисекундах. Метки id объединяют только подтверждённые устройства. Проверка сравнивает модель допуска с результатами ваших проб.",
    {
      delegated: "2001:db8:11::/56",
      zones: [
        {
          port: "lan",
          net: "2001:db8:11:1::",
          gateway: "fe80::1",
          ra: ["fe80::1"],
        },
        {
          port: "guest",
          net: "2001:db8:11:2::",
          gateway: "fe80::1",
          ra: ["fe80::1", "fe80::2"],
        },
      ],
      now: 100,
      dns64: true,
      nat64: false,
      clients: [
        {
          id: "phone",
          ip: "2001:db8:11:2::1",
          preferred: 60,
          valid: 140,
          allowed: false,
          expires: 90,
          v4: false,
          v6: true,
          start6: 10,
          success4: 330,
        },
      ],
    },
    (d) => {
      const [addr, len, ...tail] = name(d.delegated).split("/");
      check(!tail.length && /^(0|[1-9]\d?)$/.test(len));
      const prefix = ipv6(addr).bits.slice(0, count(+len, 0, 64)),
        nets = new Set(),
        issues = [],
        zones = [];
      for (const z of list(d.zones)) {
        const bits = ipv6(z.net).bits.slice(0, 64);
        if (!bits.startsWith(prefix))
          issues.push("Вне делегирования · " + name(z.port));
        if (nets.has(bits)) issues.push("Конфликт /64 · " + name(z.port));
        nets.add(bits);
        const gw = ipv6(z.gateway).host;
        const extra = unique(list(z.ra, 0).map((x) => ipv6(x).host)).filter(
          (x) => x !== gw,
        );
        zones.push([name(z.port), gw + "%" + z.port, extra]);
      }
      if (d.zones.length > 2 ** (64 - prefix.length))
        issues.push("Недостаточно подсетей /64");
      const clients = list(d.clients, 0).map((c, i) => {
        const { host } = ipv6(c.ip);
        check(num(c.valid) >= num(c.preferred));
        num(d.now);
        const active = bool(c.allowed) && num(c.expires) > d.now;
        return {
          id: c.id === null ? "Без привязки №" + (i + 1) : name(c.id),
          host,
          Состояние:
            c.valid <= d.now
              ? "истёк"
              : c.preferred <= d.now
                ? "устарел"
                : "предпочтительный",
          "Неожиданный допуск": [4, 6].filter(
            (f) => bool(c["v" + f]) && !active,
          ),
          "Переход на IPv4, мс":
            c.success4 === null
              ? null
              : num(c.success4, num(c.start6)) - c.start6,
        };
      });
      return {
        Конфликты: issues,
        "Порт, шлюз и посторонние RA": zones,
        "Синтез DNS64": bool(d.dns64),
        "Соединение NAT64": bool(d.nat64),
        Устройства: group(clients, (c) => c.id),
      };
    },
  );

  add(
    "dns",
    "Разбор ответа DNS",
    "Вставьте ответы для одного имени. home.arpa всегда внутренний. Время и TTL в секундах. reference — независимые часы, periods — полученные сроки DNSSEC. Проверяется только время.",
    {
      query: "www.example.org",
      local: ["office.test"],
      now: 90,
      clockOK: true,
      reference: 90,
      oldList: ["example.org"],
      newList: [],
      listName: "семейный",
      answers: [
        {
          server: "дом",
          internal: true,
          q: "www.example.org",
          status: "OK",
          value: "192.0.2.1",
          periods: [[50, 190]],
          ttl: 300,
          at: 60,
          first: 23,
          cached: 1,
          chain: ["cdn.example.org"],
        },
        {
          server: "внешний",
          internal: false,
          q: "www.example.org",
          status: "NXDOMAIN",
          value: null,
          ttl: 60,
          at: 60,
          first: 47,
          cached: 3,
          chain: [],
        },
      ],
    },
    (d) => {
      function domain(s) {
        const h = name(s).toLowerCase().replace(/\.$/, "");
        check(
          h
            .split(".")
            .every((l) => /^[a-z0-9](?:[-a-z0-9]{0,61}[a-z0-9])?$/.test(l)),
          "Укажите имя DNS в ASCII",
        );
        return h;
      }
      const q = domain(d.query),
        matches = (h) => q === h || q.endsWith("." + h);
      const priv = ["home.arpa", ...list(d.local, 0).map(domain)].some(matches);
      const active = (
        list(d.newList, 0).length ? d.newList : list(d.oldList, 0)
      ).map(domain);
      const rule = active.find(matches);
      const time = count(d.now,0,1e12),
        ref = d.reference==="viewer" ? Math.floor(Date.now()/1000)
          : d.reference == null ? null : count(d.reference,0,1e12),
        skew = ref == null ? null : time-ref;
      let sync = (d.clockOK!==undefined && !bool(d.clockOK)) || (ref!=null && Math.abs(skew)>300);
      const answers = list(d.answers)
        .filter((r) => !priv || bool(r.internal))
        .map((r) => {
          check(domain(r.q) === q, "Разные имена в сравнении");
          const status = new Map([
            ["NXDOMAIN", "имя отсутствует"],
            ["NODATA", "нет записи этого типа"],
            ["SERVFAIL", "сбой сервера"],
            ["OK", "ответ получен"],
          ]).get(r.status);
          check(status, "Неизвестный код ответа DNS");
          const chain = [q];
          let loop = null;
          for (const entry of list(r.chain, 0, 64)) {
            const n = domain(entry);
            if (chain.includes(n)) {
              loop = n;
              break;
            }
            chain.push(n);
          }
          const elapsed = time-num(r.at), duration = num(r.ttl);
          if(elapsed<0)sync=true;
          const ttl = elapsed<0 ? null : Math.max(0,duration-elapsed);
          return {
            Сервер: name(r.server),
            "Сроки DNSSEC": list(r.periods ?? [],0,64).map(pair => {
              const [a,b]=list(pair,2,2);
              count(a,0,1e12);
              count(b,a+1,1e12);
              const at=t=>t<a?"рано":t>b?"истёк":"в срок";
              if(ref!=null && at(time)!==at(ref))sync=true;
              return {Часы:at(time),Эталон:ref==null?null:at(ref)};
            }),
            Результат: status,
            Значение: r.value,
            "TTL осталось": ttl,
            "Отрицательный кэш":
              ttl > 0 && ["NXDOMAIN", "NODATA"].includes(r.status),
            Цепочка: chain,
            Цикл: loop,
            "Выигрыш кэша, мс": num(r.first) - num(r.cached),
          };
        });
      return {
        Режим: priv ? "только внутренний DNS" : "сравнение",
        "Сдвиг, с": skew,
        "Эталон, с": ref,
        Сначала: sync ? "синхронизируйте часы" : ref==null?"уточните время":"сверьте ответы",
        Блокировка: rule ? [name(d.listName), rule] : null,
        "Источник списка": d.newList.length ? "новый" : "предыдущий",
        Ответы: answers,
      };
    },
  );

  add(
    "vlan",
    "Путь VLAN и PoE",
    "Порты расположены по пути пакета. В матрице укажите VLAN без тега (untag), с тегом (tag), допустимый Ethernet-кадр с FCS и мощность в ваттах. Оба маршрута проверяются до изменения конфигурации.",
    {
      vlan: 20,
      admin: 10,
      budget: 30,
      payload: 1500,
      ports: [
        {
          id: "eth1",
          label: "Шкаф 1",
          tag: [10, 20],
          untag: [],
          frame: 1522,
          watts: 10,
          up: true,
        },
        {
          id: "lan2",
          label: "Розетка 2",
          tag: [10],
          untag: [20],
          frame: 1518,
          watts: 22,
          up: true,
        },
      ],
      networks: [
        { id: 10, role: "ПК", gw: "192.168.1.1", services: ["печать"] },
        { id: 20, role: "ТВ", gw: "192.168.2.1", services: ["IPTV"] },
      ],
      move: [10, 20],
    },
    (d) => {
      const vid = (n) => count(n, 1, 4094),
        matrix = [],
        issues = [],
        watts = [];
      const nets = new Map(
        list(d.networks).map((n) => [
          vid(n.id),
          [name(n.role), name(n.gw), list(n.services, 0).map(name)],
        ]),
      );
      check(
        nets.size === d.networks.length &&
          nets.has(vid(d.vlan)) &&
          nets.has(vid(d.admin)),
      );
      let admin = true;
      for (const p of list(d.ports)) {
        const tag = list(p.tag, 0).map(vid),
          untag = list(p.untag, 0).map(vid);
        check(untag.length <= 1, "Конфликт PVID · " + name(p.label));
        check(
          unique([...tag, ...untag]).length === tag.length + untag.length,
          "Повтор VLAN",
        );
        const carries = (v) =>
          bool(p.up) && (tag.includes(v) || untag.includes(v));
        if (!carries(d.vlan)) issues.push("Разрыв пути · " + name(p.label));
        if (!carries(d.admin)) admin = false;
        if (
          count(p.frame) <
          count(d.payload, 1) + 18 + (tag.includes(d.vlan) ? 4 : 0)
        )
          issues.push("Малый размер кадра · " + name(p.label));
        matrix.push([
          name(p.label),
          name(p.id),
          p.up ? "линк" : "отключён",
          tag,
          untag,
        ]);
        watts.push(num(p.watts));
      }
      if (!admin) issues.push("Нет пути к панели");
      if (sum(watts) > num(d.budget)) issues.push("Недостаточно мощности PoE");
      return {
        "Порт, Linux, состояние, с тегом, без тега": matrix,
        "До и после переноса": list(d.move, 2, 2).map((v) => {
          check(nets.has(vid(v)));
          return nets.get(v);
        }),
        "Запас PoE, Вт": round(d.budget - sum(watts)),
        Замечания: issues,
        "Путь годен": !issues.length,
      };
    },
  );
  add(
    "cable",
    "Кабель и согласование",
    "По одному замеру на порт. bytes и crc задаются парами до и после. Для недоступного счётчика используйте null. В events укажите секунды изменения линка, в pair длину и результат измерения.",
    {
      ports: [
        {
          port: "A1",
          duplex: "half",
          mbps: 100,
          bytes: [0, 1000000],
          crc: [0, 3],
          drops: 2,
          overruns: 0,
          events: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
          pair: ["1–2", 12, "обрыв"],
          lacp: "a",
        },
        {
          port: "A2",
          duplex: "full",
          mbps: 1000,
          bytes: [1, 1],
          crc: null,
          drops: 0,
          overruns: 0,
          events: [],
          pair: null,
          lacp: "a",
        },
      ],
    },
    (d) => {
      const delta = (pair) => {
        if (pair === null) return null;
        list(pair, 2, 2);
        return (
          count(
            pair[1],
            count(pair[0], 0, Number.MAX_SAFE_INTEGER),
            Number.MAX_SAFE_INTEGER,
          ) - pair[0]
        );
      };
      const rows = list(d.ports).map((p) => {
        const bytes = delta(p.bytes),
          crc = delta(p.crc),
          bursts = [];
        check(["full", "half", "unknown"].includes(p.duplex));
        num(p.mbps);
        for (const t of list(p.events, 0)) {
          const last = bursts.at(-1);
          if (!last || num(t, last.end) - last.end > 10)
            bursts.push({ start: num(t), end: t, count: 1 });
          else {
            last.end = t;
            last.count++;
          }
        }
        return {
          Розетка: name(p.port),
          Дуплекс: p.duplex,
          Скорость: p.mbps,
          CRC: crc ?? "— нет счётчика",
          "CRC на ГБ":
            bytes && crc !== null ? round((crc * 1e9) / bytes) : "не проверено",
          Потери: count(p.drops),
          Переполнения: count(p.overruns),
          "Серии событий": bursts,
          Пара: p.pair,
        };
      });
      return {
        Измерения: rows,
        "Несовместимые LACP": group(
          d.ports.filter((p) => p.lacp),
          (p) => name(p.lacp),
        )
          .filter(
            ([, g]) =>
              unique(g.map((p) => p.mbps)).length > 1 ||
              g.some((p) => p.duplex !== "full"),
          )
          .map(([id]) => id),
      };
    },
  );
  add(
    "apps",
    "Доступность приложений",
    "Введите код, признак ожидаемого ответа и задержки DNS, TCP и первого байта в мс. Контрольный узел обозначьте control. В список пакетов запишите успешно доставленные размеры в байтах. Адреса страниц для отчёта не нужны.",
    {
      run: 2,
      clockOK: false,
      tests: [
        {
          run: 2,
          service: "control",
          code: 200,
          expected: 204,
          matched: false,
          tls: true,
          ms: [10, 40, 550],
          packets: [64, 1200],
        },
        {
          run: 2,
          service: "mail",
          code: 503,
          expected: 200,
          matched: false,
          tls: true,
          ms: [10, 30, 50],
          packets: [64],
        },
      ],
    },
    (d) => {
      const tests = list(d.tests)
        .filter((x) => count(x.run) === count(d.run))
        .map((x) => {
          check(
            ["mail", "video", "cloud", "control", "local"].includes(x.service),
          );
          const ok =
            count(x.code, 0, 599) === count(x.expected, 100, 599) &&
            bool(x.matched) &&
            bool(x.tls);
          const times = list(x.ms, 3, 3).map((t) =>
              t === null ? null : num(t),
            ),
            worst = Math.max(...times.filter((t) => t !== null));
          return {
            Служба: x.service,
            Доступна: ok,
            Код: x.code,
            "DNS, TCP, ответ": times,
            "Дольше всего":
              ["DNS", "TCP", "первый байт"][times.indexOf(worst)] ??
              "нет данных",
            "Проверить часы": !x.tls && !bool(d.clockOK),
            "Максимум доставлено": list(x.packets, 0).length
              ? Math.max(...x.packets.map((t) => count(t, 1, 65535)))
              : null,
          };
        });
      const control = tests.filter((x) => x["Служба"] === "control");
      return {
        Измерения: tests,
        "Контроль интернета": control.length
          ? control.some((x) => x["Доступна"])
            ? "доступен"
            : "не подтверждён"
          : "нет данных",
        "Отклонены старые результаты": d.tests.length - tests.length,
      };
    },
  );

  add(
    "call",
    "Голос и видео",
    "Каждый элемент in и out — задержка пакета в мс, null означает потерю. Интервал отправки, цель непрерывности и буферы в мс. Для одновременных звонков задайте скорость в кбит/с. Метки содержат секунду и тип нарушения.",
    {
      interval: 20,
      goal: 80,
      buffers: [20, 100],
      kbps: [1000, 256],
      perCall: [96, 96],
      marks: [[2, "звук"]],
      streams: [
        {
          protocol: "UDP",
          in: [5, 5, 5, 5, 5, 5, 5],
          out: [10, null, null, null, null, null, 52],
        },
        { protocol: "TCP", in: [5, 10, 5], out: [10, 15, 10] },
      ],
    },
    (d) => {
      const interval = num(d.interval, 0.01),
        goal = num(d.goal),
        buffers = list(d.buffers, 1, 20);
      function direction(samples) {
        const delay = list(samples, 1, 15000),
          seen = [],
          gaps = [],
          minutes = [];
        let last = null,
          gap = 0,
          jitter = 0,
          pairs = 0;
        for (const [i, t] of delay.entries()) {
          const k = Math.floor((i * interval) / 60000);
          let m = minutes.at(-1);
          if (m?.index !== k) {
            m = { index: k, lost: 0, n: 0 };
            minutes.push(m);
          }
          m.n++;
          if (t === null) {
            gap++;
            m.lost++;
            last = null;
            continue;
          }
          if (gap) gaps.push([i - gap, gap]);
          gap = 0;
          if (last !== null) {
            jitter += Math.abs(t - last);
            pairs++;
          }
          seen.push(num(t));
          last = t;
        }
        if (gap) gaps.push([delay.length - gap, gap]);
        const max = Math.max(0, ...gaps.map((x) => x[1])) * interval;
        seen.sort((a, b) => a - b);
        const mid = seen.length >> 1;
        return {
          "Потери, %": round(100 * (1 - seen.length / delay.length)),
          Медиана: seen.length
            ? (seen[mid] + seen[(seen.length - 1) >> 1]) / 2
            : null,
          "Средний джиттер": pairs ? round(jitter / pairs) : null,
          "Паузы · пакет и длина": gaps,
          "Макс. пауза, мс": max,
          "Цель нарушена": max > goal,
          "Буфер, мс и доля опоздавших среди полученных": buffers.map((t) => [
            num(t),
            seen.length
              ? round(seen.filter((v) => v > t).length / seen.length)
              : null,
          ]),
          "Худшая минута по доле потерь": minutes.sort(
            (a, b) => b.lost / b.n - a.lost / a.n,
          )[0],
        };
      }
      const slots = list(d.kbps, 2, 2).map((v, i) =>
        Math.floor(num(v) / num(d.perCall[i], 1)),
      );
      return {
        Звонков: Math.min(...slots),
        Ограничение:
          slots[0] === slots[1]
            ? "оба"
            : slots[0] < slots[1]
              ? "приём"
              : "отдача",
        Метки: list(d.marks, 0).map(([s, type]) => {
          check(["звук", "видео", "обрыв"].includes(type));
          return [num(s), type];
        }),
        Потоки: list(d.streams, 1, 8).map((s) => {
          check(["TCP", "UDP"].includes(s.protocol));
          return {
            Протокол: s.protocol,
            Приём: direction(s.in),
            Отдача: direction(s.out),
          };
        }),
      };
    },
  );

  add(
    "wifi",
    "Переходы Wi-Fi",
    "Только отмеченные владельцем точки. Поле id — подтверждённая метка телефона. Для оценки паузы отмечайте доставку пакетов и время в мс. Введите скорость клиента и транзитного соединения в Мбит/с.",
    {
      points: ["A", "B"],
      capabilities: ["k", "v"],
      mesh: 45,
      client: 140,
      cable: 1000,
      threshold: 8,
      hold: 3000,
      samples: [
        {
          id: "1",
          ap: "A",
          t: 0,
          ok: true,
          signal: -76,
          best: -58,
          zone: "холл",
        },
        {
          id: "1",
          ap: "A",
          t: 4000,
          ok: false,
          signal: -80,
          best: -61,
          zone: "холл",
        },
        {
          id: "1",
          ap: "B",
          t: 4500,
          ok: true,
          signal: -58,
          best: -58,
          zone: "холл",
        },
      ],
    },
    (d) => {
      const points = new Set(list(d.points).map(name));
      const rows = list(d.samples).filter((x) => points.has(x.ap));
      const clients = group(rows, (x) => name(x.id)).map(([id, visits]) => {
        const events = [],
          slow = new Set(),
          flaps = [];
        let start = null,
          last = null,
          series = 0;
        for (const r of visits) {
          name(r.zone);
          num(r.t);
          if (last) check(r.t >= last.t);
          if (
            num(r.best, -150, 0) - num(r.signal, -150, 0) >= num(d.threshold) &&
            r.signal < -70
          ) {
            if (!start || start.ap !== r.ap) start = r;
            if (r.t - start.t >= num(d.hold)) slow.add(r.zone);
          } else start = null;
          if (!bool(r.ok)) continue;
          if (last && last.ap !== r.ap) {
            events.push([last.ap, r.ap, last.t, r.t, r.t - last.t]);
            if (last.zone === r.zone && r.t - last.t < 30000) series++;
            else series = 0;
            if (series === 6) flaps.push(r.zone);
          }
          last = r;
        }
        return {
          id,
          "Переходы · от, до, начало, конец, верхняя граница паузы": events,
          "Устойчиво слабый сигнал": [...slow],
          "Серии частых переходов": flaps,
          Путь: visits.map((r) => [r.zone, r.signal, r.ok]),
        };
      });
      return {
        Телефонов: clients.length,
        Клиенты: clients,
        "Поддержка k, v, r": ["k", "v", "r"].map((k) => [
          k,
          list(d.capabilities, 0).includes(k),
        ]),
        "Лимит Mesh": Math.min(num(d.mesh), num(d.client)),
        "Лимит с кабелем": Math.min(num(d.cable), d.client),
        "Узкое место": d.mesh < d.client ? "между точками" : "клиент",
      };
    },
  );

  add(
    "iot",
    "Доставка датчиков",
    "Сравнение журнала отправки и подтверждений. Время в секундах от начала прогона. Тестовые метки сообщений уникальны для датчика. Поле received содержит времена всех полученных копий. Разрешения при перезапуске проверьте на фактическом стенде.",
    {
      run: "lesson1",
      allowed: ["t1"],
      clients: ["t1", "t2"],
      now: 180,
      stale: 60,
      certLeftDays: 6,
      connections: [
        { id: "t1", t: 0 },
        { id: "t1", t: 3 },
      ],
      sleep: [],
      messages: [
        {
          id: "t1",
          seq: 1,
          qos: 1,
          sent: 2,
          received: [105, 110],
          value: 23,
          unit: "°C",
          format: "JSON",
          bytes: 32,
          interval: 15,
        },
        {
          id: "t1",
          seq: 2,
          qos: 1,
          sent: 45,
          received: [],
          value: 24,
          unit: "°C",
          format: "JSON",
          bytes: 32,
          interval: 15,
        },
      ],
    },
    (d) => {
      const now = num(d.now),
        messages = list(d.messages),
        seen = new Set(),
        connected = new Set(),
        replaced = [];
      for (const m of messages) {
        const id = JSON.stringify([name(m.id), count(m.seq)]);
        check(!seen.has(id), "Повтор отправки");
        seen.add(id);
        count(m.qos, 0, 2);
        num(m.sent, 0, now);
        list(m.received, 0).forEach((t) => num(t, m.sent, now));
        name(m.unit);
        name(m.format);
        num(m.value, -1e9);
      }
      for (const r of list(d.connections, 0)) {
        num(r.t, 0, now);
        if (connected.has(name(r.id))) replaced.push([r.t, r.id]);
        connected.add(r.id);
      }
      const clients = unique(list(d.clients).map(name)),
        allowed = unique(list(d.allowed, 0).map(name));
      check(
        allowed.every((x) => clients.includes(x)) &&
          messages.every((m) => clients.includes(m.id)),
      );
      const trace = {
        run: name(d.run),
        clients,
        allowed,
        events: messages.map(
          ({
            id,
            seq,
            sent,
            received,
            value,
            unit,
            bytes,
            interval,
            qos,
            format,
          }) => ({
            id,
            seq,
            sent,
            received,
            value,
            unit,
            bytes,
            interval,
            qos,
            format,
          }),
        ),
      };
      return {
        trace,
        "Сертификат истекает": num(d.certLeftDays, -1e5) <= 14,
        "Повторные сессии": replaced,
        "Подключились за минуту": unique(
          d.connections.filter((r) => r.t < 60).map((r) => r.id),
        ).length,
        "По QoS": group(messages, (m) => m.qos).map(([q, g]) => ({
          q,
          Доставлено: g.filter((m) => m.received.length).length,
          Всего: g.length,
          Доля: round(g.filter((m) => m.received.length).length / g.length),
          Копии: sum(g.map((m) => Math.max(0, m.received.length - 1))),
        })),
        Датчики: group(messages, (m) => m.id).map(([id, g]) => {
          const latest = g
            .filter((m) => m.received.length)
            .sort((a, b) => b.sent - a.sent)[0];
          const sleep = list(d.sleep, 0).some(
            ([key, a, b]) => key === id && num(a) <= now && now < num(b, a),
          );
          const r = g.slice().sort((a, b) => b.sent - a.sent)[0];
          return {
            id,
            "Байт в час": round((3600 * num(r.bytes)) / num(r.interval, 0.001)),
            Последнее: latest
              ? [latest.sent, latest.value, latest.unit, latest.format]
              : null,
            Возраст: latest ? now - latest.sent : null,
            Состояние: sleep
              ? "плановый сон"
              : !latest || now - latest.sent > num(d.stale)
                ? "устарело"
                : "актуально",
          };
        }),
      };
    },
  );

  add(
    "power",
    "Автономность",
    "Укажите ёмкость в Вт·ч и долю полезной энергии. В профиле перечислите мощности устройств в ваттах. События упорядочены по времени в секундах. Питание устройств не переключается.",
    {
      wh: 80,
      efficiency: 0.85,
      age: 30,
      ttl: 60,
      modes: [
        { mode: "покой", watts: [8, 4, 2] },
        { mode: "нагрузка", watts: [13, 4, 5] },
      ],
      events: [
        { t: 0, battery: true, wan: false },
        { t: 90, battery: true, wan: true },
      ],
      ready: [true, true, false],
      battery: 10,
      min: 15,
      enabled: ["гостевая сеть", "модем"],
      optional: ["гостевая сеть", "экспорт"],
      runs: [
        { watts: 20, minutes: 220 },
        { watts: 20, minutes: 198 },
      ],
      lastDay: "2026-11-04",
      repeatDays: 90,
    },
    (d) => {
      const stale = num(d.age) > num(d.ttl),
        modes = list(d.modes).map((x) => {
          const w = sum(list(x.watts).map((n) => num(n)));
          check(w > 0);
          return [
            name(x.mode),
            round(w),
            stale
              ? null
              : round((60 * num(d.wh) * num(d.efficiency, 0.01, 1)) / w),
          ];
        });
      const pauses = [],
        events = ordered(d.events);
      for (const [i, x] of events.entries())
        if (bool(x.battery) && !bool(x.wan))
          pauses.push([x.t, events[i + 1]?.t ?? null]);
      const index = list(d.ready, 3, 3).map(bool).indexOf(false);
      const date = Date.parse(d.lastDay);
      check(
        Number.isFinite(date) &&
          new Date(date).toISOString().slice(0, 10) === d.lastDay,
      );
      return {
        "Профиль, Вт, минут": modes,
        "Давность, с": d.age,
        "Без WAN на батарее": pauses,
        "Можно приостановить и вернуть": list(d.enabled, 0).filter((x) =>
          list(d.optional, 0).includes(name(x)),
        ),
        Запуск:
          num(d.battery, 0, 100) < num(d.min, 0, 100)
            ? "ждать заряда"
            : "достаточно заряда",
        "Первый сбой": ["оптика", "WAN", "службы"][index] ?? "готово",
        "Сравнение с первым тестом, Вт и разница в минутах": group(
          list(d.runs),
          (r) => num(r.watts),
        ).map(([w, g]) => [w, g.map((x) => num(x.minutes) - g[0].minutes)]),
        "Следующий тест": new Date(date + 864e5 * count(d.repeatDays, 1, 3650))
          .toISOString()
          .slice(0, 10),
      };
    },
  );
  add(
    "traffic",
    "Профиль нагрузки",
    "Укажите только физические линии в physical. Периоды задаются без перекрытий для каждой линии, в секундах Unix. Пояс фиксирован в минутах от UTC. Карта суммирует байты по часу начала записи, ноль отличается от пропуска. В complete укажите даты полных суток.",
    {
      physical: ["wan"],
      offset: 180,
      threshold: 800,
      limit: 1000000,
      periodEnd: "2027-01-11",
      asOf: "2027-01-03",
      complete: ["2027-01-01", "2027-01-02"],
      samples: [
        { link: "wan", t: 1798761600, bytes: 1000, seconds: 1 },
        { link: "wan", t: 1798761601, bytes: 900, seconds: 9 },
        { link: "wan", t: 1798848000, bytes: 100, seconds: 1 },
        { link: "vpn", t: 1798848000, bytes: 1000, seconds: 1 },
      ],
    },
    (d) => {
      const lines = new Set(list(d.physical).map(name)),
        offset = count(d.offset, -720, 840) * 60;
      const values = list(d.samples).filter((r) => lines.has(r.link));
      const map = Array.from({ length: 7 }, () => Array(24).fill(null)),
        total = new Map(),
        spikes = [];
      const spans = group(values, (r) => r.link).map(([link, g]) => {
        let seconds = 0,
          bytes = 0,
          high = 0,
          end = -1;
        for (const r of ordered(g)) {
          check(r.t >= end, "Перекрытие замеров");
          end = r.t + num(r.seconds, 0.001);
          const at = new Date(1000 * (r.t + offset)),
            key = at.toISOString().slice(0, 10),
            i = (at.getUTCDay() + 6) % 7,
            h = at.getUTCHours();
          total.set(key, (total.get(key) || 0) + num(r.bytes));
          map[i][h] = (map[i][h] ?? 0) + r.bytes;
          bytes += r.bytes;
          seconds += r.seconds;
          if ((8 * r.bytes) / r.seconds > num(d.threshold)) {
            high += r.seconds;
            spikes.push([link, r.t, r.bytes, r.seconds]);
          }
        }
        return [link, bytes, round((8 * bytes) / seconds), high];
      });
      const days = unique(list(d.complete, 0)).map((key) => {
        check(total.has(key) && key < d.asOf, "Проверьте завершённые даты");
        return [key, total.get(key)];
      });
      const left = Math.max(0, num(d.limit) - sum([...total.values()]));
      const until = NetworkPlan.date(d.periodEnd) - NetworkPlan.date(d.asOf);
      check(until >= 0);
      const rates = days.map((row) => row[1]);
      return {
        "Линия, байт, среднее бит/с, секунд выше порога": spans,
        Карта: map,
        "Пики без удаления замеров": spikes,
        "Будни и выходные · полные дни": group(days, ([k]) =>
          [0, 6].includes(new Date(k).getUTCDay()) ? "Выходные" : "Будни",
        ),
        Обновление: d.periodEnd,
        "Дней до обновления": until,
        "Сценарии · дней до исчерпания, запас после даты обновления":
          rates.length
            ? [Math.max(...rates), Math.min(...rates)].map((x) =>
                x ? [round(left / x), round(left / x - until)] : null,
              )
            : [],
      };
    },
  );
  add(
    "building",
    "Этажи и помещения",
    "Для трассы укажите расстояния в единицах плана, масштаб в метрах и запас в процентах. При смене геометрии заново откалибруйте план. Отметки розеток и проверок не меняют измеренные уровни сигнала.",
    {
      scale: 0.2,
      reserve: 10,
      geometry: [720, 480],
      calibrated: [720, 480],
      route: [10, 30, 10],
      rooms: [
        {
          site: "А",
          floor: 1,
          room: "12",
          ap: "A",
          band: "5 ГГц",
          wall: "бетон",
          signal: -75,
          goal: -70,
          seats: 10,
          busy: [4, 8, 5],
          sockets: ["1", "2"],
          tested: ["1"],
          checks: ["радио", "кабель"],
        },
        {
          site: "А",
          floor: 2,
          room: "12",
          ap: "B",
          band: "2 ГГц",
          wall: "гипс",
          signal: -62,
          goal: -67,
          seats: 8,
          busy: [7, 5, 4],
          sockets: ["1"],
          tested: ["1"],
          checks: ["радио", "кабель", "резерв"],
        },
      ],
    },
    (d) => {
      const aspect = (a) => num(list(a, 2, 2)[0], 1) / num(a[1], 1);
      check(
        aspect(d.geometry) === aspect(d.calibrated),
        "Требуется новая калибровка",
      );
      const ids = new Set();
      const rooms = list(d.rooms).map((r) => {
        const id = [name(r.site), count(r.floor, -30, 200), name(r.room)];
        const key = JSON.stringify(id);
        check(!ids.has(key), "Повтор помещения");
        ids.add(key);
        const pending = unique(list(r.sockets, 0).map(name)).filter(
          (x) => !list(r.tested, 0).includes(x),
        );
        const peak = Math.max(...list(r.busy).map((x) => count(x)));
        const checks = ["кабель", "радио", "резерв"].filter(
          (x) => !list(r.checks, 0).includes(x),
        );
        const below = num(r.signal, -150, 0) < num(r.goal, -150, 0);
        return {
          id,
          Точка: name(r.ap),
          Стена: name(r.wall),
          Сигнал: r.signal,
          Полоса: name(r.band),
          "Ниже цели": below,
          "Пиковый час и занятость": [
            r.busy.indexOf(peak),
            round(peak / count(r.seats, 1)),
          ],
          Розетки: pending,
          "Осталось проверить": checks,
          Готово: !below && !pending.length && !checks.length,
        };
      });
      return {
        "Кабель, м": round(
          sum(list(d.route).map((x) => num(x))) *
            num(d.scale, 0.00001) *
            (1 + num(d.reserve, 0, 100) / 100),
        ),
        Помещения: rooms,
        Площадки: group(rooms, (r) => r.id[0]).map(([k, g]) => [
          k,
          unique(g.map((r) => r["Полоса"])),
          g.filter((r) => r["Ниже цели"]).map((r) => r.id),
        ]),
      };
    },
  );
  add(
    "stock",
    "Сравнение портов BE7000",
    "Два последовательных снимка портов. Для неизвестной разрядности или при перезапуске используйте null. Укажите достоверно известный переход через ноль с помощью wrap. Диапазон нагрузки задаётся на одно ядро.",
    {
      cores: 4,
      load: 2,
      normal: [0, 0.7],
      seconds: 5,
      before: [
        { port: "wan", bytes: 4294967290 },
        { port: "usb", bytes: 0 },
      ],
      after: [{ port: "wan", bytes: 10, bits: 32, wrap: true }],
    },
    (d) => {
      const ports = list(d.after, 0),
        rows = list(d.before).map((x) => {
          const y = ports.find((r) => r.port === name(x.port));
          if (!y) return [x.port, "исчез"];
          const v = count(y.bytes, 0, Number.MAX_SAFE_INTEGER),
            u = count(x.bytes, 0, Number.MAX_SAFE_INTEGER);
          if (![32, 64].includes(y.bits)) return [x.port, null];
          if (y.bits === 32) check(Math.max(u, v) < 2 ** 32);
          const delta =
            v >= u
              ? v - u
              : y.bits === 32 && y.wrap === true
                ? 2 ** 32 - u + v
                : null;
          return [
            x.port,
            delta === null ? null : round((delta * 8) / num(d.seconds, 0.001)),
          ];
        });
      const ratio = num(d.load) / count(d.cores, 1);
      return {
        "Нагрузка на ядро": round(ratio),
        "В норме":
          ratio >= num(d.normal[0]) && ratio <= num(d.normal[1], d.normal[0]),
        "Порт и бит/с": rows,
      };
    },
  );
  add(
    "hotel",
    "Бронирования Travel",
    "Вставьте выгрузку Mango Travel в plans. Добавляйте редакции и отмены в тот же массив, включая ранее обработанные. Теперь и все сроки указаны в секундах Unix. Сценарий показывает план и не выдаёт пароль. Буфер уборки в секундах.",
    {
      now: 1893492000,
      cleanup: 1800,
      plans: [
        {
          schema: "hotel-plan-1",
          changes: [
            {
              code: "R1",
              revision: 1,
              room: "A",
              cancelled: false,
              start: 1893488400,
              end: 1893574800,
              guests: 4,
              limit: 2,
            },
          ],
        },
      ],
    },
    (d) => {
      const latest = new Map(), revisions = new Map(),
        conflicts = new Set();
      const token = (k) => {
        check(name(k)===k && /^[a-zA-Z0-9_-]{1,24}$/.test(k));
        return k;
      };
      let skipped = 0;
      for (const entry of list(d.plans, 1, 100)) {
        const plan = entry.router || entry;
        check(plan.schema === "hotel-plan-1", "Нужна выгрузка Travel");
        for (const r of list(plan.changes, 0, 500)) {
          const key = token(r.code),
            previous = latest.get(key);
          count(r.revision, 1);
          const row = {
            code: key,
            revision: r.revision,
            cancelled: bool(r.cancelled),
          };
          if (!row.cancelled)
            Object.assign(row, {
              room: token(r.room),
              start: num(r.start),
              end: num(r.end, r.start + 1),
              guests: count(r.guests, 1),
              limit: count(r.limit, 1),
            });
          const id=key+":"+row.revision, body=JSON.stringify(row);
          check(!revisions.has(id)||revisions.get(id)===body,"Конфликт редакций · "+key);
          revisions.set(id,body);
          if (previous && previous.revision >= row.revision) {
            skipped++;
            continue;
          }
          latest.set(key, row);
        }
      }
      const now = num(d.now),
        cleanup = num(d.cleanup, 0, 86400);
      const active = [...latest.values()].filter((x) => !x.cancelled);
      for (const [, rows] of group(active, (x) => x.room)) {
        let last = null;
        for (const item of rows.sort((a, b) => a.start - b.start)) {
          if (last && item.start < last.end + cleanup) {
            conflicts.add(last.code);
            conflicts.add(item.code);
          }
          if (!last || last.end < item.end) last = item;
        }
      }
      return {
        "Пропущено старых редакций": skipped,
        Отменено: latest.size - active.length,
        Очередь: active
          .sort((a, b) => a.start - b.start)
          .map((r) => ({
            Код: r.code,
            Редакция: r.revision,
            Помещение: r.room,
            До: r.end,
            Гостей: r.guests,
            Устройств: r.limit,
            "Нужна очередь устройств": r.guests > r.limit,
            Состояние:
              r.end <= now
                ? "истекла"
                : conflicts.has(r.code)
                  ? "пересечение"
                  : r.start > now
                    ? "ожидает"
                    : "действует",
          })),
      };
    },
  );
  add(
    "change",
    "План проверки изменений",
    "Укажите ответственного и согласованные действия, без паролей. В exclude можно снять независимый пункт. Поля before и after для сравнения адресов сетей. Контрольные пробы вручную укажите как true, false или null. Время измеряется в секундах.",
    {
      owner: "дежурный",
      before: "192.168.1.10/24",
      after: "192.168.1.0/24",
      exclude: ["guest"],
      rows: [
        { id: "lan", kind: "dhcp", depends: [], port: "A" },
        { id: "guest", kind: "dns", depends: [], port: "B" },
      ],
      history: { dnsmasq: [4, 5, 3, 4], firewall: [2] },
      tests: { dnsmasq: true, firewall: null },
    },
    (d) => {
      const services = new Map([
        ["dhcp", ["dnsmasq", "firewall"]],
        ["dns", ["dnsmasq"]],
        ["filter", ["firewall"]],
        ["wifi", ["hostapd"]],
      ]);
      const omitted = new Set(list(d.exclude, 0)),
        rows = list(d.rows),
        ids = new Set(rows.map((r) => name(r.id)));
      check(ids.size === rows.length && [...omitted].every((k) => ids.has(k)));
      const active = rows.filter((r) => !omitted.has(r.id));
      const required = unique(
        active.flatMap((r) => {
          check(services.has(r.kind));
          check(
            list(r.depends, 0).every(
              (x) => x !== r.id && ids.has(x) && !omitted.has(x),
            ),
            "Для изменения нужна исключённая строка",
          );
          return services.get(r.kind);
        }),
      );
      const old = NetworkPlan.network(name(d.before)),
        next = NetworkPlan.network(name(d.after));
      return {
        Ответственный: name(d.owner),
        Строк: active.length,
        "Изменение сети": old.base !== next.base || old.end !== next.end,
        Контроль: required.map((key) => {
          const times = list(d.history[key] ?? [], 0)
            .map((t) => num(t))
            .sort((a, b) => a - b);
          const done = d.tests[key];
          return [
            key,
            times.length < 3
              ? "мало наблюдений"
              : NetworkPlan.latency(times.join(" ")),
            done == null ? "проверить" : bool(done) ? "пройдено" : "сбой",
          ];
        }),
        Шаблон: active.map((r, i) => ({
          type: r.kind,
          port: "Назначьте порт " + (i + 1),
        })),
      };
    },
  );

  add(
    "path",
    "Сравнение сетевых путей",
    "Для каждого маршрута укажите условные метки узлов туда и обратно, а также время локального запроса и внешней пробы в мс. Адреса сайтов не требуются.",
    {
      routes: [
        {
          name: "A",
          out: ["дом", "линия", "узел"],
          back: ["узел", "резерв", "дом"],
          local: 4,
          remote: 80,
        },
        {
          name: "B",
          out: ["дом", "линия", "узел"],
          back: ["узел", "линия", "дом"],
          local: 52,
          remote: 85,
        },
      ],
    },
    (d) => ({
      Направления: list(d.routes, 2, 16).map((r) => [
        name(r.name),
        list(r.out).map(name).join(" → "),
        list(r.back).map(name).join(" → "),
      ]),
      "Локальная и внешняя задержка, мс": d.routes.map((r) => [
        num(r.local),
        num(r.remote),
      ]),
    }),
  );

  add(
    "compare",
    "Проверка двух кабелей",
    "Сопоставьте счётчики кабелей до и после при одинаковом объёме данных. Укажите участие в STP и состояние обоих портов. Для этикеток нужны только номер шкафа, розетка и назначение из списка.",
    {
      cabinet: 2,
      socket: 8,
      role: "камера",
      tests: [
        { bytes: 1000000, errors: 7 },
        { bytes: 1000000, errors: 0 },
      ],
      stp: true,
      mainUp: false,
      spareUp: true,
    },
    (d) => {
      const [a, b] = list(d.tests, 2, 2);
      check(["камера", "точка", "телефон", "ТВ", "ПК"].includes(d.role));
      const valid = num(a.bytes, 1) === num(b.bytes, 1);
      const main = bool(d.mainUp), spare = bool(d.spareUp), stp = bool(d.stp);
      const state = !spare
        ? "резерв недоступен"
        : main
        ? stp
          ? "резерв заблокирован"
          : "возможна петля"
        : stp
          ? "резерв пересылает"
          : "путь не подтверждён";
      return {
        Этикетка:
          "Шкаф " + count(d.cabinet) + " · " + count(d.socket) + " · " + d.role,
        "Ошибок на ГБ до и после": valid
          ? [a, b].map((r) => round((count(r.errors) * 1e9) / r.bytes))
          : "повторите с одинаковым объёмом",
        "Порт STP": state,
      };
    },
  );
  add(
    "proof",
    "Сопоставление испытаний",
    "Отчёты с одним сценарием. Укажите slowBytes по счётчику обычного пути для plain и offload, для hardware укажите acceleratedBytes по счётчику аппаратного потока. Укажите размер полезной нагрузки, активность, результат независимой пробы и целевого запроса, состояние второго пути. Имитация задержки и порядка доставки восстанавливается из записей. Секунды от начала опыта.",
    {
      clients: 2,
      observer: 120,
      board: 122,
      profiles: [
        { name: "A", mode: "plain", slowBytes: 1096, verified: true, bytes: 1024, closed: true },
        {
          name: "B",
          mode: "offload",
          slowBytes: 100,
          verified: true,
          bytes: 1024,
          closed: true,
        },
      ],
      intervals: [
        {
          t: 0,
          active: [1, 2],
          primary: true,
          other: true,
          client: true,
          delay: 30,
          order: 2,
        },
        {
          t: 5,
          active: [1, 2],
          primary: false,
          other: false,
          client: false,
          delay: 20,
          order: 1,
        },
        {
          t: 10,
          active: [1, 2],
          primary: false,
          other: true,
          client: true,
          delay: 5,
          order: 3,
        },
      ],
    },
    (d) => {
      const required = count(d.clients, 1, 100),
        records = ordered(d.intervals),
        profiles = list(d.profiles, 2, 10);
      const mismatch = num(d.observer) - num(d.board);
      const confirmed = p => {
        const bytes = count(p.bytes, 1);
        const seen = p.mode === "hardware" ? p.acceleratedBytes : p.slowBytes;
        return bool(p.closed) && bool(p.verified) && Number.isSafeInteger(seen) &&
          (p.mode === "plain" ? seen >= bytes :
           p.mode === "offload" ? seen > 0 && seen < bytes/2 :
           p.mode === "hardware" && seen >= bytes/2);
      };
      const ready = profiles.every(p => confirmed(p) && p.bytes === profiles[0].bytes);
      const gaps = [],
        lost = [],
        unknown = [],
        schedule = [];
      for (const r of records) {
        const active = unique(
          list(r.active, 0, 100).map((i) => count(i, 1, required)),
        ).length;
        if (active !== required) gaps.push([r.t, active]);
        if (!bool(r.client)) lost.push(r.t);
        if (!bool(r.primary) && !bool(r.other)) unknown.push(r.t);
        schedule.push([r.t, num(r.delay), count(r.order)]);
      }
      check(
        unique(schedule.map((row) => row[2])).length === records.length,
        "Повтор индекса пакета",
      );
      return {
        "Разница часов, с": mismatch,
        Сопоставимы: ready && !gaps.length && Math.abs(mismatch) <= 5,
        "Режим и байты": profiles.map((p) => [
          confirmed(p) ? p.mode : "не подтверждён",
          p.bytes,
        ]),
        "Неполные интервалы": gaps,
        "Потери клиента": lost,
        "Цель потеряна с обеих сторон, причина неизвестна": unknown,
        "Повтор · время, задержка, порядок": schedule,
      };
    },
  );

  function plot(target, title, labels, samples) {
    const width = 600,
      height = 160;
    const make = (tag) =>
      document.createElementNS("http://www.w3.org/2000/svg", tag);
    const svg = make("svg");
    svg.setAttribute("viewBox", "0 0 600 160");
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", title);
    const cap = document.createElement("p");
    cap.textContent = title;
    target.append(cap, svg);
    const span = samples.at(-1)[0] - samples[0][0] || 1;
    for (const [i, label] of labels.entries()) {
      const color = ["#008a78", "#d97c10", "#6576cf"][i];
      const vals = samples.map((r) => r[i + 1]),
        min = Math.min(...vals),
        max = Math.max(...vals);
      const path = make("polyline");
      const text = make("text");
      text.textContent = label + " " + min + "…" + max;
      text.setAttribute("x", i * 200 + 6);
      text.setAttribute("y", 20);
      text.setAttribute("fill", color);
      path.setAttribute(
        "points",
        samples
          .map(([t], n) =>
            [
              5 + ((width - 10) * (t - samples[0][0])) / span,
              height - 6 - ((height - 46) * (vals[n] - min)) / (max - min || 1),
            ].join(","),
          )
          .join(" "),
      );
      path.setAttribute("fill", "none");
      path.setAttribute("stroke", color);
      path.setAttribute("stroke-width", 3);
      path.setAttribute("stroke-dasharray", ["none", "10 6", "3 4"][i]);
      svg.append(path, text);
    }
  }

  (typeof module === "undefined" ? fieldCases : require("./field.js"))({add, check, num, count, list, name, bool, sum, round, group, ordered, unique});
  function share(key, report) {
    if (key==="wake") {
      const copy={...report};
      delete copy["Команда входа"];
      return copy;
    }
    const keys = key==="pppoe" ? ["Стадии от начала, с"]
      : key==="ipp" ? ["Код IPP","Первый ответ, мс","Следующие, мс"] : null;
    return keys ? Object.fromEntries(keys.map(k=>[k,report[k]])) : report;
  }
  function evaluate(key, input) {
    check(cases.has(key), "Выберите расчёт");
    check(
      typeof input === "string" && input.length <= 120000,
      "Допустимо до 120 000 символов",
    );
    const d = JSON.parse(input);
    check(d && typeof d === "object" && !Array.isArray(d));
    return cases.get(key).run(d);
  }
  // Attach once to the planner. Drafts are kept only until its session closes.
  function mount(root) {
    const q = (id) => root.querySelector("#" + id),
      select = q("measureKind"),
      input = q("measureInput"),
      target = q("measureResult");
    const drafts = new Map();
    let key = null,
      report = null;
    const clear = () => {
      report = null;
      target.replaceChildren();
      q("measureSave").disabled = true;
    };
    const sample = () => JSON.stringify(cases.get(key).example, null, 2);
    const choose = () => {
      if (key) drafts.set(key, input.value);
      key = select.value;
      clear();
      input.value = drafts.get(key) ?? sample();
      q("measureHint").textContent = cases.get(key).hint;
    };
    for (const [id, c] of cases) select.add(new Option(c.title, id));
    select.onchange = choose;
    input.oninput = clear;
    choose();
    q("measureExample").onclick = () => {
      if (
        !input.value ||
        input.value === sample() ||
        confirm("Заменить введённые данные примером?")
      ) {
        input.value = sample();
        clear();
      }
    };
    q("measureRun").onclick = () => {
      clear();
      try {
        report = evaluate(key, input.value);
        const out = document.createElement("pre");
        out.textContent = JSON.stringify(report, null, 2);
        if (key === "cell")
          plot(
            target,
            "Сигнал и нагрузка по времени, отдельные шкалы",
            ["RSRP", "SINR", "Нагрузка"],
            JSON.parse(input.value).samples.map((r) => [
              r.t,
              r.rsrp,
              r.sinr,
              r.load,
            ]),
          );
        if (key === "thermal") {
          plot(target, "Температура и частота", ["°C", "МГц"], report["Температура и частота"]);
          for (const [title,points] of report["Графики зон"]) plot(target,title,["°C"],points);
        }
        if (key === "wake" && report["Команда входа"]) {
          const command = document.createElement("input");
          command.readOnly = true;
          command.value = report["Команда входа"];
          command.setAttribute("aria-label","Команда входа по SSH");
          const button = document.createElement("button");
          button.type = "button";
          button.textContent = "Скопировать команду входа";
          button.onclick = async () => {
            command.select();
            try {
              await navigator.clipboard.writeText(command.value);
              button.textContent = "Скопировано";
            } catch { button.textContent = "Выделено для ручного копирования"; }
          };
          target.append(command,button);
        }
        if (key === "bridge") plot(target, "Трасса в метрах", ["Линия", "Максимум"], report["Трасса"].map(r=>[r.x,r.Линия,r.Максимум]));
        if (key === "path")
          plot(
            target,
            "Задержка по маршрутам, отдельные шкалы",
            ["Локально", "Внешняя"],
            report["Локальная и внешняя задержка, мс"].map((r, i) => [i, ...r]),
          );
        if(key==="vlan"){
          const diagram=document.createElement("div");
          diagram.className="port-diagram";
          for(const [label,port,status,tags,plain] of report["Порт, Linux, состояние, с тегом, без тега"]){
            const socket=document.createElement("details"),title=document.createElement("summary");
            socket.className=status==="линк"?"present":"missing";
            title.textContent=label+" · "+port+" · "+status;
            socket.append(title,"С тегом "+(tags.join(", ")||"—")+". Без тега "+(plain.join(", ")||"—"));
            diagram.append(socket);
          }
          target.append(diagram);
        }
        if (key === "traffic") {
          const raw=JSON.parse(input.value);
          const lines=new Set(raw.physical);
          const views=group(raw.samples.filter(r=>lines.has(r.link)),r=>r.link);
          check(views.length<=32,"Укажите до 32 физических линий");
          for(const [id,rows] of views){
            const series=rows.map(r=>[r.t,round(8*r.bytes/r.seconds)]);
            plot(target,"Канал "+id+" · по времени начала интервала",["бит/с"],series);
            const label=document.createElement("p");
            const high=series.reduce((a,b)=>a[1]>=b[1]?a:b);
            label.className="peak-label";
            label.textContent="Пик · "+high[1]+" бит/с · "+new Date(high[0]*1000).toISOString();
            target.append(label);
          }
          const text = document.createElement("p");
          text.textContent =
            "Пн–Вс по строкам, часы 00–23 по столбцам. Точка означает отсутствие данных.";
          target.append(text);
        }
        if (report["Карта"]) {
          const grid = document.createElement("div");
          grid.className = "measureGrid";
          const max = Math.max(1, ...report["Карта"].flat());
          report["Карта"].forEach((row, i) =>
            row.forEach((v, h) => {
              const b = document.createElement("span");
              b.tabIndex=i===0 && h===0?0:-1;
              b.setAttribute("role","button");
              b.onkeydown=(e)=>{
                if(e.key==="Enter"||e.key===" "){ e.preventDefault(); b.click();return; }
                const move={ArrowUp:-24,ArrowDown:24,ArrowLeft:-1,ArrowRight:1}[e.key];
                if(typeof move!=="number")return;
                e.preventDefault();
                const next=grid.querySelectorAll('[role="button"]')[24*i+h+move];
                if(next){b.tabIndex=-1;next.tabIndex=0;next.focus();next.click();}
              };
              b.title =
                NetworkPlan.weekdays[i] +
                " " +
                h +
                " ч · " +
                (v === null ? "нет данных" : v + " байт");
              b.setAttribute("aria-label", b.title);
              if (v !== null)
                b.style.background =
                  "rgba(11,160,143," + (0.2 + (0.8 * v) / max) + ")";
              else b.textContent = "·";
              b.onclick=()=>{
                const label=document.createElement("span");
                label.className="inlineMeasure";
                label.textContent=b.title;
                grid.querySelector(".inlineMeasure")?.remove();
                grid.querySelectorAll('[role="button"]')[24*i+23].after(label);
                grid.querySelectorAll('[role="button"]').forEach(n=>n.tabIndex=n===b?0:-1);
                label.scrollIntoView({block:"nearest"});
              };
              grid.append(b);
            }),
          );
          target.append(grid);
        }
        target.append(out);
        q("measureSave").disabled = false;
      } catch (e) {
        target.textContent =
          e instanceof SyntaxError
            ? "Некорректный JSON. Проверьте кавычки, запятые и скобки."
            : e.message;
      }
    };
    q("measureSave").onclick = () => {
      if (!report) return;
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(share(key,report), null, 2)], {
          type: "application/json",
        }),
      );
      const link = document.createElement("a");
      link.href = url;
      link.download = "Mango-" + key + ".json";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    };
  }
  return { mount, evaluate, cases, share };
})();
if (typeof module !== "undefined") module.exports = Measurements;
