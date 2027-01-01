const assert = require("node:assert/strict");
global.NetworkPlan = require("../web/planner-core");
const labs = require("../web/measurements");
function run(key, edit = () => {}) {
  const d = structuredClone(labs.cases.get(key).example);
  edit(d);
  return labs.evaluate(key, JSON.stringify(d));
}
for (const k of labs.cases.keys()) {
  assert.ok(run(k));
  assert.throws(() => labs.evaluate(k, "{}"));
}
const bill = run("bill", (d) => {
  d.rates[0].free = [0, 0];
  d.carry = 0;
  d.sessions.push(d.sessions[0]);
});
assert.equal(bill["Пакет, байт"], 50e9);
assert.equal(bill["Сессий"], 2);
assert.equal(bill["Максимальный расход"]["Остаток"], 30);
assert.throws(() =>
  run("bill", (d) => d.sessions.push({ ...d.sessions[0], bytes: 12 })),
);
const change = run("bill", (d) => {
  d.now = 7 * 86400;
  d.rates[0].free = [0, 0];
  d.rates.push({ ...d.rates[0], price: 3, t: 90000 });
  d.sessions = d.sessions.map((e) => ({ ...e, bytes: 1 }));
  d.sessions.push({
    ...d.sessions[1],
    id: "B2",
    from: 6 * 86400,
    to: 6 * 86400 + 1,
  });
});
assert.equal(change["Максимальный расход"]["Стоимость, коп."], 6);
const mixed = run("bill", (d) => {
  d.sessions[0].from = 21590;
  d.daily = 8000;
  d.rates[0].free = [0, 6];
  d.sessions[1].from = 86400;
  d.sessions[1].to = d.now = 111000;
});
assert.equal(mixed["Минимальный расход"]["Стоимость, коп."], 0);
assert.equal(mixed["Максимальный расход"]["Резерв"], "запрещён");
assert.equal(
  run("bill", (d) => (d.rates[0].free = [0, 0]))["Минимальный расход"][
    "Остаток"
  ],
  31,
);
const wan = run("wan");
assert.deepEqual(
  wan.map((x) => x["Возвраты"]),
  [2, 1],
);
assert.equal(wan[1]["Срывы до возврата"], 1);
assert.deepEqual(wan[1]["Завершённые эпизоды, с"], [45]);
assert.equal(wan[1]["Первый IP"], 10);
assert.equal(wan[1]["Первый DNS"], 20);
assert.equal(wan[1]["HTTP-сбои без переключения"], 2);
assert.match(run("cell")["Восстановление"], /PIN/);
assert.match(
  run("cell", (d) => (d.pinRejected = false))["Восстановление"],
  /трёх/,
);
assert.equal(
  run("cell", (d) => d.ports.unshift({ profile: "x", port: "usb1" }))["Порт"],
  "usb2",
);
assert.match(run("cell")["Подсказка"], /профиль/);
assert.match(run("cell")["Сеть"], /неизвестен/);
assert.equal(
  run("cell", (d) => (d.samples[1].tech = "5G"))["Смена технологии"][0][1],
  "5G",
);
const ipv6 = run("ipv6", (d) => {
  d.delegated = "2001:db8:11:1::/64";
  d.zones[1].net = "2001:0db8:11:0001::";
});
assert.equal(ipv6["Конфликты"].length, 2);
assert.deepEqual(ipv6["Устройства"][0][1][0]["Неожиданный допуск"], [6]);
assert.equal(ipv6["Устройства"][0][1][0]["Переход на IPv4, мс"], 320);
assert.equal(ipv6["Порт, шлюз и посторонние RA"][1][1], "fe80::1%guest");
assert.equal(run("dns")["Ответы"][1]["Отрицательный кэш"], true);
const privateDns = run("dns", (d) => {
  d.query = d.answers[0].q = "Example.home.arpa.";
  d.answers[0].chain.push("example.home.arpa");
});
assert.equal(privateDns["Ответы"].length, 1);
assert.equal(privateDns["Ответы"][0]["Цикл"], "example.home.arpa");
assert.equal(run("dns")["Блокировка"][1], "example.org");
assert.equal(
  run("dns", (d) => (d.now = 120))["Ответы"][1]["Отрицательный кэш"],
  false,
);
assert.equal(run("dns")["Ответы"][0]["Выигрыш кэша, мс"], 22);
assert.throws(() => run("vlan", (d) => (d.ports[0].untag = [1, 2])), /PVID/);
assert.equal(run("vlan")["Запас PoE, Вт"], -2);
assert.ok(
  run("vlan", (d) => (d.ports[1].tag = []))["Замечания"].includes(
    "Нет пути к панели",
  ),
);
assert.match(
  run("vlan", (d) => (d.ports[0].frame = 1518))["Замечания"][0],
  /кадра/,
);
const cable = run("cable");
assert.equal(cable["Измерения"][0]["Серии событий"][0].count, 10);
assert.equal(cable["Измерения"][0]["CRC на ГБ"], 3000);
assert.equal(cable["Измерения"][0]["Дуплекс"], "half");
assert.equal(cable["Измерения"][1]["CRC на ГБ"], "не проверено");
assert.deepEqual(cable["Несовместимые LACP"], ["a"]);
assert.equal(run("apps")["Контроль интернета"], "не подтверждён");
const apps = run("apps", (d) => {
  d.tests.push({ ...d.tests[0], run: 1, url: "sensitive" });
  d.tests[0].matched = true;
  d.tests[0].code = 204;
});
assert.equal(apps["Контроль интернета"], "доступен");
assert.equal(apps["Отклонены старые результаты"], 1);
assert(!JSON.stringify(apps).includes("sensitive"));
assert.equal(apps["Измерения"][0]["Дольше всего"], "первый байт");
assert.equal(apps["Измерения"][0]["Максимум доставлено"], 1200);
const call = run("call"),
  udp = call["Потоки"][0];
