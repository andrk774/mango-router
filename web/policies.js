"use strict";
// AX3600 only. Generate typed single-package UCI edits. No free-form command,
// no credential fields, no writes on preview, no creation of WAN interfaces.
const Policies = (() => {
  const check = (ok, msg) => {
    if (!ok) throw Error(msg);
  };
  const numbers = (raw, min, max) => {
    const n = Number(raw);
    check(
      /^\d+$/.test(raw) && Number.isSafeInteger(n) && n >= min && n <= max,
      "Введите целое от " + min + " до " + max,
    );
    return String(n);
  };
  const address = (raw) => {
    NetworkPlan.ip(raw);
    check(
      /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(raw),
      "Нужен частный адрес IPv4",
    );
    return raw;
  };
  const client = (raw) => {
    const m = raw.toUpperCase();
    check(
      validMac(m) &&
        !(parseInt(m.slice(0, 2), 16) & 1) &&
        m !== "00:00:00:00:00:00",
      "Нужен индивидуальный MAC",
    );
    return m;
  };
  const safeIf = (s) => {
    check(
      typeof s === "string" &&
        /^[a-zA-Z][a-zA-Z0-9_.-]{0,14}$/.test(s) &&
        !["lo", "lan", "br-lan", "mgstay", "mgstay2", "br-mguest", "br-mguest2"].includes(s),
      "Проверьте имя интерфейса",
    );
    return s;
  };
  const words = (v) => (Array.isArray(v) ? v : String(v ?? "").split(/\s+/));
  const nameOf = (r) => r[".type"];
  const list = (data, kind) =>
    Object.values(data).filter((r) => nameOf(r) === kind);
  const ranges = (value, validator) => {
    const all = Array.from(
      new Set(
        value
          .trim()
          .split(/[,\s]+/)
          .map(validator),
      ),
    );
    check(all.length > 0 && all.length <= 24, "Допустимо до 24 устройств");
    return all;
  };
  const kinds = {
    dns: [
      "Домашнее имя для сервера",
      "dhcp",
      "Ваш dnsmasq должен обслуживать локальную сеть. Откройте имя через этот DNS.",
    ],
    family: [
      "DNS для детского профиля",
      "dhcp",
      "Действует для DHCPv4 при следующем запросе адреса. Устройства с собственным резолвером могут не принять настройку.",
    ],
    printer: [
      "Открыть IPP принтера из LAN",
      "firewall",
      "Готовая изолированная зона printers. Откроется только TCP 631 к указанному адресу для одного клиента.",
    ],
    things: [
      "Датчики → контроллер MQTT",
      "firewall",
      "Для датчиков, уже подключённых к изолированной зоне iot. Доступ только к контроллеру на TCP 8883. Перенос датчиков выполните в LuCI.",
    ],
    guest: [
      "Общий предел для гостей",
      "sqm",
      "Ограничение на изолированном мосту. SQM меняет направления для LAN. Проверьте, что ускорение отключено.",
    ],
    speed: [
      "Скорость и равные доли SQM",
      "sqm",
      "Для активного внешнего интерфейса. На устройстве нужны SQM, CAKE, отключённое ускорение и запущенная служба SQM. Задайте 90–95 % измеренной скорости.",
    ],
    vpn: [
      "Рабочая группа WireGuard",
      "pbr",
      "Нужен активный PBR. Глобальное поведение при обрыве не меняется, при расхождении сохранение блокируется. Только IPv4.",
    ],
    reserve: [
      "Мобильный резерв mwan3",
      "mwan3",
      "Нужны два WAN с IPv4, работающий mwan3 и отсутствие других правил. При запуске и восстановлении основного канала выбранные адреса могут расходовать мобильный трафик до завершения проверки связи.",
    ],
  };
  function build(x, cfg, net = {}) {
    check(Object.hasOwn(kinds, x.kind), "Неизвестный профиль");
    const pkg = kinds[x.kind][1],
      edits = [];
    const edit = (name, type, values, updatable = false) => {
      const current = cfg[name];
      if (current) {
        check(
          updatable &&
            nameOf(current) === type &&
            Object.keys(current).every(
              (k) => k.startsWith(".") || Object.hasOwn(values, k),
            ),
          "Секция " + name + " занята. Сверьте её в LuCI",
        );
      }
      edits.push({
        action: current ? "set" : "add",
        config: pkg,
        section: name,
        type,
        values,
      });
    };
    const host = (s) => {
      address(s);
      const ip = NetworkPlan.ip(s),
        lan = NetworkPlan.network(net.lan, 30);
      check(
        ip > lan.base && ip < lan.end && s !== net.router,
        "Требуется устройство в текущей сети LAN",
      );
      return s;
    };
    if (pkg === "dhcp") {
      const dns = list(cfg, "dnsmasq");
      check(
        dns.length === 1 &&
          dns[0].localservice === "1" &&
          !dns[0].interface &&
          !dns[0].listen_address &&
          !dns[0].notinterface,
        "Нужен один dnsmasq с localservice=1 без специальных привязок",
      );
      if (x.kind === "dns") {
        const name = NetworkPlan.dnsName(x.label.trim());
        check(
          !list(cfg, "domain").some(
            (d) => String(d.name).toLowerCase() === name,
          ),
          "Имя уже назначено",
        );
        edit(
          "mango_home_" + x.label.trim().replaceAll("-", "_").toLowerCase(),
          "domain",
          { name, ip: host(x.target) },
        );
      } else {
        const resolver = x.resolver.trim();
        NetworkPlan.ip(resolver);
        check(
          !/^(0|127|22[4-9]|23\d|24\d|25[0-5])\./.test(resolver),
          "Некорректный DNS",
        );
        const group = ranges(x.macs, client);
        check(
          ![...list(cfg, "host"), ...list(cfg, "mac")].some((r) =>
            words(r.mac).some((m) => group.includes(m.toUpperCase())),
          ),
          "Устройство уже имеет запись DHCP. Объедините настройки в LuCI.",
        );
        edit("mango_family", "tag", { dhcp_option: ["6," + resolver] });
        // OpenWrt ignores a host with no name, ip or hostid. A mac rule
        // supplies a tag without claiming or changing the client's address.
        for (const mac of group)
          edit("mango_family_" + mac.replaceAll(":", ""), "mac", {
            mac,
            networkid: "mango_family",
          });
      }
    } else if (pkg === "firewall") {
      const iot = x.kind === "things",
        zone = iot ? "iot" : "printers",
        src = iot ? zone : "lan",
        dest = iot ? "lan" : zone;
      const isolated = list(cfg, "zone").filter((z) => z.name === zone);
      check(
        isolated.length === 1 &&
          ["REJECT", "DROP"].includes(isolated[0].forward) &&
          ["REJECT", "DROP"].includes(isolated[0].input) &&
          list(cfg, "zone").some((z) => z.name === "lan"),
        "Сначала создайте изолированную зону " +
          zone +
          " с закрытым входом и пересылкой",
      );
      check(
        !list(cfg, "forwarding").some(
          (f) =>
            f.enabled !== "0" &&
            ([zone, "*"].includes(f.src) ||
              (!iot && [zone, "*"].includes(f.dest))),
        ),
        "У зоны уже есть общее разрешение на пересылку",
      );
      check(
        !list(cfg, "rule").some(
          (r) =>
            r.enabled !== "0" &&
            r.target === "ACCEPT" &&
            r.dest &&
            (iot ? [zone, "*"].includes(r.src) : [zone, "*"].includes(r.dest)),
        ),
        "У зоны уже есть разрешающее правило. Проверьте его вручную.",
      );
      const target = iot ? host(x.target) : address(x.target);
      if (!iot)
        check(
          !NetworkPlan.network(net.lan).contains(NetworkPlan.ip(target)),
          "Принтер должен находиться за пределами LAN",
        );
      const macs = ranges(x.macs, client);
      if (!iot) check(macs.length === 1, "Укажите MAC одного клиента");
      edit("mango_" + x.kind, "rule", {
        name: iot ? "Mango MQTT" : "Mango IPP",
        src,
        dest,
        src_mac: macs,
        dest_ip: target,
        dest_port: iot ? "8883" : "631",
        proto: "tcp",
        family: "ipv4",
        target: "ACCEPT",
      });
    } else if (pkg === "sqm") {
      const guest = x.kind === "guest",
        dev = guest ? x.bridge : safeIf(x.dev),
        name = "mango_sqm_" + dev.replaceAll(/[.-]/g, "_");
      if (guest) {
        check(
          ["br-mguest", "br-mguest2"].includes(dev) &&
            net.guestBridges?.includes(dev),
          "Нужен активный гостевой мост",
        );
      } else
        check(
          net.external?.includes(dev),
          "Нужен действующий внешний интерфейс",
        );
      check(
        !net.offload,
        "Сначала отключите ускорение потока и проверьте настройки firewall",
      );
      check(
        !Object.entries(cfg).some(
          ([k, r]) =>
            k !== name &&
            nameOf(r) === "queue" &&
            r.interface === dev &&
            r.enabled !== "0",
        ),
        "Очередь этого интерфейса уже занята",
      );
      check(
        !cfg[name] || cfg[name].interface === dev,
        "Имя этой очереди занято",
      );
      const val = {
        interface: dev,
        enabled: "1",
        qdisc: "cake",
        script: "piece_of_cake.qos",
        linklayer: "none",
        qdisc_advanced: "1",
        qdisc_really_really_advanced: "1",
        eqdisc_opts: "nat dual-srchost",
        // The IFB receives incoming packets. CAKE's optional "ingress"
        // accounting would also charge dropped packets to the rate limit,
        // starving one active host under sustained UDP overload.
        iqdisc_opts: "nat dual-dsthost",
      };
      for (const key of ["download", "upload"]) {
        const raw = x[key].trim();
        if (guest) check(raw, "Задайте оба ограничения");
        val[key] = numbers(raw || cfg[name]?.[key], 1, 10000000);
      }
      if (guest) {
        for (const key of ["download", "upload"]) {
          const capacity = Number(numbers(x[key + "Total"], 2, 10000000));
          const reserve = Number(numbers(x[key + "Reserve"], 1, capacity - 1));
          check(
            +val[key] <= capacity - reserve,
            "Не хватает резерва владельца",
          );
        }
        // On the guest LAN bridge, egress goes towards clients.
        [val.download, val.upload] = [val.upload, val.download];
        val.eqdisc_opts = "dual-dsthost";
        val.iqdisc_opts = "dual-srchost";
      }
      edit(name, "queue", val, true);
    } else if (pkg === "pbr") {
      const wg = safeIf(x.wg),
        name = "mango_work";
      const config = list(cfg, "pbr")[0];
      check(
        config?.enabled === "1" && net.tunnels?.includes(wg),
        "Нужны активный PBR и настроенный интерфейс WireGuard",
      );
      check(
        ["block", "wan"].includes(x.fallback) &&
          config.strict_enforcement === (x.fallback === "block" ? "1" : "0"),
        "Режим обрыва не совпадает со strict_enforcement в LuCI. Проверьте глобальное правило.",
      );
      const group = ranges(x.ips, host);
      check(
        !Object.entries(cfg).some(
          ([k, r]) => k !== name && nameOf(r) === "policy" && r.enabled !== "0",
        ),
        "Существующие политики могут иметь приоритет. Сначала сверьте их в LuCI",
      );
      check(
        !cfg[name] || cfg[name].name === "Mango Work",
        "Неизвестная политика",
      );
      edit(
        name,
        "policy",
        {
          name: "Mango Work",
          enabled: x.work ? "1" : "0",
          interface: wg,
          src_addr: group.join(" "),
        },
        true,
      );
    } else if (pkg === "mwan3") {
      check(x.cost === true, "Подтвердите расходы на резервный канал");
      const mobile = safeIf(x.mobile);
      check(
        mobile !== "wan" &&
          mobile !== "wan6" &&
          net.externalNames?.includes(mobile),
        "Укажите отдельный резервный WAN",
      );
      for (const iface of ["wan", mobile]) {
        const line = cfg[iface];
        check(
          line?.[".type"] === "interface" &&
            line.enabled === "1" &&
            (line.family ?? "ipv4") === "ipv4" &&
            Array.isArray(line.track_ip) &&
            line.track_ip.length > 0 &&
            line.track_ip.every((target) => typeof target === "string" && /^\S+$/.test(target)),
          "Нужны два WAN со слежением по IPv4 и списками адресов",
        );
        numbers(line.reliability ?? "1", 1, new Set(line.track_ip).size);
        numbers(line.down ?? "5", 1, 100);
      }
      check(
        // mwan3 2.12 iterates every rule, even those with option enabled '0'.
        !list(cfg, "rule").length,
        "Уже есть правила mwan3. Сначала проверьте их в LuCI",
      );
      const target = numbers(x.stability, 30, 3600);
      // mwan3 waits up successful checks separated by recovery_interval.
      const interval = numbers(
        cfg.wan.recovery_interval ?? cfg.wan.interval ?? "10",
        1,
        600,
      );
      const up = Math.ceil(+target / +interval) + 1;
      check(up <= 100, "Увеличьте интервал проверки в mwan3");
      edits.push({
        action: "set",
        config: pkg,
        section: "wan",
        type: "interface",
        // With the default "online", ifup bypasses the successful probe count.
        values: { initial_state: "offline", up: String(up), recovery_interval: interval },
      });
      edit("mango_primary", "member", {
        interface: "wan",
        metric: "1",
        weight: "1",
      });
      edit("mango_spare", "member", {
        interface: mobile,
        metric: "2",
        weight: "1",
      });
      edit("mango_auto", "policy", {
        use_member: ["mango_primary", "mango_spare"],
        last_resort: "unreachable",
      });
      edit("mango_main", "policy", {
        use_member: ["mango_primary"],
        last_resort: "unreachable",
      });
      const group = ranges(x.ips, host);
      group.forEach((addr, i) =>
        edit("mango_spare_" + i, "rule", {
          family: "ipv4",
          src_ip: addr + "/32",
          use_policy: "mango_auto",
          proto: "all",
        }),
      );
      edit("mango_base", "rule", {
        family: "ipv4",
        src_ip:
          [24, 16, 8, 0]
            .map((k) => (NetworkPlan.network(net.lan).base >>> k) & 255)
            .join(".") +
          "/" +
          net.lan.split("/")[1],
        use_policy: "mango_main",
        proto: "all",
      });
    }
    return edits;
  }
  async function commit(api, x, preview, state) {
    const pkg = kinds[x.kind][1];
    return api.apply(pkg, async () => {
      const fresh = await api.snapshot();
      // Read the edited package last, after slower network discovery.
      const cfg = await api.config(pkg);
      const edits = build(x, cfg, fresh.profileNet);
      check(
        JSON.stringify(edits) === JSON.stringify(preview) &&
          JSON.stringify(state) === JSON.stringify(capture(cfg, edits)),
        "Настройки изменились. Обновите предварительный просмотр.",
      );
      api.review=publicChange(pkg,cfg,edits);
      for (const { action, config, section, type, values } of edits) {
        const args =
          action === "add"
            ? { config, type, name: section, values }
            : { config, section, values };
        await api.rpc("uci", action, args);
      }
    });
  }
  function capture(cfg, edits) {
    return edits.map((e) =>
      Object.fromEntries(
        Object.keys(e.values).map((k) => [k, cfg[e.section]?.[k] ?? null]),
      ),
    );
  }
  function demoConfig(pkg) {
    return {
      dhcp: { defaults: { ".type": "dnsmasq", localservice: "1" } },
      firewall: {
        lan: { ".type": "zone", name: "lan" },
        iot: { ".type": "zone", name: "iot", input: "REJECT", forward: "DROP" },
        printers: {
          ".type": "zone",
          name: "printers",
          input: "DROP",
          forward: "DROP",
        },
      },
      pbr: {
        config: { ".type": "pbr", enabled: "1", strict_enforcement: "1" },
      },
      mwan3: {
        wan: {
          ".type": "interface",
          enabled: "1",
          interval: "5",
          track_ip: ["192.0.2.2"],
        },
        wwan: {
          ".type": "interface",
          enabled: "1",
          track_ip: ["198.51.100.1"],
        },
      },
      sqm: {},
    }[pkg];
  }
  function open() {
    if (stock || failure || pending) return;
    const net = state.profileNet || {};
    const field = (name, title, value = "") =>
      "<label>" +
      title +
      '<input maxlength="400" name="' +
      name +
      '" value="' +
      esc(value) +
      '"></label>';
    const group = (name, body) =>
      '<section data-control="' + name + '">' + body + "</section>";
    const example = demo ? "02:AC:F1:29:0B:00" : "";
    const clients = field(
      "ips",
      "Частные IPv4 клиентов в LAN, через пробел",
      demo ? "192.168.1.21" : "",
    );
    show(
      "Профили AX3600",
      `<form id="axProfile" class="miniGuide">
    <p>${demo ? "Демо · просмотр конфигурации без применения." : "Применение потребует подтверждения. Проверьте права доступа и сделайте резервную копию."} Подключитесь к роутеру по кабелю.</p>
    <label>Профиль<select name="kind">${Object.entries(kinds)
      .map(
        ([id, [title]]) => '<option value="' + id + '">' + title + "</option>",
      )
      .join("")}</select></label><p id="axHelp"></p>
    ${group("dns", field("label", "Имя узла без домена", demo ? "archive" : ""))}
    ${group("dns printer things", field("target", "Точный адрес назначения IPv4", demo ? "192.168.1.90" : ""))}
    ${group("family things printer", field("macs", "MAC устройств через пробел", example))}
    ${group("family", field("resolver", "Адрес резолвера IPv4", demo ? "192.168.1.1" : ""))}
    ${group("speed", field("dev", "Внешний интерфейс", net.external?.[0]))}
    ${group("guest", field("bridge", "Мост изолированной сети", net.guestBridges?.[0]) + field("downloadTotal", "Скорость канала к клиентам, кбит/с", demo ? "100000" : "") + field("uploadTotal", "Скорость от клиентов, кбит/с", demo ? "50000" : "") + field("downloadReserve", "Оставить владельцу на приём", demo ? "10000" : "") + field("uploadReserve", "Оставить владельцу на отдачу", demo ? "5000" : ""))}
    ${group("speed guest", field("download", "Загрузка, кбит/с", demo ? "90000" : "") + field("upload", "Отдача, кбит/с", demo ? "45000" : "") + "<p>Пустые значения сохраняют текущий лимит только для внешнего интерфейса.</p>")}
    ${group("vpn reserve", clients)}
    ${group("vpn", field("wg", "Интерфейс WireGuard", net.tunnels?.[0]) + '<label>При обрыве<select name="fallback"><option value="block">Остановить</option><option value="wan">Разрешить прямой WAN</option></select></label><label class="inline"><input type="checkbox" name="work" checked> Рабочий профиль</label>')}
    ${group("reserve", field("mobile", "Интерфейс резервного WAN", demo ? "wwan" : "") + field("stability", "Стабильная связь перед возвратом, с", "120") + '<p>Ограничения касаются только IPv4 из LAN. Отдельно проверьте IPv6, трафик самого роутера и шлюз по умолчанию.</p><label class="inline"><input type="checkbox" name="cost"> Согласен с расходами на мобильный трафик</label>')}
    <style>@media print{
      body:has(#axSheet) > :not(#modal),#modal:has(#axSheet) > :not(form),#axProfile > :not(#axSheet){display:none!important}
      #modal:has(#axSheet){position:static;width:100%;max-height:none;overflow:visible;background:white;border:none;box-shadow:none}
      #modal::backdrop{background:white}
      #axSheet{display:block!important;white-space:pre-line;color:black;font:14pt/1.6 sans-serif}
    }</style>
    <button id="axPreview" type="button">Предпросмотр</button><div id="axChoices"></div><pre id="axSummary" style="white-space:pre-wrap;overflow-wrap:anywhere"></pre>
    <label>Ответственный за проверку<select id="axOwner"><option>Оператор</option><option>Старший смены</option><option>Администратор</option></select></label>
    <button type="button" disabled id="axPrint">Печать карты без адресов</button>
    <div hidden id="axSheet"></div>
    <p role="alert"></p>${demo ? "" : '<button class="primary" id="axApply" type="button" disabled>Применить на 90 секунд</button>'}
   </form>`,
    );
    const f = $("#axProfile");
    let nonce = 0;
    function reset() {
      if (!demo) {
        $("#axApply").disabled = true;
        $("#axApply").onclick = null;
      }
      $("#axSummary").textContent = $("#axSheet").textContent = "";
      $("#axPrint").disabled = true;
      f.querySelector("[role=alert]").textContent = "";
    }
    function clear() {
      nonce++;
      reset();
      $("#axChoices").replaceChildren();
      $("#axChoices").oninput = $("#axOwner").oninput = null;
      const k = f.elements.kind.value;
      for (const el of f.querySelectorAll("[data-control]"))
        el.hidden = !el.dataset.control.split(" ").includes(k);
      $("#axHelp").textContent = kinds[k][2];
      $("#axSummary").textContent = "";
      f.querySelector("[role=alert]").textContent = "";
    }
    f.oninput = clear;
    f.onsubmit = (e) => e.preventDefault();
    clear();
    $("#axPreview").onclick = async () => {
      clear();
      const ticket = nonce;
      const x = Object.fromEntries(new FormData(f));
      x.cost = f.elements.cost.checked;
      x.work = f.elements.work.checked;
      const pkg = kinds[x.kind][1];
      try {
        const cfg = demo ? demoConfig(pkg) : await backend.config(pkg);
        if (!f.isConnected || ticket !== nonce) return;
// Client choices regenerate the typed profile, including all shared prerequisites.
        const all = build(x, cfg, net);
        const choices = $("#axChoices"), owner = $("#axOwner"), print = $("#axPrint");
        const family = x.kind === "family";
        const clients = all.flatMap(e => family && e.type === "mac" ? [e.values.mac] :
          x.kind === "reserve" && e.values.use_policy === "mango_auto" ? [e.values.src_ip.split("/")[0]] : []);
        if (clients.length > 1)
          choices.innerHTML = "<p>Клиенты для применения</p>" + clients.map(v =>
            '<label class="inline"><input type="checkbox" checked>' + esc(v) + '</label>').join("");
        const plan = {
          dhcp: "dnsmasq · DHCP передаёт адрес DNS при обновлении аренды. Правила firewall не меняются.",
          firewall: "firewall · проверить границы зон и разрешённый порт. DHCP и DNS не меняются.",
          sqm: "SQM · проверить скорость в обоих направлениях.",
          pbr: "PBR · проверить маршрут через туннель и поведение при обрыве.",
          mwan3: "mwan3 · проверить резерв IPv4 и возврат основного канала.",
        }[pkg];
        function update() {
          if (ticket !== nonce || !f.isConnected || pending) return;
          const boxes = choices.querySelectorAll("input");
          const selected = clients.filter((v,i)=>!boxes.length || boxes[i].checked);
          reset();
          if (clients.length && !selected.length) {
            errMsg(Error("Выберите хотя бы одного клиента."));
            return;
          }
          const input = clients.length ? {...x,[family?"macs":"ips"]:selected.join(" ")} : x;
          const edits = build(input,cfg,net), before = capture(cfg, edits);
          const summary = "Секций UCI · " + edits.length + "\nЗатронутые службы · " + plan;
          $("#axSummary").textContent = summary + "\n" + edits
            .map(({config,section,values},i) => config+"."+section+"\n"+
              Object.entries(values).map(([k,v])=> k+" · "+(before[i][k]??"—")+" → "+v).join("\n"))
            .join("\n\n");
          // Paper view is generated only from fixed labels. Never copy raw UCI or form values.
          const role = ["Оператор","Старший смены","Администратор"][owner.selectedIndex];
          $("#axSheet").textContent = "Mango Router · "+(demo?"Учебный план":"План смены")+
            "\nОтветственный · "+role+"\n"+kinds[x.kind][0]+"\n"+summary+
            "\nПроверить · "+kinds[x.kind][2]+"\n□ Сверить результат до подтверждения. При потере связи дождаться отката.";
          print.disabled = false;
          print.onclick = () => { if (!pending && ticket===nonce) window.print(); };
          if (!demo) {
            const apply = $("#axApply");
            apply.disabled = false;
            apply.onclick = () => {
              if (ticket !== nonce || !f.isConnected || pending) return;
              const fields = [...f.querySelectorAll("input,select,#axPreview,#axPrint")];
              fields.forEach(el=>el.disabled=true);
              change(()=>commit(backend,input,edits,before)).finally(()=>{
                if(f.isConnected)fields.forEach(el=>el.disabled=false);
              });
            };
          }
        }
        choices.oninput = owner.oninput = event => {event.stopPropagation(); update();};
        update();
      } catch (e) {
        if (f.isConnected && ticket === nonce) errMsg(e);
      }
    };
  }
  return { build, capture, commit, open, demoConfig };
})();
