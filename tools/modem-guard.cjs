"use strict";
// Local decision only. No AT transport, credential input, device I/O or retry timer.
const fs = require("node:fs");
const path = require("node:path");
const { evaluate } = require("../web/measurements.js");

function requireThat(ok, message) {
  if (!ok) throw Error(message);
}

const label = value => typeof value === "string" && /^[a-zA-Z][a-zA-Z0-9_-]{0,31}$/.test(value);
const positive = value => Number.isSafeInteger(value) && value > 0;
const remaining = value => value === null ||
  (Number.isSafeInteger(value) && value >= 0 && value <= 10);
const validState = state => state && state.schema === "modem-guard-1" &&
  label(state.profile) && label(state.device) && positive(state.sequence) &&
  (state.port === null || label(state.port)) && remaining(state.remaining) &&
  (state.blockedAt === null || (positive(state.blockedAt) && state.blockedAt <= state.sequence));

function decide(previous, observation, options = {}) {
  const { profile, device, sequence, ports, simReady, pinRejected, error } = observation;
  const left = observation.remaining ?? null;
  requireThat(label(profile) && label(device) && positive(sequence) && remaining(left) &&
    typeof pinRejected === "boolean" && typeof simReady === "boolean" &&
    Array.isArray(ports) && ports.every(p => label(p.port) && label(p.profile) && label(p.device)),
    "Нужны условные метки и свежие показания");
  requireThat(previous === null ? options.bind === true : !options.bind && validState(previous),
    "Проверьте привязку и журнал блокировок");
  if (previous) {
    requireThat(previous.profile === profile && previous.device === device,
      "Другая привязка профиля или модема");
    requireThat(sequence > previous.sequence, "Повторная или устаревшая запись");
  }
  const decline = left !== null && previous?.remaining != null && left < previous.remaining;
  const failed = pinRejected || error === "PIN" || left === 0 || decline;
  let blockedAt = failed ? sequence : previous?.blockedAt ?? null;
  // Acknowledge only a specific previous refusal after observing a ready SIM
  // on the bound device. A stale acknowledgement cannot clear a later refusal.
  const owner = options.confirm;
  const run = blocked => evaluate("cell", JSON.stringify({ ...observation, pinRejected: blocked }));
  let report = run(blockedAt !== null);
  const matched = ports.some(p => p.port === report["Порт"] &&
    p.profile === profile && p.device === device);
  if (!previous) requireThat(matched, "Не удалось однозначно привязать модем");
  if (owner !== undefined && !failed) {
    requireThat(positive(owner) && owner === blockedAt && simReady && left > 0 && matched,
      "Нет подтверждения готовности привязанной SIM или устарело действие владельца");
    blockedAt = null;
    report = run(false);
  }
  const state = {
    schema: "modem-guard-1", profile, device, sequence, blockedAt,
    remaining: left ?? previous?.remaining ?? null,
    port: matched ? report["Порт"] : previous?.port ?? null,
  };
  return {
    state,
    result: {
      sequence, blockedAt, port: matched ? state.port : null,
      moved: Boolean(matched && previous?.port && previous.port !== state.port),
      retryLink: matched && report["Повтор связи"],
      reason: report["Восстановление"],
    },
  };
}

function save(file, state) {
  const temp = file + ".pending";
  const fd = fs.openSync(temp, "wx", 0o600);
  try {
    fs.writeFileSync(fd, JSON.stringify(state) + "\n");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(temp, file);
  const dir = fs.openSync(path.dirname(file), "r");
  try { fs.fsyncSync(dir); } finally { fs.closeSync(dir); }
}

// Concurrent callers and incomplete writes must stop, never reset a refusal.
// After a crash, inspect stale lock/pending files before manual recovery.
function observe(file, observation, options = {}, adapter = null) {
  const lock = file + ".lock";
  const fd = fs.openSync(lock, "wx", 0o600);
  let release = true;
  try {
    const info = fs.lstatSync(file, { throwIfNoEntry: false });
    requireThat(!info || (info.isFile() && !(info.mode & 0o077) && info.size <= 4096),
      "Журнал должен быть закрытым обычным файлом");
    const previous = info ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
    if (info) requireThat(validState(previous), "Повреждён журнал");
    const { state, result } = decide(previous, observation, options);
    let command = null;
    if (result.retryLink && adapter) {
      // Port numbers may be re-used between collecting a sample and applying it.
      // The synchronous adapter must also compare these labels at the device.
      const fresh = { ...observation, ports:adapter.enumerate() };
      const current = decide(previous, fresh, options).result;
      if (!current.retryLink || current.port !== result.port) {
        result.retryLink = false;
        result.port = null;
        result.reason = "USB изменился, повторите наблюдение";
      } else {
        command = Object.freeze({
          profile:state.profile, device:state.device, port:state.port, sequence:state.sequence,
        });
      }
    }
    release = false;
    // A crash during a handoff must never silently retry an uncertain operation.
    if (command) state.blockedAt = state.sequence;
    save(file, state);
    release = true;
    if (command) {
      const outcome = adapter.resume(command);
      if (outcome === "connected" || outcome === "link-down") {
        state.blockedAt = null;
        release = false;
        save(file, state);
        release = true;
      }
      result.retryLink = false;
      result.blockedAt = state.blockedAt;
      result.restored = outcome === "connected";
      result.reason = state.blockedAt ? "нужна проверка владельца"
        : result.restored ? "связь восстановлена" : "нет связи";
    }
    return result;
  } finally {
    fs.closeSync(fd);
    if (release) fs.unlinkSync(lock);
  }
}

module.exports = { decide, observe };
if (require.main === module) {
  try {
    const [state, input, action, value, ...rest] = process.argv.slice(2);
    requireThat(state && input && rest.length === 0 &&
      (action === "--confirm" ? /^[1-9][0-9]*$/.test(value) : !value && (!action || action === "--bind")),
      "node tools/modem-guard.cjs STATE INPUT [--bind | --confirm SEQUENCE]");
    const options = { bind: action === "--bind" };
    if (action === "--confirm") options.confirm = Number(value);
    const observation = JSON.parse(fs.readFileSync(input, "utf8"));
    console.log(JSON.stringify(observe(state, observation, options)));
  } catch (e) {
    console.error(e.code || e instanceof SyntaxError ? "Проверьте JSON, журнал и блокировку" : e.message);
    process.exitCode = 1;
  }
}
