"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");
const { prepare, transfer } = require("../tools/room-transfer.cjs");
const root = path.resolve(__dirname, "..");

const now = 1893492000, until = now+600;
const oldRecord = {
  code:"R1", revision:1, room:"A", cancelled:false, start:now-10, end:until, guests:2, limit:3,
};
const newRecord = { ...oldRecord, revision:2, room:"B" };
const sourceLease = "a".repeat(32), targetLease = "b".repeat(32);
const plans = [
  { schema:"hotel-plan-1", changes:[oldRecord] },
  { router:{ schema:"hotel-plan-1", changes:[newRecord] } },
];
const request = { now, plans, cleanup:30, previous:1, revision:2, code:"R1", sourceLease, targetLease };

function desk(options = {}) {
  const log = [];
  const A = { revision:sourceLease, until, limit:3, connected:1 };
  const B = { revision:targetLease, until:0, room:"B", limit:3, connected:0 };
  async function call(method, args) {
    log.push(method);
    const point = method.startsWith("desk_a_") ? A : B;
    if (method.endsWith("_stay")) {
      assert.deepEqual(args,{});
      return { ...point };
    }
    if (method === "desk_b_issue") {
      assert.deepEqual(args,{ revision:targetLease, until });
      Object.assign(point,{ revision:"c".repeat(32), until, connected:1 });
      options.afterIssue?.(A,B);
      return { ...point, key:"do-not-print" };
    }
    assert.equal(method,"desk_a_checkout");
    assert.equal(args.revision, A.revision);
    assert.equal(B.until, until);
    assert.ok(B.connected && !B.pending);
    Object.assign(A,{ revision:"d".repeat(32), until:0, connected:0 });
    options.afterClose?.(A,B);
    return { ...A };
  }
  return { A,B,log,call };
}

const run = (mock, input=request) => transfer(input, mock.call, () => now);

async function verify() {
  const plan = prepare(request, now);
  assert.equal(plan.from,"A");
  assert.equal(plan.to,"B");
  assert.equal(plan.until,until);
  for (const invalid of [
    { room:"A" }, { room:"C" }, { cancelled:true }, { revision:3 }, { start:now+1 },
    { end:until+100 }, { guests:3 }, { limit:4 }, { room:" B" },
  ]) {
    const sample = structuredClone(request);
    Object.assign(sample.plans[1].router.changes[0], invalid);
    assert.throws(() => prepare(sample, now));
  }
  for (const invalid of [
    { ...oldRecord, room:"B", code:"OTHER" },
    { ...oldRecord, code:"OTHER" },
    { ...oldRecord, room:"A", code:"OTHER", start:until+29, end:until+100 },
    { code:"R1", revision:3, cancelled:true },
    { ...oldRecord, room:"C" }, // conflicting old revision after the new one
  ]) {
    const sample = structuredClone(request);
    sample.plans[1].router.changes.push(invalid);
    assert.throws(() => prepare(sample, now));
  }
  assert.throws(() => prepare(request, until-30));
  const skipped = structuredClone(request);
  skipped.plans[1].router.changes[0].revision = skipped.revision = 3;
  assert.throws(() => prepare(skipped,now));
  const success = desk();
  const report = await run(success);
  assert.deepEqual(success.log, ["desk_a_stay","desk_b_stay","desk_b_issue","desk_a_stay",
    "desk_b_stay","desk_a_checkout","desk_a_stay","desk_b_stay"]);
  assert.equal(report.status, "moved");
  assert.doesNotMatch(JSON.stringify(report), /do-not-print/);
  assert.equal(success.A.until,0);
  assert.equal(success.B.until,until);
  await assert.rejects(run(success)); // stale replay
  assert.equal(success.log.filter(v => v.endsWith("issue")).length,1);

  for (const alter of [
    (a,b) => b.pending=true, (a,b) => b.limit=2, (a,b) => b.room="A",
    (a,b) => b.until=until-1, (a,b) => b.problem="busy",
    (a,b) => a.revision="f".repeat(32), (a,b) => a.until=until+1,
    () => { throw Error("lost issue acknowledgement"); },
  ]) {
    const fault = desk({afterIssue:alter});
    await assert.rejects(run(fault));
    assert.ok(!fault.log.includes("desk_a_checkout"));
  }
  const wrong = desk();
  wrong.B.until=until;
  await assert.rejects(run(wrong));
  assert.ok(!wrong.log.includes("desk_b_issue"));
  const slow = desk();
  let tick = 0;
  await assert.rejects(transfer(request,slow.call, () => ++tick<9?now:now+31));
  assert.ok(!slow.log.includes("desk_a_checkout"));
  const rewind = desk();
  const times = [now, now+4, now+3];
  await assert.rejects(transfer(request,rewind.call, () => times.shift() ?? now));
  assert.deepEqual(rewind.log,["desk_a_stay"]);

  const wait = desk({afterIssue:(a,b)=> b.connected=0});
  const { pending, status } = await run(wait);
  assert.equal(status,"waiting");
  assert.equal(wait.A.until,until);
  assert.doesNotMatch(JSON.stringify(pending), /do-not-print/);
  wait.B.connected=1;
  for (const bad of [{ code:"OTHER" }, { revision:4 }, { issued:"d".repeat(32) }]) {
    await assert.rejects(run(wait,{ ...request, pending:{...pending, ...bad} }));
    assert.equal(wait.A.until,until);
  }
  assert.equal((await run(wait, { ...request, pending })).status,"moved");
  assert.equal(wait.log.filter(v=>v.endsWith("issue")).length,1);
  assert.equal(wait.log.filter(v=>v.endsWith("checkout")).length,1);
  const uncertain = desk({ afterClose: () => { throw Error("lost checkout reply"); } });
  await assert.rejects(run(uncertain));
  assert.equal(uncertain.log.filter(v=>v.endsWith("checkout")).length,1);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mango-transfer-pipe-"));
  try {
    const source = path.join(dir, "request.json");
    const start = Math.floor(Date.now()/1000);
    const live = structuredClone(request);
    for (const entry of live.plans) {
      Object.assign((entry.router || entry).changes[0], { start:start-10, end:start+600 });
    }
    fs.writeFileSync(source,JSON.stringify(live));
    for(const input of ["", "bad JSON hidden", '{"id":2,"reply":{"key":"hidden"}}\n']) {
      const result = spawnSync(process.execPath,[path.join(root,"tools/room-transfer.cjs"),source,"--pipe"],
        {encoding:"utf8", input, timeout:4000});
      assert.equal(result.status,1);
      assert.equal(JSON.parse(result.stdout).method,"desk_a_stay");
      assert.doesNotMatch(result.stdout+result.stderr,/hidden/);
    }
  } finally {
    fs.rmSync(dir,{recursive:true,force:true});
  }
  console.log("PASS 1503 · transfer order, scope, availability, stale revisions, conflicts, confirmation, resume, timeout");
}

