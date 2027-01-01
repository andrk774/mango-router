const fs = require("node:fs"),
  assert = require("node:assert/strict"),
  vm = require("node:vm");
const context = vm.createContext({
  NetworkPlan: require("../web/planner-core"),
  TextEncoder,
});
const scope = vm.runInContext(
  ["api", "telemetry", "accounting", "companion", "policies"]
    .map((name) =>
      fs.readFileSync(__dirname + "/../web/" + name + ".js", "utf8"),
    )
    .join("\n") + "\n({Telemetry,Companion,Policies,OpenWrt,Accounting})",
  context,
);
const { Telemetry: T, Companion: B, Policies: P, OpenWrt } = scope;
const mac = "02:00:00:00:00:31",
  ip = "192.168.1.55";
const a = {
  cpu: { cpu0: [10, 4] },
  neighbors: [{ mac, ip }],
  ports: { [mac]: { port: "lan2", speed: 100 } },
  channels: [{ ap: "w0", stats: { mhz: 2437, active: 100, busy: 20, tx: 15 } }],
  stations: [
    {
      mac,
      ap: "w0",
      stats: { rx: 10, tx: 20, sent: 0, retries: 0, rxUS: 100, txUS: 200 },
    },
  ],
};
const b = structuredClone(a);
b.channels[0].stats = { mhz: 2437, active: 200, busy: 90, tx: 45 };
b.stations[0].stats = {
  rx: 40,
  tx: 30,
  sent: 85,
  retries: 15,
  rxUS: 200,
  txUS: 300,
};
b.cpu.cpu0 = [110, 74];
const m = T.compare(b, a);
assert.equal(m.cores[0][1], 30);
assert.deepEqual([...m.channels[0].air], [70, 30]);
assert(m.clients[0].warn);
assert.equal(m.clients[0].us, 200);
assert.equal(m.clients[0].bytes, 40);
assert.equal(T.compare(a, b).channels[0].air, null);
assert.equal(T.compare(a, b).clients[0].share, null);
assert.equal(T.compare(a, null).clients[0].share, null);
assert(
  T.tunnels(
    { wg: [{ name: "wg0", up: false, peers: [10], rx: 1, tx: 2 }] },
    20,
  )[0].includes("выключен · последний обмен 10 с назад"),
);
assert.match(
  T.tunnels({ wg: [{ name: "wg1", up: true, peers: [0] }] }, 20)[0],
  /включён · обмена ещё нет/,
);
const leases = [{ mac, ip }];
const merged = T.merge(leases, a);
assert.equal(merged.length, 1);
assert.equal(T.reason(merged[0]), "DHCP · ARP · Wi-Fi · w0");
assert.equal(
  T.reason(T.merge(leases, { ports: a.ports })[0]),
  "DHCP · FDB · lan2 · 100 Мбит/с",
);
assert.equal(T.merge(null, { neighbors: a.neighbors })[0].ip, ip);
assert.equal(
  T.reservations({
    a: { ".type": "host", ip, mac: [mac] },
    b: { ".type": "host", ip: "invalid" },
  }).length,
  1,
);
assert.throws(() => B.read('{"type":"mango-outage-v1","start":9,"end":2}'));
assert.throws(() =>
  B.read('{"type":"mango-plan-v1","down":1,"up":1,"key":true}'),
);
const plan = B.read('{"type":"mango-plan-v1","down":100,"up":50}');
const text = B.report(
  plan,
  "2024-02-29;80;45\n2024-02-29;90;50\n2024-03-01;100;45",
);
assert.match(text, /92.50 \(92.5%\)/);
assert.throws(() => B.report(plan, "2025-02-29;80;45"));
assert.throws(() => B.note(1));
assert.match(B.note(Math.floor(Date.now() / 1000) + 86400), /mango-guest-v1/);
const net = {
  lan: "192.168.1.0/24",
  router: "192.168.1.1",
  external: ["eth1", "wwan0"],
  externalNames: ["wan", "wwan"],
  tunnels: ["wg-home"],
  offload: false,
};
const f = P.demoConfig;
const dns = { kind: "dns", label: "office", target: ip },
  cfg = f("dhcp");
