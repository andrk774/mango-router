const assert = require("node:assert/strict");
const grid = require("../tools/app-calendar.cjs");
const probe = {run: 1,service:"mail",code:503,expected:200,matched:true,tls:true,ms:[1,2,3],packets:[]};
const sample = {day:"2028-02-29",run:1,clockOK:true,tests:[probe,
  {...probe,service:"video",code:200},{...probe,service:"video",run:0}]};
const data = grid("2028-02",[sample]);
assert.equal(data.size,29);
assert.deepEqual(data.get(sample.day), {mail:{ok:0,total:1},video:{ok:1,total:1},cloud:{ok:0,total:0}});
assert.equal(data.get("2028-02-28").mail.total,0);
assert.throws(()=>grid("2027-02",[sample]));
assert.throws(()=>grid("2028-02",[sample,sample]));
console.log("PASS application availability by day and service, gaps, stale readings, duplicates");
