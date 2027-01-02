"use strict";
const waitSeconds = 90;
const validMac = (mac) => /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(mac);
const ruleName = (mac) =>
  "mango_block_" + mac.toLowerCase().replaceAll(":", "");
const secureModes = ["psk2", "sae", "sae-mixed"];
const ifname = (s) => typeof s === "string" && /^[a-zA-Z0-9_]+$/.test(s);
function radios(config, status) {
  const rows = [];
  for (const [id, ap] of Object.entries(config)) {
    const dev = config[ap.device];
    if (
      ap[".type"] !== "wifi-iface" ||
      ap.mode !== "ap" ||
      ["mgstay","mgstay2"].includes(ap.ifname) ||
      (Array.isArray(ap.network) ? ap.network : String(ap.network).split(/\s+/)).some(n=>n==="mguest"||n==="mguest2") ||
      ["/var/run/mango-stay.psk","/var/run/mango-stay2.psk"].includes(ap.wpa_psk_file) ||
      dev?.[".type"] !== "wifi-device" ||
      !ifname(id) ||
      !ifname(ap.device)
    )
      continue;
    const other = Object.values(config).some(
      (o) =>
        o !== ap &&
        o.device === ap.device &&
        o[".type"] === "wifi-iface" &&
        o.disabled !== "1",
    );
    const port = status?.[ap.device]?.interfaces?.find?.(x => x.section === id)?.ifname;
    rows.push({
      port: typeof port === "string" && /^[a-zA-Z0-9_.-]{1,15}$/.test(port) ? port : null,
      id,
      device: ap.device,
      ssid: ap.ssid ?? "",
      band: dev.band || ap.device,
      channel: dev.channel || "auto",
      encryption: ap.encryption || "none",
      enabled: ap.disabled !== "1" && dev.disabled !== "1",
      radioOff: dev.disabled === "1",
      shared: other,
      up: status?.[ap.device]?.up,
    });
  }
  return rows.sort((a, b) => a.band.localeCompare(b.band));
}
function validateWifi(row, ssid, key, enabled) {
  const bytes = new TextEncoder().encode(ssid).length;
  if (!ssid.trim() || bytes > 32 || /[\x00-\x1f\x7f]/.test(ssid))
    throw Error("Название сети должно занимать от 1 до 32 байт.");
  if (key && !/^[\x20-\x7e]{8,63}$/.test(key))
    throw Error("Пароль должен содержать 8–63 печатных символа ASCII.");
  if (enabled && row.radioOff && row.shared)
    throw Error(
      "На этом радиомодуле есть другие сети. Включите их по отдельности в LuCI.",
    );
  if (key && row.encryption !== "none" && !secureModes.includes(row.encryption))
    throw Error("Чтобы сохранить режим защиты этой сети, смените пароль в LuCI.");
  if (enabled && !key && !secureModes.includes(row.encryption))
    throw Error("Для включения этой сети задайте новый пароль WPA2.");
}
async function jsonRequest(path, options = {}) {
  let res;
  try {
    res = await fetch(path, {
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
      signal: AbortSignal.timeout(8500),
      ...options,
    });
  } catch {
    throw Error("Нет ответа от роутера. Проверьте подключение.");
  }
  if (res.status === 401 || res.status === 403)
    throw new AuthError("Доступ отклонён. Войдите заново.");
  if (res.status===429) throw Error("Достигнут лимит запросов. Повторите через "+(Number(res.headers.get("Retry-After"))||3)+" с.");
  if (!res.ok) throw Error("Ошибка подключения (" + res.status + ").");
  try {
    return await res.json();
  } catch {
    throw Error("Получен неизвестный формат ответа.");
  }
}
class AuthError extends Error {}
// Only the non-secret edited fields are kept in memory until a lost acknowledgement
// can be checked from a fresh session. Never retry a confirm based on a timeout.
function publicChange(config, previous, edits) {
  const rows=[];
  let hidden=false;
  for(const {section,values} of edits){
    for(const [key,value] of Object.entries(values)){
      if(/key|pass|token|secret|credential/i.test(key)){hidden=true;continue}
      const before=previous[section]?.[key]??null;
      if(JSON.stringify(before)!==JSON.stringify(value))rows.push({section,key,before,after:value})
    }
  }
  return {config,rows,hidden};
}
function compareApplied(plan, current) {
  const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  if(!plan.rows.length)return "Изменение секрета нельзя проверить по открытым полям.";
  const match=side=>plan.rows.every(r=>equal(current[r.section]?.[r.key]??null,r[side]));
  const suffix=plan.hidden?" Пароль не проверялся.":"";
  if(match("after"))return "Проверенные настройки сохранены."+suffix;
  if(match("before"))return "Проверенные настройки вернулись к прежним значениям."+suffix;
  return "Значения отличаются от обоих вариантов. Сверьте настройки в LuCI.";
}