const preview = P.build(dns, cfg, net);
assert.equal(preview[0].values.name, "office.home.arpa");
assert.throws(() => P.build({ ...dns, target: "192.168.88.1" }, cfg, net));
assert.throws(() => P.build({ ...dns, label: "bad /name" }, cfg, net));
const family = { kind: "family", macs: mac, resolver: "9.9.9.9" };
assert.equal(P.build(family, cfg, net)[0].values.dhcp_option[0], "6,9.9.9.9");
const match = P.build(family, cfg, net)[1];
assert.equal(match.type, "mac");
assert.equal(match.values.networkid, "mango_family");
assert.throws(() =>
  P.build(family, { ...cfg, one: { ".type": "mac", mac } }, net),
);
assert.throws(() =>
  P.build(family, { ...cfg, one: { ".type": "host", mac } }, net),
);
const rules = f("firewall");
assert.equal(
  P.build({ kind: "printer", macs: mac, target: "192.168.2.55" }, rules, net)[0]
    .values.dest_port,
  "631",
);
assert.throws(() =>
  P.build({ kind: "printer", macs: mac, target: ip }, rules, net),
);
assert.equal(
  P.build({ kind: "things", macs: mac, target: ip }, rules, net)[0].values
    .dest_port,
  "8883",
);
const speed = {
  kind: "speed",
  dev: "eth1",
  upload: "22000",
  download: "95555",
};
const edit = P.build(speed, {}, net)[0],
  current = { [edit.section]: { ".type": "queue", ...edit.values } };
assert.equal(
  P.build({ ...speed, upload: "10000", download: "" }, current, net)[0].values
    .download,
  "95555",
);
assert.equal(edit.values.iqdisc_opts, "nat dual-dsthost");
assert.equal(edit.values.eqdisc_opts, "nat dual-srchost");
assert.throws(() => P.build(speed, {}, { ...net, offload: true }));
assert.throws(() => P.build({ ...speed, dev: "br-lan" }, {}, net));
const vpn = {
  kind: "vpn",
  wg: "wg-home",
  work: true,
  fallback: "block",
  ips: ip,
};
assert.equal(P.build(vpn, f("pbr"), net)[0].values.enabled, "1");
assert.throws(() => P.build({ ...vpn, fallback: "wan" }, f("pbr"), net));
const reserve = {
  kind: "reserve",
  cost: true,
  ips: ip,
  mobile: "wwan",
  stability: "120",
};
const changes = P.build(reserve, f("mwan3"), net);
assert.equal(changes[0].values.up, "25");
assert.equal(changes[0].values.initial_state, "offline");
const tracking = (settings) => {
  const data = f("mwan3");
  Object.assign(data.wan, settings);
  return P.build(reserve, data, net)[0].values;
};
assert.equal(tracking({ interval: undefined }).up, "13");
assert.equal(tracking({ recovery_interval: "7" }).up, "19");
assert.throws(() => tracking({ family: "ipv6" }));
assert.throws(() => tracking({ reliability: "0" }));
assert.throws(() => tracking({ reliability: "2" }));
assert.throws(() => tracking({ track_ip: "192.0.2.1" }));
assert.throws(() =>
  P.build(reserve, {
    ...f("mwan3"),
    old: { ".type": "rule", enabled: "0", use_policy: "balanced" },
  }, net),
);
assert.equal(changes.at(-1).values.use_policy, "mango_main");
assert.equal(changes.at(-2).values.src_ip, ip + "/32");
assert.throws(() => P.build({ ...reserve, cost: false }, f("mwan3"), net));
(async () => {
  const backend = new OpenWrt(),
    calls = [];
  backend.verified = true;
  backend.sid = "test";
  backend.snapshot = async () => ({ profileNet: net });
  backend.board = async () => ({});
  backend.config = async () => cfg;
  backend.rpc = async (obj, cmd, args) => {
    calls.push([obj, cmd, args]);
    return {};
  };
  const before = P.capture(cfg, preview);
  await P.commit(backend, dns, preview, before);
  assert.deepEqual(
    calls.map((c) => c[1]),
    ["changes", "add", "apply"],
  );
  assert.equal(calls[2][2].rollback, true);
  assert.equal(calls[2][2].timeout, 90);
  await backend.resolve(false);
  assert.deepEqual(
    calls.slice(-2).map((c) => c[1]),
    ["rollback", "revert"],
  );
  cfg.host = { ".type": "domain", name: "office.home.arpa" };
  await assert.rejects(() => P.commit(backend, dns, preview, before));
  assert.equal(calls.filter((c) => c[1] === "apply").length, 1);
  // Verification at the UCI boundary. Do not connect to a real router.
  async function send(input, data) {
    backend.config = async () => data;
    const edits = P.build(input, data, net),
      old = P.capture(data, edits);
    const start = calls.length;
    await P.commit(backend, input, edits, old);
    const staged = calls.slice(start);
    assert.equal(staged.at(-1)[1], "apply");
    assert.equal(staged.at(-1)[2].rollback, true);
    await backend.resolve(true);
    assert.equal(calls.at(-1)[1], "confirm");
    return staged.filter((c) => ["set", "add"].includes(c[1])).map((c) => c[2]);
  }
  const changed = await send(
    { ...speed, upload: "17000", download: "" },
    current,
  );
  assert.equal(changed[0].values.download, "95555");
  assert.equal(changed[0].values.upload, "17000");
  const work = await send({ ...vpn, ips: ip + " 192.168.1.42" }, f("pbr"));
  assert.equal(work[0].values.enabled, "1");
  const activePbr = {
    ...f("pbr"),
    mango_work: { ".type": "policy", ...work[0].values },
  };
  const off = await send(
    { ...vpn, work: false, ips: ip + " 192.168.1.42" },
    activePbr,
  );
  assert.equal(off[0].section, "mango_work");
  assert.equal(off[0].values.enabled, "0");
  assert.equal(off[0].values.src_addr, work[0].values.src_addr);
  const permitted = await send(reserve, f("mwan3"));
  assert.equal(permitted.at(-1).values.src_ip, "192.168.1.0/24");
  assert.equal(permitted.at(-2).values.src_ip, ip + "/32");
  console.log(
    "PASS typed UCI previews, conflict guard, automatic rollback request, telemetry and bot records",
  );
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});

