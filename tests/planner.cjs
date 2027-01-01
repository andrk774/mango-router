const assert = require("node:assert/strict");
const m = require("../web/planner-core.js");
assert.equal(m.ip("255.255.255.255"), 2 ** 32 - 1);
for (const candidate of [
  "100.1.1",
  "08.2.3.2",
  "1.1.1.1:53",
  "::1",
  "127.0.0.256",
])
  assert.throws(() => m.ip(candidate));
const subnet = m.network("192.168.10.231/23");
assert.equal(subnet.base, m.ip("192.168.10.0"));
assert.equal(subnet.end, m.ip("192.168.11.255"));
const params = {
  lan: "192.168.2.0/24",
  router: "192.168.2.1",
  first: "192.168.2.2",
  last: "192.168.2.254",
  reserved: "192.168.2.3;A\n192.168.2.3;B",
  clients: [
    { ip: "192.168.2.3", mac: "a" },
    { ip: "192.168.2.2", mac: "b", expiry: 500 },
  ],
  now: 500,
};
const pool = m.pool(params);
assert.equal(pool.used, 1);
assert.equal(pool.total, 253);
assert.equal(pool.conflicts[0][1].size, 2);
for (const candidate of [
  "192.168.2.1",
  "192.168.2.255",
  "192.168.2.3",
  "192.168.3.2",
])
  assert(!m.pool({ ...params, candidate }).allowed);
assert.equal(m.pool({ ...params, now: 300 }).used, 2);
assert.equal(m.dnsName("Office"), "office.home.arpa");
assert.throws(() => m.dnsName("office.com"));
const days = [true, false, false, false, false, false, false];
const night = new Date(2026, 0, 6, 1, 0);
assert.equal(m.access(days, "23:00", "04:00", night, 0).active, true);
night.setHours(4);
assert.equal(m.access(days, "23:00", "04:00", night, 0).active, false);
assert.equal(
  m.access(days, "23:00", "04:00", night, +night + 100).active,
  true,
);
assert.equal(m.access(days, "23:00", "04:00", night, +night).active, false);
const survey = m.survey(
  "1;300;200;40\n1;200;100;20\n6;100;61;12\n11;500;0;0",
  "1,6",
);
assert.equal(survey.ranking[0].channel, 1);
assert.equal(survey.ranking[0].busy, 300);
assert.throws(() => m.survey("1;100;20;21", "1"));
assert.throws(() => m.survey("1;100;101;1", "1"));
assert.deepEqual(
  m.clientsRF("a;10;2;20;30;2;1\nb;100;15;20;20;6;4").map((c) => c.high),
  [true, false],
);
assert.equal(
  m.rooms(
    [
      { id: "a", room: "x", phase: 0, signal: -65 },
      { id: "a", room: "x", phase: 1, signal: -62 },
      { id: "b", room: "x", phase: 1, signal: -50 },
    ],
    "a",
  )[0].delta,
  3,
);
const day = m.date;
assert.throws(() => day("2023-02-29"));
assert.equal(m.iso(m.period(day("2024-02-01"), 31, "last").to), "2024-02-29");
assert.equal(m.iso(m.period(day("2023-02-01"), 31, "next").to), "2023-03-01");
assert.equal(m.iso(m.period(day("2023-03-01"), 31, "next").from), "2023-03-01");
const now = day("2026-04-05");
const entries = m.journal(
  "2026-04-03 10:00;A;phone;2;1\n2026-04-03 23:15;A;phone;7;1\n2026-04-05 10:00;A;phone;1;0\n2026-03-01 10:00;A;phone;4;1",
  now,
);
const tariff = {
  bill: 1,
  limit: 6,
  short: "last",
  night: true,
  begin: "23:00",
  end: "06:00",
  complete: true,
};
const plan = m.usage(entries, now, "A", tariff);
assert.equal(plan.days, 1);
assert.equal(plan.free, 8);
assert.equal(plan.paid, 4);
assert.equal(plan.remaining, 2 / 3);
assert.equal(m.usage(entries, now, "B", tariff).remaining, null);
assert.equal(
  m.usage(entries, now, "A", { ...tariff, complete: false }).remaining,
  null,
);
assert.equal(m.series(entries, "month", 1, "phone", now).bins[0].rx, 4);
const reserve = {
  policy: "cap",
  up: true,
  reserveActive: true,
  stable: 29,
  hold: 30,
  limit: 5,
  paid: 4,
  selected: true,
};
assert.equal(m.failover(reserve), "reserve");
assert.equal(m.failover({ ...reserve, stable: 30 }), "main");
assert.equal(m.failover({ ...reserve, paid: 5 }), "deny");
assert.equal(m.failover({ ...reserve, selected: false }), "deny");
assert.equal(m.failover({ ...reserve, policy: "" }), "choose");
const lines = "A;work;10;90;1\nB;work;10;90;10\nC;NAS;40;80;3";
assert.equal(m.distribute(45, lines, "", "", 100).deficit, 5);
assert.deepEqual(
  m.distribute(100, lines, "", "C", 10).list.map((x) => x.rate),
  [45, 45, 10],
);
assert.deepEqual(
  m.distribute(100, lines, "A", "C", 10).list.map((x) => x.rate),
  [60, 30, 10],
);
assert.equal(m.latency("10 20 6 11"), 10.5);
assert.throws(() => m.latency("10 20"));
const links = m.links("office;up;3600;10;30");
const policies = m.policies(
  "work;192.168.1.11/32;0.0.0.0/0;office;deny;07:00;20:00\nwork;192.168.1.0/24;0.0.0.0/0;wan;wan;00:00;00:00",
  links,
);
const request = {
  profile: "work",
  minute: 550,
  source: "192.168.1.11",
  target: "203.0.113.4",
  local: ["192.168.1.0/24"],
  links,
  policies,
};
assert.equal(m.decide(request).route, "office");
assert.equal(m.decide(request).matches.length, 2);
assert.equal(m.decide({ ...request, minute: 20 * 60 }).route, "wan");
assert.equal(m.decide({ ...request, profile: "home" }).route, "wan");
assert.equal(m.decide({ ...request, target: "192.168.1.3" }).route, "lan");
assert.equal(
  m.decide({ ...request, links: m.links("office;down;-;1;2") }).route,
  "deny",
);
console.log(
  "Planner calculations, conflicts, billing, failover and routing OK",
);
for (const suffix of ["24.0", "24,0", "024", " 24", "-0"])
  assert.throws(() => m.network("10.0.0.0/"+suffix));
const fractions = Array.from({length:10}, () =>
  ({at:now, plan:"B", rx:.1, tx:0, minute:0}));
for (const [limit, count] of [[1,10],[.3,3],[.5,5]]) {
  const current=m.usage(fractions.slice(0,count), now, "B", {bill:1,limit});
  assert.equal(current.paid,limit);
  assert.equal(current.left,0);
  assert.deepEqual(current.thresholds,[50,80,100]);
  assert.equal(m.failover({policy:"cap",selected:true,paid:current.paid,limit}),"deny");
}
assert.deepEqual(m.usage(fractions.slice(0,8),now,"B",{bill:1,limit:1}).thresholds,[50,80]);
assert.deepEqual(m.usage(fractions.slice(0,9),now,"B",{bill:1,limit:.900000001}).thresholds,[50,80]);