assert.equal(udp["Приём"]["Средний джиттер"], 0);
assert.equal(udp["Отдача"]["Макс. пауза, мс"], 100);
assert.equal(udp["Отдача"]["Цель нарушена"], true);
assert.equal(udp["Отдача"]["Медиана"], 31);
assert.equal(call["Звонков"], 2);
assert.equal(call["Ограничение"], "отдача");
assert.equal(call["Потоки"][1]["Отдача"]["Потери, %"], 0);
assert.equal(
  run("call", (d) => (d.streams[0].in = [null]))["Потоки"][0]["Приём"][
    "Медиана"
  ],
  null,
);
const wifi = run("wifi");
assert.equal(wifi["Телефонов"], 1);
assert.deepEqual(wifi["Клиенты"][0]["Устойчиво слабый сигнал"], ["холл"]);
assert.equal(wifi["Лимит Mesh"], 45);
assert.equal(wifi["Лимит с кабелем"], 140);
assert.equal(run("wifi", (d) => (d.points = ["C"]))["Телефонов"], 0);
const iot = run("iot");
assert.deepEqual(iot["Датчики"][0]["Последнее"], [2, 23, "°C", "JSON"]);
assert.equal(iot["По QoS"][0]["Доля"], 0.5);
assert.equal(iot["По QoS"][0]["Копии"], 1);
assert.equal(iot["Повторные сессии"].length, 1);
assert.equal(iot["Датчики"][0]["Возраст"], 178);
assert.equal(iot["Датчики"][0]["Байт в час"], 7680);
assert.equal(
  run("iot", (d) => (d.sleep = [["t1", 150, 200]]))["Датчики"][0]["Состояние"],
  "плановый сон",
);
const power = run("power");
assert.equal(power["Первый сбой"], "службы");
assert.equal(power["Запуск"], "ждать заряда");
assert.deepEqual(power["Без WAN на батарее"], [[0, 90]]);
assert.deepEqual(power["Можно приостановить и вернуть"], ["гостевая сеть"]);
assert.equal(
  run("power", (d) => (d.age = 90))["Профиль, Вт, минут"][0][2],
  null,
);
assert.equal(power["Следующий тест"], "2027-02-02");
assert.equal(
  power["Сравнение с первым тестом, Вт и разница в минутах"][0][1][1],
  -22,
);
const traffic = run("traffic");
assert.equal(traffic["Карта"].flat().filter((v) => v !== null).length, 2);
assert.deepEqual(traffic["Линия, байт, среднее бит/с, секунд выше порога"][0], [
  "wan",
  2000,
  1454.545455,
  1,
]);
assert.equal(
  traffic["Сценарии · дней до исчерпания, запас после даты обновления"].length,
  2,
);
assert.throws(
  () => run("traffic", (d) => (d.samples[0].seconds = 9)),
  /Перекрытие/,
);
const rooms = run("building");
assert.equal(rooms["Кабель, м"], 11);
assert.equal(rooms["Помещения"][0]["Готово"], false);
assert.equal(rooms["Помещения"][1]["Готово"], true);
assert.deepEqual(rooms["Помещения"][0]["Розетки"], ["2"]);
assert.throws(() => run("building", (d) => d.geometry[0]++), /калибровка/);
assert.equal(run("stock")["Порт и бит/с"][0][1], 25.6);
assert.equal(
  run("stock", (d) => (d.after[0].bits = null))["Порт и бит/с"][0][1],
  null,
);
assert.equal(run("change")["Строк"], 1);
assert.equal(run("change")["Изменение сети"], false);
assert.equal(run("change")["Контроль"][0][1], 4);
assert.equal(run("change")["Контроль"][1][1], "мало наблюдений");
assert.throws(() => run("change", (d) => (d.rows[0].depends = ["guest"])));
assert.equal(run("compare")["Порт STP"], "резерв пересылает");
assert.deepEqual(run("compare")["Ошибок на ГБ до и после"], [7000, 0]);
assert.equal(run("proof")["Сопоставимы"], true);
for (const edit of [
  (d) => d.profiles[0].bytes++,
  (d) => (d.profiles[1].verified = false),
  (d) => (d.profiles[1].closed = false),
  (d) => (d.intervals[0].active = [1, 1]),
  (d) => (d.board += 6),
])
  assert.equal(run("proof", edit)["Сопоставимы"], false);
assert.deepEqual(run("proof")["Потери клиента"], [5]);
assert.deepEqual(
  run("proof")["Цель потеряна с обеих сторон, причина неизвестна"],
  [5],
);
assert.equal(run("path")["Направления"][0][2], "узел → резерв → дом");
for (const [mode,bytes,ok] of [["hardware",0,false],["hardware",1024,true],["unknown",900,false]]) {
  const result=run("proof",d=>Object.assign(d.profiles[1], {mode,acceleratedBytes:bytes}));
  assert.equal(result["Сопоставимы"],ok);
  if(!ok)assert.equal(result["Режим и байты"][1][0],"не подтверждён");
}
assert.equal(run("proof",d=>{delete d.profiles[1].slowBytes})["Сопоставимы"],false);
assert.equal(run("proof",d=>{d.profiles[1].slowBytes=1024})["Сопоставимы"],false);
for (const stp of [true, false]) {
  for (const mainUp of [true, false]) {
    const state = run("compare", d => Object.assign(d, {stp, mainUp, spareUp: false}));
    assert.equal(state["Порт STP"], "резерв недоступен");
  }
}
console.log("PASS", labs.cases.size, "local measurement calculators");