const A = scope.Accounting,
  journal = A.ledger();
const today = new Date(2026, 11, 31, 23, 10).valueOf();
const snap = (rx) => ({
  uptime: 999,
  meters: [
    { name: "eth1", rx, tx: 1 },
    { name: "lte", rx: 2 * rx, tx: 1000 },
  ],
  telemetry: { stations: [{ mac, ap: "wlan0", stats: { rx: 1, tx: rx } }] },
});
const planA = {
  limit: 100,
  bill: 31,
  night: true,
  begin: 23 * 60,
  end: 360,
  operator: 0,
};
journal.start(snap(1), today);
journal.set("eth1", planA, today);
journal.set("lte", { ...planA, night: false, bill: 1 }, today);
assert.equal(journal.observe(snap(42), today + 30000).length, 2);
assert.equal(journal.observe(snap(43), today + 60000).length, 0);
assert.equal(journal.observe(snap(54), today + 90000).length, 1);
assert.equal(journal.summary("eth1", today).free, 53);
assert.equal(journal.summary("eth1", today).paid, 0);
assert.equal(journal.summary("lte", today).left, 0);
assert.notEqual(
  journal.summary("eth1", today).to,
  journal.summary("lte", today).to,
);
assert.equal([...journal.records.values()].find((r) => r.id === mac).rx, 53);
journal.observe(snap(34), today + 120000);
journal.observe(snap(890), today + 8 * 3600000);
assert.equal(journal.summary("eth1", today).free, 53);
assert.equal(journal.observe(snap(950), today + 8 * 3600000 + 30000).length, 4);
const cfgRouting = {
  main: { ".type": "pbr", enabled: "1" },
  work: { ".type": "policy", src_addr: ip, interface: "wg0" },
};
assert.match(A.path({ routing: A.routing(cfgRouting) }, { ip }), /wg0/);
cfgRouting.work.dest_port = "22";
assert(A.routing(cfgRouting).unknown);
console.log(
  "PASS accounting boundaries, client figures, resets, notifications and PBR",
);

const guestCfg = {
  kind: "guest",
  bridge: "br-mguest",
  download: "85000",
  upload: "42000",
  downloadTotal: "100000",
  uploadTotal: "50000",
  downloadReserve: "13000",
  uploadReserve: "5000",
};
const guestNet = { guestBridges: ["br-mguest"] };
const guestQueue = P.build(guestCfg, {}, guestNet)[0].values;
assert.equal(guestQueue.iqdisc_opts, "dual-srchost");
assert.equal(guestQueue.eqdisc_opts, "dual-dsthost");
assert.throws(() => P.build({ ...guestCfg, download: "95000" }, {}, guestNet));
assert.throws(() => P.build(guestCfg, {}, {}));
assert.throws(() => P.build(guestCfg, {}, { ...guestNet, offload: true }));
assert.match(
  JSON.stringify(P.build(guestCfg, {}, guestNet)),
  /"upload":"85000"/,
);
{
  const short=A.ledger(2);
  short.start(snap(1),today);
  short.set("eth1",planA,today);
  short.set("lte",planA,today);
  short.observe(snap(2),today+1000);
  assert.equal(short.summary("eth1",today).incomplete,true);
  assert.equal(short.summary("lte",today).incomplete,false);
  assert.equal(short.summary("eth1",today+32*86400000).incomplete,false);
}
