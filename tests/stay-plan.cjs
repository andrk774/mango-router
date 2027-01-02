"use strict";
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const panel = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(__dirname,"../web/stay.js"),"utf8"),panel);
const zone = "Europe/Berlin";
for (const [date, expected] of [
  ["2026-03-29T01:59",1], ["2026-03-29T02:00",0], ["2026-03-29T02:59",0],
  ["2026-03-29T03:00",1], ["2026-10-25T01:59",1], ["2026-10-25T02:00",2],
  ["2026-10-25T02:59",2], ["2026-10-25T03:00",1],
]) {
  assert.equal(panel.propertyInstants(date, zone).length, expected, date);
}
const folds=panel.propertyInstants("2026-10-25T02:30",zone);
assert.equal(folds[1] - folds[0],3600000);
assert.equal(panel.propertyCheckout(Date.parse("2026-10-24T12:00Z"),zone,1,2),null);
assert.equal(panel.propertyInstants("2026-02-30T12:00",zone).length,0);
const now=Date.parse("2026-07-10T10:00Z");
const leases=Object.freeze([now+3600000,now+7200000]);
for(const [offset,expected] of [[3599999,""],[3600000,"A"],[3600001,"A"],[7200000,"AB"]]){
  assert.equal(panel.guestPlan(leases,now,now+offset,now+86400000).available.join(""),expected);
}
assert.equal(panel.guestPlan([null,now+2000],now,now,now+5000).unknown,true);
assert.equal(panel.guestPlan([now+1000,0],now,now,now+5000).occupied,1);
assert.equal(panel.guestPlan([0,0],now,now+5000,now),null);
assert.equal(panel.guestPlan([0,0],now,now-1,now+1000),null);
assert.equal(panel.guestPlan([0,0],now,now,now+29*86400000),null);
console.log("PASS half-open occupancy, unknown room, boundaries and both Berlin clock changes");