class OpenWrt {
  sid = "";
  sequence = 0;
  verified = false;
  pending = false;
  async rpc(object, method, args = {}) {
    // Always read the installed command contract before a mutation. Never
    // obstruct rollback or confirmation of an already staged transaction.
    if ((object === "uci" && ["add","set","delete","order","apply"].includes(method)) ||
        (object === "mango" && !["telemetry","stay","probe"].includes(method))) {
      const info = await jsonRequest("platform.json");
      if (info.platform !== "openwrt" || info.commands !== 1)
        throw Error("Версии панели и команд различаются. Обновите вкладку.");
    }
    const id = ++this.sequence;
    const res = await jsonRequest("/ubus", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        method: "call",
        id,
        params: [this.sid || "0".repeat(32), object, method, args],
      }),
    });
    if (res.id !== id || res.error || res.result?.[0] !== 0) {
      if (
        res.result?.[0] === 6 ||
        res.error?.code === -32002 ||
        method === "login"
      )
        throw new AuthError("Проверьте пароль и срок действия сеанса.");
      throw Error("OpenWrt не выполнил " + object + "." + method + ".");
    }
    return res.result[1] || {};
  }
  async login(password) {
    if (
      location.protocol !== "https:" &&
      !["localhost", "127.0.0.1"].includes(location.hostname)
    )
      throw Error("Для входа откройте панель через HTTPS.");
    if (!password) throw Error("Сначала задайте пароль администратора в LuCI.");
    const s = await this.rpc("session", "login", {
      username: "root",
      password,
      timeout: 600,
    });
    if (
      !/^[0-9a-f]{32}$/.test(s.ubus_rpc_session) ||
      /^0+$/.test(s.ubus_rpc_session)
    )
      throw new AuthError("Вход не выполнен.");
    this.sid = s.ubus_rpc_session;
  }
  async logout() {
    this.verified = false;
    try {
      if (this.sid) await this.rpc("session", "destroy");
    } finally {
      this.sid = "";
    }
  }
  async board() {
    this.verified = false;
    const b = await this.rpc("system", "board");
    if (
      b.board_name !== "xiaomi,ax3600" ||
      b.release?.distribution !== "OpenWrt"
    )
      throw Error("Эта сборка требует Xiaomi AX3600 с OpenWrt.");
    this.verified = true;
    return b;
  }
  async local(action, args = {}, isCurrent = () => true) {
    if (!this.sid || !this.verified || this.pending)
      throw Error("Обновите состояние роутера.");
    await this.board();
    if (!isCurrent()) throw Error("Окно закрыто.");
    return this.rpc("mango", action, args);
  }
  async config(config) {
    return (await this.rpc("uci", "get", { config })).values || {};
  }
  async snapshot(previous) {
    // Re-read UCI only when needed. Never retain raw configuration or PSKs.
    const b = previous ? null : await this.board();
    const optional = (p) =>
      p.catch((err) => {
        if (err instanceof AuthError) throw err;
        return null;
      });
    const [info, net, leases, wireless, wstatus, firewall, extra, dhcp, routing] = await Promise.all([
      this.rpc("system", "info"),
      this.rpc("network.interface", "dump"),
      previous ? null : optional(this.rpc("luci-rpc", "getDHCPLeases")),
      previous ? null : optional(this.config("wireless")),
      previous ? null : optional(this.rpc("luci-rpc", "getWirelessDevices")),
      previous ? null : optional(this.config("firewall")),
      previous ? null : optional(this.rpc("mango","telemetry")),
      previous ? null : optional(this.config("dhcp")),
      previous ? null : optional(this.config("pbr")),
    ]);
    const interfaces = net.interface || [];
    const w =
      interfaces.find((i) => i.interface === "wan" && i.up) ||
      interfaces.find((i) => i.up && i.interface === "wan6") ||
      interfaces.find(
        (i) =>
          i.up &&
          i.route?.some(
            (r) => r.mask === 0 && ["0.0.0.0", "::"].includes(r.target),
          ),
      ) ||
      interfaces.find((i) => i.interface === "wan");
    const dev =
      w?.l3_device &&
      (await optional(
        this.rpc("network.device", "status", { name: w.l3_device }),
      ));
    const lan=interfaces.find(i=>i.interface==="lan")?.["ipv4-address"]?.[0];
    const external=interfaces.filter(i=>i.up&&i.route?.some(r=>r.mask===0&&r.target==="0.0.0.0")&&i.interface!=="lan");
    const profileNet=previous?.profileNet||{
      lan:lan?lan.address+"/"+lan.mask:null,router:lan?.address,
      external:external.map(i=>i.l3_device).filter(Boolean),
      guestBridges:interfaces.filter(i=>i.up&&["mguest","mguest2"].includes(i.interface)&&i.l3_device==="br-"+i.interface).map(i=>i.l3_device),
      externalNames:external.map(i=>i.interface),
      tunnels:interfaces.filter(i=>i.proto==="wireguard").map(i=>i.interface),
      offload:!firewall||Object.values(firewall).some(r=>r.flow_offloading==="1"||r.flow_offloading_hw==="1")
    };
    const channels=[...new Set([w?.l3_device,...profileNet.external])].filter(name=>typeof name==="string"&&/^[a-zA-Z0-9._-]{1,15}$/.test(name)).slice(0,4);
    const meters=previous?.meters||await Promise.all(channels.map(async name=>{
      const data = name===w?.l3_device?dev:await optional(this.rpc("network.device","status",{name}));
      return {name,rx:data?.statistics?.rx_bytes,tx:data?.statistics?.tx_bytes};
    }));
    const mem = info.memory,
      blocked = firewall ? [] : null;
    for (const [name, item] of Object.entries(firewall || {})) {
      const mac = String(item.src_mac || "").toUpperCase();
      if (
        validMac(mac) &&
        ownRule(item, mac) &&
        name === ruleName(mac) &&
        item.enabled !== "0"
      )
        blocked.push(mac);
    }
    if (!previous && extra?.vitals) this.readOnly=extra.vitals.readOnly;
    return {
      model: previous?.model ?? b.model,
      os: previous?.os ?? "OpenWrt " + b.release.version,
      uptime: info.uptime,
      ramTotal: mem.total,
      ramUsed: mem.total - (mem.available ?? mem.free),
      load: info.load?.[0] / 65536,
      wan: {
        name: w?.l3_device,
        up: w?.up,
        carrier: dev?.carrier,
        route: w?.route?.some(
          (r) => r.mask === 0 && ["0.0.0.0", "::"].includes(r.target),
        ),
        proto: w?.proto,
        ip:
          w?.["ipv4-address"]?.[0]?.address ||
          w?.["ipv6-address"]?.[0]?.address,
        rx: dev?.statistics?.rx_bytes,
        tx: dev?.statistics?.tx_bytes,
      },
      prefixes:interfaces.flatMap(item=>(item["ipv6-prefix"]||[]).filter(v=>typeof v.address==="string"&&Number.isFinite(v.valid)).map(v=>({label:v.address+"/"+v.mask,until:Date.now()+1000*v.valid}))),
      portSpeed:Number.isFinite(dev?.speed)?dev.speed:null,
      dualStack: ["wan","wan6"].map(id => interfaces.find(i=>i.interface===id)?.up),
      profileNet,meters,routing:previous?previous.routing:Accounting.routing(routing),
      telemetry: previous?previous.telemetry:extra,
      reservations: previous?previous.reservations:Telemetry.reservations(dhcp),
      devices: previous
        ? previous.devices
        : Telemetry.merge((leases?.dhcp_leases?.map((d) => ({
            name: d.hostname || "Без имени",
            ip: d.ipaddr,
            // luci-rpc getDHCPLeases reports the remaining lifetime in seconds.
            expiry: Number.isSafeInteger(d.expires) && d.expires >= 0
              ? Date.now() + d.expires * 1000 : null,
            mac: String(d.macaddr || "").toUpperCase(),
          })) ?? null),extra),
      wifi: previous
        ? previous.wifi
        : wireless
          ? radios(wireless, wstatus)
          : null,
      guard: previous ? previous.guard : await WifiGuard.collect(
        wireless, firewall, wstatus, extra, port => this.rpc("hostapd."+port,"get_clients")
      ),
      blocked: previous ? previous.blocked : blocked,
    };
  }
  async apply(config, operation) {
    if (!this.sid || !this.verified || this.pending)
      throw Error("Сначала обновите состояние роутера.");
    if(this.readOnly)throw Error("Том открыт только для чтения. Повторите проверку.");
    await this.board();
    const staged = await this.rpc("uci", "changes");
    if (Object.values(staged.changes || {}).some((changes) => changes.length))
      throw Error("В этом сеансе остались изменения. Войдите заново.");
    this.review=null;
    this.pending = true;
    try {
      await operation();
      this.appliedConfig = config;
      this.deadline = Date.now() + waitSeconds * 1000;
      await this.rpc("uci", "apply", { rollback: true, timeout: waitSeconds });
    } catch (err) {
      // An unacknowledged apply may already have started the server-side timer.
      try {
        await this.rpc("uci", "revert", { config });
      } catch {
        this.verified = false;
        this.pending = false;
        throw new AuthError(
          "Проверьте связь и войдите через 90 секунд. Применение не подтверждено.",
        );
      }
      this.pending = false;
      throw err;
    }
  }
  async joinNames(rows,ssid) {
    if(rows.length!==2||rows[0].id===rows[1].id||!rows.some(x=>x.band==="2g")||!rows.some(x=>x.band==="5g"))throw Error("Нужны две разные точки доступа");
    for(const row of rows)validateWifi(row,ssid,"",row.enabled);
    return this.apply("wireless",async()=>{
      const raw=await this.config("wireless");
      const fresh=radios(raw);
      for(const row of rows){
        const found=fresh.find(r=>r.id===row.id);
        if(!found||["ssid","device","enabled","shared","encryption","band"].some(k=>row[k]!==found[k]))
          throw Error("Настройки изменились. Обновите панель.");
      }
      this.review=publicChange("wireless",raw,rows.map(row=>({section:row.id,values:{ssid}})));
      for(const row of rows)await this.rpc("uci","set",{config:"wireless",section:row.id,values:{ssid}});
    });
  }
  async setWifi(row, ssid, key, enabled) {
    validateWifi(row, ssid, key, enabled);
    return this.apply("wireless", async () => {
      const raw=await this.config("wireless");
      const fresh = radios(raw).find(
        (w) => w.id === row.id,
      );
      if (
        !fresh ||
        ["ssid", "device", "encryption", "enabled", "radioOff", "shared"].some(
          (k) => row[k] !== fresh[k],
        )
      )
        throw Error("Настройки изменились. Обновите панель.");
      const values = { ssid, disabled: enabled ? "0" : "1" };
      if (key) {
        values.key = key;
        values.encryption = secureModes.includes(row.encryption)
          ? row.encryption
          : "psk2";
      }
      const edits=[{section:row.id,values}];
      if(enabled&&row.radioOff)edits.push({section:row.device,values:{disabled:"0"}});
      this.review=publicChange("wireless",raw,edits);
      await this.rpc("uci", "set", {
        config: "wireless",
        section: row.id,
        values,
      });
      if (enabled && row.radioOff)
        await this.rpc("uci", "set", {
          config: "wireless",
          section: row.device,
          values: { disabled: "0" },
        });
    });
  }
  async block(mac, blocked) {
    if (!validMac(mac)) throw Error("Некорректный MAC.");
    const section = ruleName(mac),
      config = "firewall";
    return this.apply(config, async () => {
      const rules = await this.config(config);
      this.review=publicChange(config,rules,[{section,values:{target:blocked?"REJECT":null,src_mac:blocked?mac:null}}]);
      if (blocked && !rules[section]) {
        await this.rpc("uci", "add", {
          config,
          type: "rule",
          name: section,
          values: {
            name: "Mango " + mac,
            src: "lan",
            dest: "wan",
            proto: "all",
            src_mac: mac,
            target: "REJECT",
          },
        });
      } else if (!blocked && ownRule(rules[section], mac)) {
        await this.rpc("uci", "delete", { config, section });
      } else throw Error("Правило изменено. Проверьте его в LuCI.");
    });
  }
  async resolve(confirm) {
    if (!this.pending || !this.sid) throw Error("Нет изменений.");
    try {
      await this.rpc("uci", confirm ? "confirm" : "rollback");
    } catch (error) {
      if(!confirm) throw error;
      this.uncertain=true;
      throw new AuthError("Ответ на подтверждение потерян. После окончания таймера войдите снова для сверки.");
    }
    this.review=null;
    this.pending = false;
    // rpcd restores the session delta as well as the on-disk configuration.
    if (!confirm) {
      try {
        await this.rpc("uci", "revert", { config: this.appliedConfig });
      } catch {
        throw new AuthError(
          "Откат выполнен. Для сброса черновика войдите заново.",
        );
      }
    }
  }
}
function ownRule(item, mac) {
  return (
    item?.[".type"] === "rule" &&
    item.name === "Mango " + mac &&
    item.src === "lan" &&
    item.dest === "wan" &&
    item.target === "REJECT" &&
    String(item.src_mac).toUpperCase() === mac
  );
}
class Stock {
  async login(token) {
    this.token = token.trim();
  }
  async snapshot() {
    return jsonRequest("/api/status", {
      headers: { Authorization: "Bearer " + this.token },
    });
  }
  async logout() {
    this.token = "";
  }
}
class Demo {
  constructor(stock) {
    this.stock = stock;
    this.state = {
      model: stock ? "Xiaomi BE7000" : "Xiaomi AX3600",
      os: stock ? "Xiaomi · RC06" : "OpenWrt 25.12.7",
      ramTotal: stock ? 1073741824 : 536870912,
      ramUsed: stock ? 409600000 : 223600640,
      uptime: 367912,
      load: 0.24,
      wan: {
        name: "eth1",
        proto: "dhcp",
        ip: "192.0.2.28",
        up: true,
        carrier: !stock || undefined,
        route: true,
        rx: 8654000000,
        tx: 2341000000,
      },
      portSpeed:stock?null:1000,
      prefixes:stock?[]:[{label:"2001:db8:abcd::/56",until:Date.now()+86400000}],
      routes:stock?[{name:"eth1",metric:5},{name:"br-wan",metric:20}]:[],
      devices: [
        "MacBook Pro",
        "iPhone 15 Pro",
        "Samsung TV",
        "iPad Air",
        "PlayStation 5",
        "Pixel 9",
        "Mi Speaker",
        "Lenovo Laptop",
      ].map((name, i) => ({
        name,
        network: "wifi" + (i % 2),
        ip: "192.168.1." + (21 + i),
        expiry: stock ? null : Date.now() + (i + 1) * 3600000,
        mac: "02:AC:F1:29:0B:0" + i,
      })),
      wifi: stock
        ? null
        : ["2g", "5g"].map((band, i) => ({
            id: "wifi" + i,
            ssid: "Mango Home" + (i ? " 5G" : ""),
            band,
            channel: i ? 36 : 6,
            encryption: "sae-mixed",
            enabled: true,
            up: true,
          })),
      blocked: stock ? null : [],
    };
    this.start = Date.now();
  }
  async local(action, args = {}) {
    if (this.stock) throw Error("Только чтение.");
    const now = Math.floor(Date.now() / 1000);
    if (action === "probe")
      return {
        gateway: true,
        route: true,
        balance: args.consent ? { observed: now, kopecks: 25030 } : null,
      };
    if(args.room==="B"){
      this.alternate ||= new Demo(false);
      const value=await this.alternate.local(action,{...args,room:""});
      if(action==="issue"&&value.key)this.startedB=Date.now();
      return {...value,room:"B",limit:2,connected:this.alternate.lease?.until?2:0,bytes:this.startedB?Math.floor((Date.now()-this.startedB)*4000):null};
    }
    if (!this.lease || (this.lease.until && now >= this.lease.until))
      this.lease = { revision: crypto.randomUUID(), until: 0 };
    if (action === "stay") return { ...this.lease };
    if (args.revision !== this.lease.revision) return { problem: "stale" };
    if (action === "reissue") {
      if(this.lease.until<=now+30)return {problem:"date"};
      this.lease.revision=crypto.randomUUID();
      return {...this.lease,key:crypto.randomUUID().replaceAll("-","")};
    }
    if (action === "checkout") {
      this.lease = { revision: crypto.randomUUID(), until: 0 };
      return { ...this.lease };
    }
    if (
      !["issue", "extend"].includes(action) ||
      (action === "extend") !== Boolean(this.lease.until) ||
      !Number.isSafeInteger(args.until) ||
      args.until <= now + 30 ||
      args.until > now + 28 * 86400 ||
      args.until <= this.lease.until
    )
      return { problem: "date" };
    this.lease = { revision: crypto.randomUUID(), until: args.until };
    return action === "issue"
      ? { ...this.lease, key: crypto.randomUUID().replaceAll("-", "") }
      : { ...this.lease };
  }
  sample(t) {
    const wave = (n, f) => Math.pow((1 + Math.cos(n * f)) * 0.5, 3);
    return [
      31 +
        64 * wave(t, 0.24) +
        38 * wave(t + 16, 0.48) +
        17 * Math.sin(t * 0.115) +
        10 * Math.cos(t * 0.67),
      9 + 19 * wave(t + 4, 0.21) + 6 * Math.cos(t * 0.58),
    ];
  }
  async snapshot() {
    const s = structuredClone(this.state),
      dt = (Date.now() - this.start) / 1000;
    if(!this.stock){
      s.profileNet={lan:"192.168.1.0/24",router:"192.168.1.1",external:["eth1","wwan0"],guestBridges:["br-mguest","br-mguest2"],externalNames:["wan","wwan"],tunnels:["wg-home"],offload:false};
      s.telemetry=Telemetry.demoSample(dt,s.devices);
      s.meters=[{name:"eth1",rx:Math.floor(s.wan.rx+dt*7e6),tx:Math.floor(s.wan.tx+dt*2e6)},{name:"wwan0",rx:Math.floor(dt*1e6),tx:Math.floor(dt*75e3)}];
      s.routing={enabled:true,rules:[{ip:s.devices[0].ip,via:"wg-home"}]};
      s.devices=Telemetry.merge(s.devices,s.telemetry);
      s.reservations=s.reservations||[];
    }
    s.uptime += dt;
    s.wan.rx += dt * 7e6;
    s.wan.tx += dt * 2e6;
    return s;
  }
  async joinNames(rows,ssid) {
    for(const row of rows)validateWifi(row,ssid,"",row.enabled);
    this.before=structuredClone(this.state);
    for(const row of rows)this.state.wifi.find(w=>w.id===row.id).ssid=ssid;
  }
  async setWifi(row, ssid, key, enabled) {
    validateWifi(row, ssid, key, enabled);
    this.before = structuredClone(this.state);
    Object.assign(
      this.state.wifi.find((w) => w.id === row.id),
      { ssid, enabled, up: enabled },
    );
  }
  async block(mac, blocked) {
    this.before = structuredClone(this.state);
    this.state.blocked = blocked
      ? [...this.state.blocked, mac]
      : this.state.blocked.filter((m) => mac !== m);
  }
  async resolve(confirm) {
    if (!confirm) this.state = this.before;
    this.before = null;
  }
}
