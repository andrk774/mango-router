"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const measurements = require("../web/measurements.js");
const { observe, decide } = require("../tools/modem-guard.cjs");

function example(key) {
  return structuredClone(measurements.cases.get(key).example);
}

function calculate(key, input) {
  return measurements.evaluate(key, JSON.stringify(input));
}

const phone = Object.assign(example("cell"), {
  sequence: 1, error: "", pinRejected: false, simReady: true, remaining: 3, attempts: 0,
});
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mango-modem-"));
const file = path.join(dir, "state.json");
const input = path.join(dir, "input.json");

// Each invocation reads the journal in a new process, as on an operator login.
function cli(record, options = [], success = true) {
  fs.writeFileSync(input, JSON.stringify(record));
  const command = path.join(__dirname, "../tools/modem-guard.cjs");
  const result = spawnSync(process.execPath, [command, file, input, ...options], { encoding:"utf8" });
  assert.equal(result.status, success ? 0 : 1, result.stderr);
  if (!success) {
    assert.equal(result.stdout, "");
    assert.doesNotMatch(result.stderr, /REDACT/);
    return;
  }
  return JSON.parse(result.stdout);
}

try {
  cli(phone, [], false);
  const first = cli(phone, ["--bind"]);
  assert.equal(first.retryLink, true);
  assert.equal(first.port, "usb2");
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  cli(phone, ["--bind"], false);
  const failure = { ...phone, sequence: 2, remaining: 2, pinRejected: true, error:"PIN", simReady:false };
  assert.deepEqual(cli(failure), {
    sequence: 2, blockedAt: 2, port:"usb2", moved: false, retryLink:false,
    reason:"остановлено · PIN проверяет владелец",
  });
  const missing = { ...phone, sequence:3, remaining:2, ports:[] };
  assert.equal(cli(missing).retryLink, false);
  const foreign = { ...phone.ports[0], device:"other" };
  const mine = { ...phone.ports[0], port:"usb8" };
  const reconnect = { ...missing, sequence:4, ports:[foreign, mine] };
  const actual = cli(reconnect);
  assert.equal(actual.port, "usb8");
  assert.equal(actual.moved, true);
  assert.equal(actual.retryLink, false);
  assert.equal(actual.blockedAt, 2);
  cli(reconnect, ["--confirm","2"], false); // same sequence
  cli({ ...reconnect, sequence:5, ports:[foreign] }, ["--confirm","2"], false);
  cli({ ...reconnect, sequence:5, device:"other" }, [], false);
  assert.equal(cli({ ...reconnect, sequence:5, remaining:1 }).blockedAt, 5);
  cli({ ...reconnect, sequence:6 }, ["--confirm","2"], false);
  assert.equal(cli({ ...reconnect, sequence:6 }, ["--confirm","5"]).retryLink, true);
  const exhausted = cli({ ...reconnect, sequence:7, remaining:0 });
  assert.equal(exhausted.retryLink, false);
  assert.match(exhausted.reason, /оператор/);
  cli({ ...reconnect, sequence:8, pin:"REDACT" }, [], false);
  assert.doesNotMatch(fs.readFileSync(file,"utf8"), /REDACT|samples|driver/);
  fs.writeFileSync(file + ".lock", "busy");
  cli({ ...reconnect, sequence:8 }, [], false);
  fs.unlinkSync(file + ".lock");
  assert.equal(cli({ ...reconnect, sequence:8 }).blockedAt, 7);
  fs.writeFileSync(file, "null");
  assert.throws(() => observe(file, reconnect, {bind:true}));
  fs.writeFileSync(file, "{");
  cli(reconnect, ["--bind"], false);

  const state = decide(null, phone, { bind:true }).state;
  for (const ports of [
    [], [foreign], [mine, mine], [mine, { ...mine, profile:"other", port:"usb9" }],
    [foreign, { ...mine, port:foreign.port }], [{ ...mine, profile:"sim2" }],
  ]) {
    const result = decide(state, { ...phone, sequence:2, ports }).result;
    assert.equal(result.retryLink, false);
    assert.equal(result.port, null);
  }
  assert.equal(calculate("cell", { ...phone, device:undefined })["Повтор связи"], false);
  assert.equal(calculate("cell", { ...phone, simReady:false })["Повтор связи"], false);
  assert.equal(calculate("cell", { ...phone, session:true })["Повтор связи"], false);
  assert.equal(calculate("cell", { ...phone, attempts:3 })["Повтор связи"], false);
  // Exercise the optional synchronous adapter entirely in memory. No hardware
  // operations are defined by the CLI. Only the exact bound tuple may resume.
  const disk = path.join(dir, "virtual.json");
  const slots = [foreign, mine], commands = [];
  const usb = {
    enumerate:() => slots,
    resume:command => {
      commands.push(command);
      assert.deepEqual(Object.keys(command).sort(), ["device","port","profile","sequence"]);
      assert.ok(slots.some(p => Object.entries(p).every(([k,v]) => command[k] === v)));
      assert.equal(JSON.parse(fs.readFileSync(disk)).blockedAt, command.sequence);
      return "connected";
    },
  };
  observe(disk, phone, {bind:true});
  const apply = (sequence,extra={},options={}) =>
    observe(disk, { ...phone, ports:slots.slice(), sequence, ...extra }, options, usb);
  assert.equal(apply(2).restored, true);
  assert.equal(commands.length,1);
  assert.equal(commands[0].port,"usb8");
  assert.throws(() => apply(2));
  const obsolete = slots.slice();
  slots[1] = { ...mine, port:"usb9" };
  assert.equal(apply(3, {ports:obsolete}).retryLink,false);
  assert.equal(commands.length,1);
  usb.resume = () => { throw Error("lost result"); };
  assert.throws(() => apply(4),/lost result/);
  assert.equal(apply(5).blockedAt,4);
  let tries = 0;
  usb.resume = () => { tries++; return "sim-rejected"; };
  assert.equal(apply(6,{}, {confirm:4}).blockedAt,6);
  for(let seq=7;seq<15;seq++) assert.equal(apply(seq).retryLink,false);
  assert.equal(tries,1);
  console.log("PASS 1424/1428 · rejection, owner action, relogin, USB renumbering and ambiguous devices");
} finally {
  fs.rmSync(dir, { recursive:true, force:true });
}

