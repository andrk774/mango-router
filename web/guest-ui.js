"use strict";
// ISO 18004 byte mode. Fixed version 6-L (41 modules), two equal 68-byte
// blocks with 18 parity bytes each. The longest guest payload fits 134 bytes.
const GuestDesk = (() => {
  function matrix(ssid, key) {
    const bytes = new TextEncoder();
    if (
      !ssid ||
      bytes.encode(ssid).length > 32 ||
      /[\x00-\x1F\x7F]/.test(ssid) ||
      !/^[0-9a-f]{32}$/.test(key)
    )
      throw Error("Проверьте гостевое имя и ключ");
    const payload = bytes.encode(
      "WIFI:T:WPA;S:" +
        ssid.replace(/[\\";,:]/g, (m) => "\\" + m) +
        ";P:" +
        key +
        ";;",
    );
    if (payload.length > 134) throw Error("Слишком длинное имя");
    const bits = [];
    const write = (x, n) => {
      for (let k = n - 1; k >= 0; k--) bits.push((x >> k) & 1);
    };
    write(4, 4);
    write(payload.length, 8);
    for (const value of payload) write(value, 8);
    write(0, 4);
    const data = [];
    for (let i = 0; i < bits.length; i += 8)
      data.push(bits.slice(i, i + 8).reduce((a, b) => 2 * a + b, 0));
    for (let i = 0; data.length < 136; i++) data.push(i % 2 ? 17 : 236);
    const mul = (a, b) => {
      let v = 0;
      while (b) {
        if (b & 1) v ^= a;
        b >>= 1;
        a = (a << 1) ^ (a & 128 ? 0x11d : 0);
      }
      return v;
    };
    let generator = [1],
      factor = 1;
    for (let i = 0; i < 18; i++) {
      const next = [...generator, 0];
      generator.forEach((v, j) => (next[j + 1] ^= mul(factor, v)));
      generator = next;
      factor = mul(factor, 2);
    }
    const parity = (block) => {
      const p = new Array(18).fill(0);
      for (const v of block) {
        const lead = v ^ p.shift();
        p.push(0);
        for (let i = 0; i < p.length; i++) p[i] ^= mul(lead, generator[i + 1]);
      }
      return p;
    };
    bits.length = 0;
    const a = data.slice(0, 68),
      b = data.slice(68);
    for (const [left, right] of [
      [a, b],
      [parity(a), parity(b)],
    ]) {
      for (let i = 0; i < left.length; i++) {
        write(left[i], 8);
        write(right[i], 8);
      }
    }
    const canvas = Array.from({ length: 41 }, () => Array(41).fill(null));
    for (const [x, y] of [
      [3, 3],
      [37, 3],
      [3, 37],
      [34, 34],
    ]) {
      const side = x === 34 ? 2 : 4;
      for (let i = -side; i <= side; i++)
        for (let j = -side; j <= side; j++) {
          const d = Math.max(Math.abs(i), Math.abs(j));
          if (canvas[y + i] && x + j >= 0 && x + j < 41)
            canvas[y + i][x + j] = +(side === 4 ? d === 3 || d <= 1 : d !== 1);
        }
    }
    for (let i = 8; i <= 32; i++) canvas[i][6] = canvas[6][i] = 1 - (i & 1);
    // L, data mask 0. Placement order begins with the low format bit.
    for (let i = 0; i < 15; i++) {
      const bit = (0x77c4 >> i) & 1;
      canvas[i < 6 ? i : i < 8 ? i + 1 : 41 - 15 + i][8] = bit;
      canvas[8][i < 8 ? 40 - i : i === 8 ? 7 : 14 - i] = bit;
    }
    canvas[33][8] = 1;
    let up = true,
      at = 0;
    for (let x = 40; x > 0; x -= 2) {
      if (x === 6) x--;
      for (let k = 0; k < 41; k++) {
        const y = up ? 40 - k : k;
        for (let j = x; j >= x - 1; j--)
          if (canvas[y][j] === null)
            canvas[y][j] = (bits[at++] || 0) ^ +((j + y) % 2 === 0);
      }
      up = !up;
    }
    return canvas;
  }
  let baseline = null;
  async function counters(revision, action, el, info) {
    const session = generation;
    try {
      if(!demo){
        const lease=info||await backend.local("stay",{},()=>session===generation&&el.isConnected);
        if(!el.isConnected||session!==generation)return;
        if(lease.problem||lease.revision!==revision)throw Error();
        if(Number.isSafeInteger(lease.bytes)&&lease.bytes>=0){
          el.textContent="Трафик моста br-mguest с выдачи · "+fmt(lease.bytes/1048576,2)+" МиБ. Оба направления, включая служебные пакеты.";
          return;
        }
      }
      const raw = demo
        ? {
            rx_bytes: Math.floor(23000 * (Date.now() - backend.start)),
            tx_bytes: Math.floor(7000 * (Date.now() - backend.start)),
          }
        : (await backend.rpc("network.device", "status", { name: "br-mguest" }))
            .statistics;
      if (session !== generation || !el.isConnected) return;
      const rx = raw.rx_bytes,
        tx = raw.tx_bytes;
      if (
        !Number.isSafeInteger(rx) ||
        !Number.isSafeInteger(tx) ||
        rx < 0 ||
        tx < 0
      )
        throw Error();
      if (
        !baseline ||
        (baseline.revision !== revision && action !== "extend") ||
        baseline.rx > rx ||
        baseline.tx > tx
      )
        baseline = {
          rx,
          tx,
          revision,
          since: Date.now(),
          issue: action === "issue",
        };
      baseline.revision = revision;
      el.textContent =
        (demo ? "Пример · " : "") +
        "Трафик моста br-mguest " +
        (baseline.issue ? "с выдачи" : "с первого замера") +
        " (" +
        new Date(baseline.since).toLocaleTimeString("ru") +
        ") · " +
        fmt((rx - baseline.rx + tx - baseline.tx) / 1048576, 2) +
        " МиБ. Оба направления, включая служебные пакеты.";
    } catch {
      if (el.isConnected)
        el.textContent = "Счётчики гостевого моста недоступны.";
    }
  }
  let reminder, alarm;
  function reset() {
    clearTimeout(alarm);
    reminder = null;
  }
  function arm(revision, until, before) {
    reset();
    reminder = { revision, until };
    const item = reminder;
    const fire = async () => {
      if (
        item !== reminder ||
        !connected ||
        stock ||
        until * 1000 <= Date.now()
      )
        return reset();
      const gap = (until - before * 60) * 1000 - Date.now();
      if (gap > 0) {
        alarm = setTimeout(fire, Math.min(86400000, gap));
        return;
      }
      try {
        const live = await backend.local(
          "stay",
          {},
          () => reminder === item && connected,
        );
        if (
          item === reminder &&
          live.revision === revision &&
          live.until === until &&
          !live.problem
        ) {
          const message =
            "Гостевой доступ закончится " +
            new Date(until * 1000).toLocaleString("ru-RU");
          toast(message);
          const label = document.querySelector("#stayNudge");
          if (label) label.textContent = message;
        }
      } catch {
        if (item === reminder)
          toast("Проверьте срок гостевого доступа. Нет свежего подтверждения.");
      }
      if (item === reminder) reset();
    };
    fire();
  }
  function bind(info, action) {
    if (!info.until) baseline = null;
    if (reminder && reminder.revision !== info.revision) reset();
    if (!info.until || info.problem) return;
    const tools = document.createElement("section");
    tools.id = "frontDesk";
    tools.innerHTML =
      '<label>Имя гостевой сети из настроек точки<input id="printSSID" maxlength="32" value="Mango-Guest" autocomplete="off"></label>' +
      (info.key
        ? '<button type="button" class="primary" id="showQR">Показать QR подключения</button><canvas aria-label="Гостевой QR" hidden id="guestQR" width=343 height=343></canvas>'
        : "") +
      '<button type="button" id="botGuest" class="primary">Текст для Super Bot без пароля</button><pre style="white-space:pre-wrap;overflow-wrap:anywhere" id="botGuestText"></pre>'+
      '<label>Язык памятки<select id="guestLang"><option value="ru">Русский</option><option value="en">English</option></select></label>'+
      '<button type="button" id="guestCard" class="primary">Памятка для печати без пароля</button>' +
      "<p>Сверьте имя с точкой доступа. Памятка содержит имя и срок без пароля или QR. При печати отключите колонтитулы браузера.</p>" +
      '<label>Напомнить до выезда, минут<input type=number id="notifyMin" min=1 max=1440 value=30 required></label>' +
      '<button type="button" id="remindMe" class="primary">Напомнить в этой вкладке</button> <button id="forgetMe" type="button">Отменить</button>' +
      '<p role="status" id="stayNudge"></p>';
    modal.append(tools);
    const status = $("#stayNudge"),
      ssid = $("#printSSID");
    const output = document.createElement("p");
    const meter = document.createElement("button");
    meter.type = "button";
    meter.id = "guestBytes";
    meter.textContent = "Обновить объём трафика";
    tools.append(output, meter);
    meter.onclick = () => counters(info.revision, "stay", output);
    counters(info.revision, action, output,info);
    const use = (id, fn) =>
      ($(id).onclick = () => {
        status.textContent = "";
        try {
          const name = ssid.value;
          if (
            !name.trim() ||
            new TextEncoder().encode(name).length > 32 ||
            /[\x00-\x1f]/.test(name)
          )
            throw Error("Проверьте имя гостевой сети");
          if (Date.now() >= info.until * 1000) throw Error("Срок истёк");
          fn(name);
        } catch (e) {
          status.textContent = e.message;
        }
      });
    if (info.key) {
      const qr = $("#guestQR"),
        c = qr.getContext("2d");
      const clear = () => {
        qr.hidden = true;
        c.clearRect(0, 0, 343, 343);
      };
      ssid.oninput = clear;
      use("#showQR", (name) => {
        const grid = matrix(name, $("#stayKey").textContent);
        c.fillStyle = "white";
        c.fillRect(0, 0, 343, 343);
        c.fillStyle = "black";
        grid.forEach((line, y) =>
          line.forEach((v, x) => {
            if (v) c.fillRect(28 + 7 * x, 28 + 7 * y, 7, 7);
          }),
        );
        qr.hidden = false;
        status.textContent =
          "Показывайте код только гостю. Он содержит пароль.";
      });
    }
    ssid.addEventListener("input",()=>{$("#botGuestText").textContent="";});
    use("#botGuest",name=>{
      if(name!=="Mango-Guest")throw Error("Для бота доступна только стандартная гостевая сеть Mango-Guest");
      $("#botGuestText").textContent=Companion.note(info.until);
    });
    use("#guestCard", (name) => {
      const en=$("#guestLang").value==="en";
      const heading=en?"Guest Wi-Fi":"Гостевой Wi-Fi";
      const body =
        '<!doctype html><html lang="'+(en?"en":"ru")+'"><meta charset="utf-8"><meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+heading+'</title><style>main{max-width:32em;border:1px solid;padding:2em;margin:auto;text-align:center;font:20px system-ui;overflow-wrap:anywhere}</style><main>'+heading+'<h1>' +
        esc(name) +
        (en?"</h1><p>Connect to the network using the password provided at check-in.</p><strong>Until ":"</h1><p>Подключитесь к сети и введите пароль, полученный при заезде.</p><strong>До ") +
        esc(
          new Date(info.until * 1000).toLocaleString(en?"en-GB":"ru-RU", {
            timeZoneName: "short",
          }),
        ) +
        "</strong></main></html>";
      const url = URL.createObjectURL(
        new Blob([body], { type: "text/html;charset=utf-8" }),
      );
      const link = document.createElement("a");
      link.download = "guest-wifi.html";
      link.href = url;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
    use("#remindMe", () => {
      const field = $("#notifyMin");
      if (!field.reportValidity()) return;
      arm(info.revision, info.until, field.valueAsNumber);
      status.textContent =
        "Включено до выхода из панели. Оставьте вкладку открытой.";
    });
    $("#forgetMe").onclick = () => {
      reset();
      status.textContent = "Напоминание отменено";
    };
  }
  return {
    bind,
    matrix,
    reset() {
      reset();
      baseline = null;
    },
  };
})();
if (typeof module !== "undefined") module.exports = GuestDesk;
