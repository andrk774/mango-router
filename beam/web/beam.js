"use strict";
// Only required by the shared wifi-guard.js station parser.
const validMac = s => /^([a-f0-9]{2}:){5}[a-f0-9]{2}$/i.test(s);

(() => {
  const $ = q => document.querySelector(q);
  const all = q => [...document.querySelectorAll(q)];
  const text = x => String(x).replace(/[&<>"']/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[c]);
  const icon = (name, size=19) =>
    '<svg aria-hidden="true" width="'+size+'" height="'+size+'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round">'+ICONS[name]+'</svg>';
  const tile = (name,color="") => '<span class="tile '+color+'">'+icon(name,21)+'</span>';
  const heading = (name,title,end="") => '<div class="row"><div class="set">'+tile(name)+'<h2>'+text(title)+'</h2></div>'+end+'</div>';
  const stat = (label,value) => '<div class="stat"><dt>'+text(label)+'</dt><dd>'+text(value)+'</dd></div>';
  const badge = (title,kind="") => '<span class="tag '+kind+'">'+text(title)+'</span>';
  const navigate = (key,title) => '<button class="link" data-tab="'+key+'">'+text(title)+icon("ArrowRight",17)+'</button>';
  const luci = (path,title) => '<a href="/cgi-bin/luci/admin/'+path+'" rel="noopener noreferrer" target="_blank">'+text(title)+icon("ExternalLink",16)+'</a>';
  const num = n => Number.isSafeInteger(n) && n>=0;
  const str = s => typeof s==="string" ? s.slice(0,80) : "";
  const date = at => num(at) && at>0 && at<8640000000000 ?
    new Date(at*1000).toLocaleString("ru-RU",{day:"2-digit",month:"short",hour:"2-digit",minute:"2-digit",second:"2-digit"}) : "Время неизвестно";
  function duration(sec) {
    if (!num(sec)) return "Нет данных";
    return (sec>=86400?Math.floor(sec/86400)+" д ":"") +
      (sec>=3600?Math.floor(sec/3600)%24+" ч ":"") + Math.floor(sec/60)%60+" мин";
  }
  const journal=WifiGuard.createJournal();
  const tabs={overview:"Обзор сети",wifi:"Сети Wi-Fi",sensor:"Датчик и уведомления",logs:"Журнал событий"};
  let tab="overview", seq=0, current=null;
  const secure=location.protocol==="https:" || ["127.0.0.1","localhost","[::1]"].includes(location.hostname);

  class Expired extends Error {}
  class BoardError extends Error {}
  async function rpc(s, object, method, args={}) {
    const id=++seq;
    const result=await fetch("/ubus",{
      method:"POST", cache:"no-store", credentials:"omit", redirect:"error",
      headers:{"Content-Type":"application/json"},
      signal:AbortSignal.timeout(8000),
      body:JSON.stringify({jsonrpc:"2.0",id,method:"call",params:[s.token||"0".repeat(32),object,method,args]})
    });
    if ([401,403].includes(result.status)) throw new Expired();
    if (!result.ok) throw Error();
    const msg=await result.json();
    if (msg.id!==id) throw Error();
    if (msg.error?.code===-32002 || msg.result?.[0]===6) throw new Expired();
    if (msg.error || msg.result?.[0]!==0) throw Error();
    return msg.result[1]||{};
  }
  async function verify(s) {
    const board=await rpc(s,"system","board");
    if (board.board_name!=="xiaomi,be7000" || !["Beam WRT","OpenWrt"].includes(board.release?.distribution)) throw new BoardError();
    if (current!==s) throw new Expired();
    return board.release.distribution+" "+str(board.release?.version);
  }
  async function optional(p) {
    try { return await p; }
    catch(e){ if(e instanceof Expired) throw e; return null; }
  }
  const events={
    first:"Первый отчёт датчика",drops:"Обрывы на датчике",offline:"Нет связи с датчиком",
    online:"Датчик снова в сети",weak:"Слабый сигнал",recovered:"Сигнал восстановлен",
    boot:"Запуск",paused:"Оповещения на паузе",resumed:"Оповещения возобновлены"
  };
  // Keep a short, typed whitelist. Do not keep raw UCI, device, or Telegram credentials.
  function sensorInfo(raw) {
    if (typeof raw?.configured!=="boolean" || typeof raw.running!=="boolean") return null;
    const m=raw.last;
    const last=num(m?.at) && m.at>0 ? {
      at:m.at, id:str(m.id), uptime:m.uptime,
      rssi:Number.isInteger(m.rssi)&&m.rssi<0&&m.rssi>=-127 ? m.rssi+" дБм" : "—",
      channel:num(m.ch)&&m.ch>0&&m.ch<=233 ? m.ch : "—", drops:num(m.drops)?m.drops:"—"
    }:null;
    const rows=Array.isArray(raw.events)?raw.events.slice(0,50).filter(e=>
      num(e?.at)&&Object.hasOwn(events,e.kind)).map(e=>({at:e.at,kind:e.kind,count:num(e.count)?e.count:null})):null;
    const bool=v=>typeof v==="boolean"?v:null;
    return {configured:raw.configured,running:raw.running,telegram:bool(raw.telegram),
      paused:bool(raw.paused),alerts:bool(raw.alerts),online:bool(raw.online),last,events:rows};
  }
  const bands={"2g":"2,4 ГГц","5g":"5 ГГц","6g":"6 ГГц"};
  const modes={"sae":"WPA3","psk2":"WPA2","sae-mixed":"WPA2 / WPA3","owe":"OWE",
    "wpa3":"WPA3 Enterprise","none":"Открытая сеть","psk":"WPA","psk-mixed":"WPA / WPA2"};
  function networks(wifi,radio,guard) {
    const list=[];
    for (const [id,ap] of Object.entries(wifi||{})) {
      if(ap?.[".type"]!=="wifi-iface" || ap.mode!=="ap") continue;
      const dev=wifi[ap.device], actual=radio?.[ap.device];
      const off=ap.disabled==="1" || dev?.disabled==="1";
      const band=Object.hasOwn(bands,dev?.band)?bands[dev.band]:"Частота неизвестна";
      const a=guard.aps.find(a=>a.id===id);
      const enc=str(ap.encryption).split("+")[0];
      const channel=Number(actual?.interfaces?.find?.(e=>e?.section===id)?.iwinfo?.channel);
      list.push({name:str(ap.ssid)||"Без имени", band, off, up:actual?.up, channel:num(channel)&&channel>0?channel:null,
        mode:Object.hasOwn(modes,enc)?modes[enc]:"Режим неизвестен",
        unsafe:enc==="none"||enc==="psk"||enc==="psk-mixed"||/wep|tkip/i.test(str(ap.encryption)),
        pmf:WifiGuard.pmf(ap.ieee80211w), wps:a?.wps, clients:a?.clients});
    }
    return list;
  }
  async function snapshot(s) {
    const version=await verify(s);
    const [system,net,uci,radio,sensor]=await Promise.all([
      rpc(s,"system","info"),optional(rpc(s,"network.interface","dump")),
      optional(rpc(s,"uci","get",{config:"wireless"})),
      optional(rpc(s,"luci-rpc","getWirelessDevices")),optional(rpc(s,"mango_guard","status"))
    ]);
    if (current!==s) throw new Expired();
    const interfaces=Array.isArray(net?.interface)?net.interface:[];
    const uplinks=interfaces.filter(i=>["wan","wan6"].includes(i?.interface));
    const wan=uplinks.find(w=>w.up===true)||uplinks[0];
    const lan=interfaces.find(i=>i?.interface==="lan");
    const addr=lan?.["ipv4-address"]?.[0];
    let denied=false;
    const wifi=uci?.values;
    const guard=await WifiGuard.collect(wifi,null,radio,null,async port=>{
      try { return await rpc(s,"hostapd."+port,"get_clients"); }
      catch(e){ if(e instanceof Expired) denied=true; throw e; }
    });
    if (denied||current!==s) throw new Expired();
    if (guard.complete && !document.hidden) {
      journal.observe({at:guard.at,uptime:system.uptime,
        aps:guard.aps.map(a=>({id:a.id+"/"+a.port,clients:a.clients}))});
    } else journal.gap();
    const total=system.memory?.total, free=system.memory?.available;
    return {version,at:Date.now(),uptime:system.uptime,wan:wan?.up,proto:str(wan?.proto).toUpperCase(),
      lan:lan?.up===false?"Отключена":str(addr?.address)+(num(addr?.mask)?"/"+addr.mask:"")||"Нет данных",
      memory:num(total)&&total>0&&num(free)&&free<=total?Math.round(100*(total-free)/total):null,
      aps:networks(wifi,radio,guard),complete:guard.complete,
      radios:wifi?Object.values(wifi).filter(x=>x?.[".type"]==="wifi-device").length:null,
      sensor:sensorInfo(sensor)};
  }
  // Minimal inline drawing. No telemetry or external resources are embedded in this SVG.
  const illustration='<svg class="modelArt" aria-hidden="true" viewBox="0 0 300 270">'+
    '<g fill="none" stroke="#75d9b5" opacity=".17">'+[55,86,116,148].map(r=>'<circle cx="155" cy="145" r="'+r+'"/>').join("")+'</g>'+
    '<g stroke-linecap="round" fill="none"><path d="M70 147 57 76 M109 125 103 59 M187 116 197 56 M224 136 241 74" stroke="#a3deca" stroke-width="7"/>'+
    '<path d="M53 151q0-6 9-9l103-30q8-2 16 1l67 34q5 2 5 9v17q0 6-8 9l-99 35q-8 3-16-1l-71-37q-6-3-6-9z" fill="#193b35" stroke="#b9e7d7" stroke-width="2"/>'+
    '<path d="m55 151 81 41 115-39 M136 192v24" stroke="#b9e7d7" stroke-width="2"/>'+
    '<path d="m68 167 14 7" stroke="#ffb557" stroke-width="4"/>'+
    '<path d="M129 87q21-20 42 0 M137 96q13-13 26 0 M150 105h.1" stroke="#ffbc61" stroke-width="5"/></g></svg>';
  function overview(d) {
    const online=d.wan===true;
    return '<section class="card hero '+(online?"":"off")+'">'+illustration+
      '<span class="status">Интерфейс WAN</span><div class="copy"><h2>'+
      (online?"WAN подключён":d.wan===false?"WAN отключён":"Статус неизвестен")+
      '</h2><p>'+(d.proto?text(d.proto)+' · ':"")+'Xiaomi BE7000</p></div>'+
      luci("network/network","Настроить сеть")+'</section>'+
      '<section class="card">'+heading("Cpu","Роутер")+'<dl>'+
      stat("Время работы",duration(d.uptime))+stat("Адрес LAN",d.lan)+
      stat("Память занята",d.memory==null?"Нет данных":d.memory+" %")+'</dl>'+
      (d.memory==null?"":'<meter aria-label="Память занята" min="0" max="100" value="'+d.memory+'"></meter>')+'</section>';
  }
  function renderWifi(d,details) {
    return '<section class="card">'+heading("Wifi","Wi-Fi",d.radios==null?"":badge("Радиомодули · "+d.radios))+
      (d.aps.length?'<div class="list">'+d.aps.map(a=>{
        const status=a.off?"Выключена":a.up===false?"Радио выключено":a.clients?"Подключено · "+a.clients.length:"Связь неизвестна";
        return '<div class="pair"><div><h3>'+text(a.name)+'</h3><p>'+a.band+(a.channel?" · Канал "+a.channel:"")+'</p></div><div>'+
          '<b class="'+(a.unsafe?"warn":"")+'">'+a.mode+'</b><p>'+status+'</p></div></div>'+
          (details?wifiDetails(a):"");
      }).join("")+'</div>':'<p>Нет сведений о точках доступа.</p>')+
      '<div class="foot">'+(details?'<small>Настройки меняются через LuCI.</small>':navigate("wifi","Проверить защиту"))+
      luci("network/wireless","Настроить Wi-Fi")+'</div></section>';
  }
  function wifiDetails(a) {
    const pmf=["выключена","по возможности","обязательна"][a.pmf]||"нет данных";
    return '<div class="inset"><small>Настройка PMF · '+pmf+'</small></div>'+
      (a.wps?'<p class="warn">Указан WPS. Если он не нужен, отключите его в LuCI.</p>':"")+
      (a.unsafe?'<p class="warn">Проверьте режим защиты в LuCI.</p>':"")+
      (a.clients||[]).map((c,i)=>{
        const protection=c.pmf===null?"PMF неизвестна":c.pmf?"PMF включена":"PMF выключена";
        const auth=c.wpa3===null?"Метод неизвестен":c.wpa3?"WPA3 · SAE":"PSK";
        return '<div class="detail"><b>Устройство '+(i+1)+'</b><div><b>'+auth+'</b><small>'+protection+'</small></div></div>';
      }).join("");
  }
  function guardHelp(d) {
    return '<section class="card">'+heading("ShieldCheck","Защита Wi-Fi")+
      '<p>PMF защищает управляющие кадры. В режиме WPA3 она обязательна. Настройка сети и защита конкретного подключения могут различаться.</p>'+
      '<p>Метод входа указан по ответу hostapd. Подключение по PSK само по себе не исключает поддержку WPA3. Если точка не сообщает метод, он останется неизвестным.</p>'+
      (d.complete?"":'<p class="warn">Данные неполные. Сравнение подключений приостановлено.</p>')+
      '<div class="foot">'+navigate("logs","Журнал подключений")+'</div></section>';
  }
  function alertsAvailable(g) {
    return g?.configured && g.running && g.telegram && g.paused!==null && g.alerts===!g.paused;
  }
  function sensorCard(g,details) {
    const active=g?.running&&g.configured;
    const last=active?g.last:null;
    const label=!g?"Нет данных":!g.configured?"Не настроен":!g.running?"Служба остановлена":
      !last?"Ждём отчёт":g.online===true?"В сети":g.online===false?"Нет связи":"Нет данных";
    const color=last&&g.online===true?"ok":!active||g.online===false?"warn":"";
    const title=details?"ESP32-C5":"Датчик ESP32-C5";
    const signals=last?
      '<div class="data"><div><small>Сигнал</small><b>'+last.rssi+'</b></div><div><small>Канал</small><b>'+last.channel+'</b></div></div>'+
      '<p class="sub">Последний замер · '+date(last.at)+'</p>'+
      (g.online===false?'<p class="warn">Показан последний отчёт. Текущее состояние неизвестно.</p>':"")+
      (details?'<dl>'+stat("Датчик",last.id||"Нет данных")+stat("Отключения",last.drops)+stat("Время работы",duration(last.uptime))+'</dl>':""):
      '<p>'+(!g?"Нет ответа от службы Mango Guard. Проверьте системный журнал.":!g.configured?
        "Завершите привязку датчика к роутеру.":!g.running?"Проверьте службу Mango Guard на роутере.":"Датчик пока не прислал измерений.")+'</p>';
    return '<section class="card">'+heading("Radio",title,badge(label,color))+signals+
      (details?'<p class="sub">Измерения относятся к сети в месте установки датчика. Состояние связи сообщает сам роутер.</p>':'<div class="foot">'+navigate("sensor","Датчик и Telegram")+'</div>')+'</section>';
  }
  function telegram(g) {
    const editable=alertsAvailable(g);
    const enabled=editable && g.alerts;
    const label=editable?(enabled?"Включены":"На паузе"):g?.telegram===false?"Не настроены":"Нет данных";
    return '<section class="card">'+heading("Smartphone","Telegram",badge(label,enabled?"ok":""))+
      (editable?
        '<p>Пауза останавливает только уведомления. Датчик продолжает передавать измерения, журнал остаётся доступным.</p>'+
        '<div class="foot"><button class="secondary" id="alerts" data-enable="'+(!enabled)+'">'+(enabled?"Поставить на паузу":"Возобновить уведомления")+'</button></div>':
        '<p>'+(g?.telegram===false?"Настройте Telegram на самом роутере. Панель не запрашивает токен бота.":"Состояние уведомлений не подтверждено. Обновите данные и проверьте службу на роутере.")+'</p>')+
      '<p class="sub">Данные доступа не отображаются в браузере.</p></section>';
  }
  const eventLine=(name,time,body="")=>'<div class="detail"><div><b>'+text(name)+'</b>'+(body?'<p>'+text(body)+'</p>':"")+
    '</div><small>'+text(date(time))+'</small></div>';
  function sensorEvents(g) {
    return '<section class="card span">'+heading("Clock3","События датчика")+
      (g?.events?.length?g.events.map(e=>eventLine(events[e.kind],e.at,
        e.kind==="drops"&&e.count!==null?"Отключений · "+e.count:"")).join("") :
        '<p>'+(g?.events?"Пока нет событий.":"Список событий недоступен.")+'</p>')+'</section>';
  }
  function logs(d) {
    const rows=journal.events().reverse();
    const kinds={lost:"Отключились",back:"Вернулись",roam:"Сменили точку",gap:"Перерыв в наблюдении",
      reboot:"Возможная перезагрузка",change:"Состав точек изменился"};
    return '<section class="card">'+heading("Activity","Подключения Wi-Fi")+
      '<p>Последние 50 событий в открытой вкладке. Короткие обрывы между опросами могут быть пропущены.</p>'+
      (!d.complete?'<p class="warn">Нет полного списка подключений. Сравнение приостановлено.</p>':"")+
      (rows.length?rows.map(e=>eventLine(kinds[e.kind]+(e.count?" · "+e.count:""),Math.trunc(e.at/1000),
        e.weak?"Со слабым сигналом · "+e.weak:"")).join(""):'<p>Событий пока нет.</p>')+
      '<div class="foot"><button class="secondary" id="export" '+(!rows.length?"disabled":"")+'>'+icon("Download",17)+'Скачать JSON</button>'+
      '<button class="link" id="clear" '+(!rows.length?"disabled":"")+'>Очистить журнал</button></div></section>'+
      '<section class="card">'+heading("Info","Журналы LuCI")+
      '<p>Журнал панели очищается при выходе и перезагрузке вкладки. В выгрузку входят только время, тип события и количество устройств. Причину обрывов можно уточнить в журналах роутера.</p>'+
      '<div class="foot">'+luci("status/logs/wifi","Журнал Wi-Fi")+luci("status/logs/syslog","Системный журнал")+'</div></section>'+
      sensorEvents(d.sensor);
  }
  function exportEvents() {
    const a=document.createElement("a");
    const body=JSON.stringify({schema:"mango-wifi-1",demo:false,events:journal.events()},null,2);
    a.href=URL.createObjectURL(new Blob([body],{type:"application/json"}));
    a.download="mango-wifi.json";
    a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),10000);
  }
  function setNotice(message) {
    $("#notice").hidden=!message;
    $("#notice").textContent=message;
  }
  function render(s) {
    if (current!==s || !s.data) return;
    const d=s.data;
    const focus=$("#cards").contains(document.activeElement)?document.activeElement:null;
    const id=focus?.id, key=focus?.dataset.tab;
    $("#model").textContent="Xiaomi BE7000 · "+d.version;
    $("#heading").textContent=tabs[tab];
    for(const button of all("nav button")){
      if(button.dataset.tab===tab)button.setAttribute("aria-current","page");
      else button.removeAttribute("aria-current");
    }
    $("#updated").textContent=(s.failed?"Нет связи · ":"Обновлено в ")+new Date(d.at).toLocaleTimeString("ru-RU");
    $("#updated").classList.toggle("stale",!!s.failed);
    $("#cards").innerHTML=s.failed?'<section class="card span"><h2>Сведения устарели</h2><p>Восстановите связь с роутером и обновите данные.</p></section>':
      tab==="overview"?overview(d)+renderWifi(d,false)+sensorCard(d.sensor,false):
      tab==="wifi"?renderWifi(d,true)+guardHelp(d):
      tab==="sensor"?sensorCard(d.sensor,true)+telegram(d.sensor)+sensorEvents(d.sensor):logs(d);
    if(id) document.getElementById(id)?.focus({preventScroll:true});
    else if(key) $('#cards [data-tab="'+key+'"]')?.focus({preventScroll:true});
  }
  function showLogin(message="") {
    $("#panel").hidden=true;
    $("nav").hidden=$("#logout").hidden=$("#refresh").hidden=true;
    $("#login").hidden=false;
    $("#password").value="";
    $("#login button").disabled=$("#password").disabled=!secure;
    $("#loginError").textContent=secure?message:"Откройте панель через HTTPS. Пароль по незащищённому соединению не передаётся.";
  }
  function end(s,message="") {
    if(current!==s)return;
    current=null;tab="overview";journal.clear();
    $("#cards").replaceChildren();
    $("#model").textContent=$("#updated").textContent="";
    setNotice("");
    showLogin(message);
    if(s.token) rpc(s,"session","destroy").catch(()=>{});
    s.data=null;s.token="";
  }
  async function update(s,enabled) {
    if(current!==s||s.busy||!s.token)return;
    const change=typeof enabled==="boolean";
    s.busy=true;
    $("#refresh").disabled=true;
    if($("#alerts")) $("#alerts").disabled=true;
    let feedback="";
    try {
      if(change) {
        await verify(s);
        const before=sensorInfo(await rpc(s,"mango_guard","status"));
        if(current!==s)return;
        if(!alertsAvailable(before)||before.alerts===enabled) feedback="Состояние изменилось. Данные обновлены.";
        else {
          const ack=await rpc(s,"mango_guard","alerts",{enabled});
          feedback=ack.ok===true?"":"Не удалось изменить уведомления. Проверьте настройки на роутере.";
        }
      }
      const data=await snapshot(s);
      if(current!==s)return;
      if(change&&!feedback) feedback=alertsAvailable(data.sensor)&&data.sensor.alerts===enabled?
        (enabled?"Уведомления возобновлены.":"Уведомления приостановлены."):"Изменение не подтверждено. Обновите данные.";
      s.data=data;s.failed=false;
      $("#panel").hidden=$("nav").hidden=$("#logout").hidden=$("#refresh").hidden=false;
      $("#login").hidden=true;
      setNotice(feedback);
      render(s);
    }catch(e){
      if(current!==s)return;
      if(e instanceof BoardError) return end(s,"Эта панель предназначена для Xiaomi BE7000 с OpenWrt.");
      if(e instanceof Expired) return end(s,"Доступ отклонён. Войдите заново.");
      if(!s.data) return end(s,"Не удалось получить данные с роутера. Проверьте подключение.");
      journal.gap();s.failed=true;
      setNotice(change?"Ответ не получен. Повторная команда не отправлялась. Проверьте состояние после обновления.":"Не удалось получить данные с роутера.");
      render(s);
    }finally{
      s.busy=false;
      if(current===s){
        $("#refresh").disabled=false;
        if($("#alerts"))$("#alerts").disabled=false;
      }
    }
  }
  function theme(dark) {
    document.documentElement.classList.toggle("dark",dark);
    $("#theme").innerHTML=icon(dark?"Sun":"Moon");
  }
  if (window!==window.top)return;
  for(const el of all("[data-icon]"))el.insertAdjacentHTML("afterbegin",icon(el.dataset.icon));
  theme(matchMedia("(prefers-color-scheme: dark)").matches);
  showLogin();
  $("form").addEventListener("submit",async e=>{
    e.preventDefault();
    if(current || !secure)return;
    const input=$("#password");
    if(!input.value)return;
    $("#login button").disabled=true;
    const s=current={token:"",idle:Date.now()};
    try{
      const login=rpc(s,"session","login",{username:"root",password:input.value,timeout:600});
      input.value="";
      const {ubus_rpc_session:token}=await login;
      if(!/^[a-f\d]{32}$/.test(token)||/^0+$/.test(token))throw new Expired();
      s.token=token;
      if(current!==s){rpc(s,"session","destroy").catch(()=>{});return;}
      await update(s);
    }catch(e){
      end(s,e instanceof Expired?"Проверьте пароль администратора.":"Нет ответа от роутера.");
    }
  });
  document.addEventListener("click",e=>{
    const button=e.target.closest("button");
    if(!button || button.disabled)return;
    if(button.id==="theme")return theme(!document.documentElement.classList.contains("dark"));
    const s=current;
    if(!s?.data)return;
    if(button.id==="logout")return end(s);
    if(button.id==="refresh")return update(s);
    if(button.id==="alerts"&&!s.failed&&alertsAvailable(s.data.sensor))
      return update(s,button.dataset.enable==="true");
    if(button.id==="export")return exportEvents();
    if(button.id==="clear"){journal.clear();return render(s);}
    if(Object.hasOwn(tabs,button.dataset.tab)){
      tab=button.dataset.tab;
      render(s);
      window.scrollTo(0,0);
      if(!button.closest("nav"))$("#heading").focus({preventScroll:true});
    }
  });
  function tick(){
    const s=current;
    if(!s?.data)return;
    if(Date.now()-s.idle>=600000)return end(s,"Сеанс завершён после 10 минут бездействия.");
    if(!document.hidden)update(s);
  }
  for(const event of ["pointerdown","keydown"])document.addEventListener(event,()=>{
    if(current)current.idle=Date.now();
  });
  document.addEventListener("visibilitychange",()=>document.hidden?journal.gap():tick());
  window.addEventListener("pagehide",()=>{if(current)end(current);});
  setInterval(tick,30000);
})();