const dns = example("dns");
dns.now = 1800000000;
dns.reference = dns.now;
dns.answers[0].periods = [[dns.now, dns.now+1],[dns.now-1, dns.now]];
function checkTime(input) {
  return calculate("dns", input);
}
const periods = report => report["Ответы"][0]["Сроки DNSSEC"];
assert.deepEqual(periods(checkTime(dns)), [
  { Часы:"в срок", Эталон:"в срок" }, { Часы:"в срок", Эталон:"в срок" },
]);
const late = checkTime({ ...dns, now:dns.now+1 });
assert.equal(late["Сдвиг, с"], 1);
assert.equal(late["Сначала"], "синхронизируйте часы");
assert.equal(periods(late)[1]["Часы"], "истёк");
assert.equal(periods(checkTime({ ...dns, now:dns.now-1 }))[0]["Часы"], "рано");
const noRef = checkTime({ ...dns, reference:null });
assert.equal(periods(noRef)[0]["Эталон"], null);
assert.equal(noRef["Сначала"], "уточните время");
assert.equal(checkTime({ ...dns, clockOK:false })["Сначала"], "синхронизируйте часы");
const backwards = checkTime({ ...dns, now:10, reference:10 });
assert.equal(backwards["Сначала"], "синхронизируйте часы");
assert.equal(backwards["Ответы"][0]["TTL осталось"], null);
dns.answers[0].periods = [[dns.now-3600,dns.now+3600]];
assert.equal(checkTime({ ...dns, now:dns.now+300 })["Сначала"], "сверьте ответы");
assert.equal(checkTime({ ...dns, now:dns.now-301 })["Сначала"], "синхронизируйте часы");
const saved = Date.now;
try {
  Date.now = () => (dns.now+700) * 1000;
  assert.equal(checkTime({ ...dns, reference:"viewer" })["Сдвиг, с"], -700);
} finally { Date.now = saved; }
dns.answers[1].periods = [[dns.now-1, dns.now]];
dns.query = dns.answers[0].q = "private.home.arpa";
assert.equal(checkTime({ ...dns, now:dns.now+1 })["Сначала"], "сверьте ответы");
for (const interval of [[2,0],[2,2],[1],[1,2,3],[-1,5],[1.2,5],"1,2"]) {
  dns.answers[0].periods = [interval];
  assert.throws(() => checkTime(dns));
}
console.log("PASS 1445 · supplied time bounds, independent clock, drift, missing evidence and internal-only answers");
