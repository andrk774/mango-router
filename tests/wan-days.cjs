const assert = require("node:assert/strict");
const { localDay } = require("node:vm").runInNewContext(
  require("node:fs").readFileSync(__dirname + "/../web/incidents.js", "utf8") +
    "\nIncidents",
);
const event = (at, wan = "down") => ({ at: Date.parse(at), wan });
const series = [
  event("2026-03-28T22:59:45Z"),
  event("2026-03-28T23:00:15Z", "up"),
  event("2026-03-29T00:59:45Z"),
  event("2026-03-29T01:00:15Z", "up"),
  event("2026-03-29T21:59:45Z"),
  event("2026-03-29T22:00:15Z", "up"),
];
assert.equal(localDay(series, "2026-03-29", "Europe/Berlin").total, 60000);
assert.equal(localDay(series, "2026-03-28", "Europe/Berlin").total, 15000);
assert.equal(localDay(series, "2026-03-28", "UTC").total, 30000);
assert.equal(localDay([series[0], series[2]], "2026-03-28", "UTC").total, 0);
assert.throws(() => localDay(series, "2026-03-28", "Unknown/Nowhere"));
console.log("PASS local days, DST, midnight and missing samples");