function goIntegration() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "mango-transfer-"));
  try {
    const overlay = path.join(temp, "overlay.json");
    fs.writeFileSync(overlay, JSON.stringify({ Replace:{
      [path.join(root,"guest/room_transfer_test.go")]:path.join(__dirname,"room_transfer_test.go.in"),
    } }));
    execFileSync("go", ["test", "-count=1", "-overlay="+overlay, "./guest", "-run", "TestDeskMove", "-v"],
      { cwd:root, stdio:"inherit", env:{...process.env, GOPROXY:"off"} });
  } finally {
    fs.rmSync(temp,{recursive:true,force:true});
  }
}

function travelIntegration() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "mango-stay-"));
  try {
    const field = path.join(root,"../mango-travel/tools/field_visit.py");
    function hotel(record) {
      const source = path.join(temp, "hotel.json");
      const local = ts => new Date(ts*1000).toISOString().replace(".000Z","+00:00");
      const booking = { ...record, arrival:local(record.start), departure:local(record.end),
        zone:"UTC", status:"confirmed", person:"NOT_EXPORTED" };
      fs.writeFileSync(source, JSON.stringify({ reservations:[booking], windows:[], measurements:[] }));
      return JSON.parse(execFileSync("python3", [field, "hotel", source], {encoding:"utf8"}));
    }
    const source = path.join(temp, "request.json");
    fs.writeFileSync(source, JSON.stringify({ ...request, plans:[hotel(oldRecord), hotel(newRecord)] }));
    const report = execFileSync(process.execPath, [path.join(root,"tools/room-transfer.cjs"),source], {encoding:"utf8"});
    assert.deepEqual(JSON.parse(report).result, prepare(request, now));
    assert.doesNotMatch(report,/NOT_EXPORTED|sourceLease|targetLease/);
    console.log("PASS Mango Travel export → Router → offline move plan");
  } finally {
    fs.rmSync(temp,{recursive:true,force:true});
  }
}

verify().then(() => {
  if (process.argv.includes("--travel")) travelIntegration();
  if (process.argv.includes("--go")) goIntegration();
}).catch(e => {
  console.error(e.message);
  process.exitCode = 1;
});
