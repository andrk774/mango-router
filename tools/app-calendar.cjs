// Read-only observer. The counts represent probes, not time spent online.
const { evaluate } = require("../web/measurements.js");
const { readFileSync } = require("node:fs");
const labels = { mail: "Почта", video: "Видеозвонки", cloud: "Облако" };
function monthGrid(month, entries) {
  if (!/^20\d\d-(0[1-9]|1[0-2])$/.test(month) || !Array.isArray(entries))
    throw Error("Укажите месяц ГГГГ-ММ и список измерений");
  const rows = new Map();
  const days = new Date(Date.UTC(+month.slice(0,4), +month.slice(5), 0)).getUTCDate();
  for (let n=1; n<=days; n++) {
    const cells = {};
    for (const key of Object.keys(labels)) cells[key] = {ok:0, total:0};
    rows.set(month + "-" + String(n).padStart(2,"0"), cells);
  }
  const seen = new Set();
  for (const {day,run,clockOK,tests} of entries) {
    if (!rows.has(day) || seen.has(day + "/" + run))
      throw Error("Недопустимая дата или повторный замер");
    seen.add(day + "/" + run);
    const measured = evaluate("apps", JSON.stringify({run, clockOK, tests}));
    for (const event of measured["Измерения"]) {
      const target = rows.get(day)[event["Служба"]];
      if (!target) continue;
      target.total++;
      if (event["Доступна"]) target.ok++;
    }
  }
  return rows;
}
module.exports = monthGrid;
if (require.main === module) {
  const {month,entries} = JSON.parse(readFileSync(process.argv[2],"utf8"));
  const rows = monthGrid(month,entries);
  console.log("| Дата | " + Object.values(labels).join(" | ") + " |\n|---|---|---|---|");
  for (const [day,cells] of rows) {
    const values = Object.values(cells).map(({ok,total}) => total ? ok+"/"+total : "—");
    console.log("| " + day + " | " + values.join(" | ") + " |");
  }
}
