"use strict";
// Offline coordinator. The only transport supplied here is a local NDJSON pipe.
// A trusted desk adapter owns the credentials. Never copy a key into a report.
const fs = require("node:fs");
const readline = require("node:readline");
const { evaluate } = require("../web/measurements.js");

function ensure(condition, message) {
  if (!condition) throw Error(message);
}

function leaseId(value) {
  return typeof value === "string" && /^[0-9a-f]{32}$/.test(value);
}

function prepare(input, now) {
  const { plans, cleanup, code, previous, revision } = input;
  ensure(Number.isSafeInteger(now) && now > 0 && Number.isSafeInteger(previous) &&
    Number.isSafeInteger(revision) && previous > 0 && revision === previous + 1,
    "Нужны две последовательные действующие редакции брони");
  const evaluatePlan = entries => evaluate("hotel", JSON.stringify({ now, cleanup, plans: entries }))
    ["Очередь"].find(r => r["Код"] === code);
  const target = evaluatePlan(plans);
  const records = plans.map(p => p.router || p);
  const filtered = records.map(plan => ({
    schema: plan.schema, changes: plan.changes.filter(r => r.code !== code || r.revision < revision),
  }));
  const initial = evaluatePlan(filtered);
  const matching = records.flatMap(p => p.changes).filter(r => r.code === code);
  ensure(initial?.["Состояние"] === "действует" && target?.["Состояние"] === "действует" &&
    initial["Редакция"] === previous && target["Редакция"] === revision,
    "Бронь отменена, устарела, не действует или пересекается с другой");
  const old = matching.find(r => r.revision === previous);
  const updated = matching.find(r => r.revision === revision);
  ensure(["A","B"].includes(old.room) && ["A","B"].includes(updated.room) && old.room !== updated.room,
    "Перенос разрешён только между точками A и B");
  ensure(["guests","limit","start","end"].every(k => old[k] === updated[k]) &&
    Number.isSafeInteger(old.end) && Number.isSafeInteger(old.start) &&
    old.end > now + 30 && old.end <= now + 28 * 86400,
    "Перенос не меняет длительность, состав и лимит проживания");
  return { code, previous, revision, from: old.room, to: updated.room, until: old.end, limit: old.limit };
}

async function transfer(request, call, clock = () => Math.floor(Date.now() / 1000)) {
  // Snapshot the request before I/O. No live data from a later booking can
  // change the identities or the expiry bound of an operation in progress.
  const input = structuredClone(request);
  const started = clock();
  const plan = prepare(input, started);
  const { from, to, until, limit } = plan;
  const { sourceLease, targetLease, pending } = input;
  ensure(leaseId(sourceLease) && leaseId(targetLease) && sourceLease !== targetLease,
    "Укажите редакции обеих точек на момент выбора брони");
  let last = started;
  function fresh() {
    const now = clock();
    ensure(Number.isSafeInteger(now) && now >= last && now - started <= 30 && now < until,
      "Срок проверки истёк, сверьте обе точки вручную");
    last = now;
  }
  async function desk(room, operation, args = {}) {
    fresh();
    const method = "desk_" + room.toLowerCase() + "_" + operation;
    const result = await call(method, args);
    fresh();
    ensure(result && (result.problem === undefined || result.problem === "") &&
      (result.pending === undefined || result.pending === false) && leaseId(result.revision) &&
      (room === "A" ? result.room === undefined || result.room === "" : result.room === "B") &&
      Number.isSafeInteger(result.until), "Не подтверждено состояние точки " + room);
    return result;
  }
  function same(reply, revision, expiry) {
    ensure(reply.revision === revision && reply.until === expiry, "Изменился доступ на точке");
  }

  same(await desk(from, "stay"), sourceLease, until);
  let issued;
  if (pending !== undefined) {
    ensure(pending && leaseId(pending.issued) &&
      Object.entries({ ...plan, sourceLease, targetLease }).every(([k,v]) => pending[k] === v),
      "Подтверждение относится к другому переносу");
    issued = pending.issued;
  } else {
    const vacant = await desk(to, "stay");
    same(vacant, targetLease, 0);
    ensure(vacant.connected === 0 && vacant.limit === limit,
      "Нужна свободная точка с подтверждённым лимитом");
    const opened = await desk(to, "issue", { revision: targetLease, until });
    ensure(opened.until === until, "Новая точка не подтвердила срок");
    issued = opened.revision;
  }
  ensure(issued !== targetLease && issued !== sourceLease, "Нет новой редакции доступа");
  // Recheck both leases even after an apparently successful issue. Existing
  // access is retained while the guest has not connected to the new BSS.
  same(await desk(from, "stay"), sourceLease, until);
  const confirmation = await desk(to, "stay");
  same(confirmation, issued, until);
  ensure(confirmation.limit === limit, "Изменился лимит новой точки");
  if (!Number.isSafeInteger(confirmation.connected) ||
      confirmation.connected < 1 || confirmation.connected > limit) {
    return { status: "waiting", pending: { ...plan, sourceLease, targetLease, issued } };
  }
  const closed = await desk(from, "checkout", { revision: sourceLease });
  ensure(closed.until === 0 && closed.revision !== sourceLease, "Нужна проверка отключения");
  same(await desk(from, "stay"), closed.revision, 0);
  same(await desk(to, "stay"), issued, until);
  return { status: "moved", ...plan };
}

async function pipeTransfer(input) {
  const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  const replies = lines[Symbol.asyncIterator]();
  let id = 0;
  try {
    return await transfer(input, async (method, args) => {
      process.stdout.write(JSON.stringify({ id: ++id, method, args }) + "\n");
      let timer;
      try {
        const { value, done } = await Promise.race([
          replies.next(),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(Error("Тайм-аут")), 5000);
          }),
        ]);
        ensure(!done && value.length <= 8192, "Нет ответа");
        const envelope = JSON.parse(value);
        ensure(envelope.id === id, "Неверный порядок ответов");
        return envelope.reply;
      } finally {
        clearTimeout(timer);
      }
    });
  } finally {
    lines.close();
  }
}

module.exports = { prepare, transfer };
if (require.main === module) {
  (async () => {
    const [file, mode, ...extra] = process.argv.slice(2);
    ensure(file && !extra.length && (!mode || mode === "--pipe"), "Проверьте параметры");
    const input = JSON.parse(fs.readFileSync(file, "utf8"));
    const result = mode ? await pipeTransfer(input) : prepare(input, input.now);
    console.log(JSON.stringify({ result }));
  })().catch(() => {
    // A timed-out issue or checkout may have taken effect. Never retry it.
    console.error("Остановлено. Сверьте план, журнал и обе точки до повторного действия.");
    process.exitCode = 1;
  });
}
