"use strict";
const WifiGuard = (() => {
  function pmf(v) {
    return [0,1,2,"0","1","2"].includes(v) ? Number(v) : null;
  }
  const yes=v=>v===true||v===1;
  function link(info) {
    if(!yes(info?.assoc)||!yes(info.authorized)) return {pmf:null,wpa3:null};
    const pmf=yes(info.mfp)?true:[0,false].includes(info.mfp)?false:null;
    const suites=[info.akm,info.key_mgmt].filter(v=>v!=null).map(v=>{
      if(typeof v!=="string") return null;
      const s=v.trim().toUpperCase();
      if(["SAE","FT-SAE","00-0F-AC-8","00-0F-AC-9"].includes(s)) return true;
      if(["PSK","WPA-PSK","FT-PSK","WPA-PSK-SHA256","00-0F-AC-2","00-0F-AC-4","00-0F-AC-6"].includes(s)) return false;
      return null;
    });
    return {pmf,wpa3:suites.length && suites.every(x=>x===suites[0])?suites[0]:null};
  }
  const words=v=>typeof v==="string"?v.split(/\s+/).filter(Boolean):Array.isArray(v)?v:[];
  // This is a profile check. It cannot prove reachability at runtime.
  function evaluateGuestProfile(p) {
    const fields=[
      ["isolate","Проверьте изоляцию устройств в точке доступа."],
      ["lan","Сверьте привязку сети к зоне и переходы в другие зоны."],
      ["separate","Проверьте, что у гостей свой файл без статического ключа."]
    ];
    const hints=[];
    for(const [key,hint] of fields) if(p[key]!==true) hints.push(hint);
    if(!hints.length) hints.push("Профиль совпадает. Доступность локальных устройств нужно проверить отдельно.");
    return hints;
  }
  function firewall(fw,net){
    if(!fw || !Object.keys(fw).length)return null;
    const rules=Object.values(fw).filter(r=>r && !["0",0,false,"off","false"].includes(r.enabled));
    const zones=rules.filter(r=>r[".type"]==="zone"&&(r.name===net||words(r.network).includes(net)));
    if(zones.length!==1)return null;
    const z=zones[0];
    if(z.name!==net||words(z.network).length!==1||words(z.network)[0]!==net||z.device||
      ![z.input,z.forward].every(v=>["DROP","REJECT"].includes(v)))return false;
    for (const r of rules){
      const type=r[".type"];
      if(type==="defaults" && [r.flow_offloading,r.flow_offloading_hw].some(v=>v==="1"||yes(v)))return null;
      if(type==="zone"&&r.name==="wan"){
        const targets=[...words(r.network),...words(r.device)];
        if(targets.some(v=>["lan","br-lan","mguest","mguest2","br-mguest","br-mguest2"].includes(v)))return false;
        if(r.device||r.subnet||!targets.length||targets.some(v=>!["wan","wan6"].includes(v)))return null;
      }
      if(type==="include")return null;
      if(["forwarding","rule","redirect"].includes(type)){
        if(words(r.src).length && !words(r.src).some(s=>s===net||s==="*"||String(s).startsWith("!")))continue;
        if(type==="forwarding" && r.src===net && r.dest==="wan")continue;
        if(type==="rule" && ["REJECT","DROP"].includes(r.target))continue;
        if(type==="rule" && r.src===net && !r.dest && r.target==="ACCEPT" &&
          words(r.proto).length===1 && words(r.proto)[0]==="udp" && r.src_port==="68" && r.dest_port==="67")continue;
        return false;
      }
    }
    return true;
  }
  // Only expose a warning. Never propagate a configured PIN to the panel.
  function wpsRisk(ap){
    return [ap.wps_pushbutton,ap.wps_label,ap.wps_pin,ap.wps_state]
      .some(x=>x!=null && !["",false,0,"0","false","off","disabled"].includes(x));
  }
  function sharedFile(value,file){
    if(value==null || value==="")return false;
    if(typeof value!=="string" || !value.startsWith("/"))return true;
    const parts=value.split("/").filter(p=>p && p!==".");
    if(parts.includes(".."))return true;
    if(parts[0]==="tmp" && parts[1]==="run")parts[0]="var";
    return "/"+parts.join("/")===file;
  }
  function guests(wifi,fw) {
    const all=Object.values(wifi||{}).filter(x=>x?.[".type"]==="wifi-iface");
    return ["A","B"].map((room,i)=>{
      const suffix=i?"2":"", net="mguest"+suffix, name="mgstay"+suffix, file="/var/run/mango-stay"+suffix+".psk";
      const candidates=all.filter(x=>x.ifname===name||words(x.network).includes(net)||x.wpa_psk_file===file);
      const row={room,present:null,isolate:null,lan:null,separate:null,pmf:null};
      if(!wifi||!Object.keys(wifi).length||candidates.length>1)return row;
      if(!candidates.length)return {...row,present:false};
      const [ap]=candidates, networks=words(ap.network);
      const right=ap.mode==="ap" && ap.ifname===name && networks.length===1 && networks[0]===net;
      const opts=[ap.isolate,ap.ap_isolate];
      return {room,present:true,wps:wpsRisk(ap),pmf:pmf(ap.ieee80211w),
        isolate:opts.some(v=>v==="0")?false:opts.every(v=>v==="1")?true:null,
        lan:right?firewall(fw,net):false,
        separate:right && ap.encryption==="psk2" && ap.wpa_psk_file===file &&
          !Object.keys(ap).some(k=>/^key[0-9]*$|^sae_password$/.test(k)&&ap[k]) &&
          !all.some(x=>x!==ap && sharedFile(x.wpa_psk_file,file))};
    });
  }

  function createJournal(){
    const MAX_EVENTS=50, WEAK=-75, GAP_MS=75000, MAX_CLIENTS=512;
    const history=[], missing=new Set();
    const clone=o=>({...o});
    let prev=null;
    const add=(at,kind,count=0,weak=0)=>{
      history.push({at,kind,count,weak});
      if(history.length>MAX_EVENTS)history.shift();
    };
    const clear=()=>{history.length=0;missing.clear();prev=null;};
    function gap(at=Date.now()){
      if(prev) add(at,"gap");
      prev=null;
      missing.clear();
    }
    // Compare by station across all APs. A roam isn't a loss or a return.
    // A pause drops both maps so a new baseline cannot imply any events.
    function observe({at,uptime,aps}){
      if(!Array.isArray(aps)||!aps.length||!Number.isFinite(uptime)||uptime<0||!Number.isSafeInteger(at))return gap();
      const ids=JSON.stringify(aps.map(a=>a.id).sort());
      const next=new Map();
      for(const {id,clients} of aps){
        if(!Array.isArray(clients))return gap(at);
        for(const {mac,signal} of clients){
          if(next.has(mac)||next.size>=MAX_CLIENTS) return gap(at);
          next.set(mac,{id,weak:Number.isFinite(signal)&&signal<=WEAK});
        }
      }
      if(prev){
        const dt=at-prev.at;
        const stop=uptime<prev.uptime?"reboot":dt<=0||dt>GAP_MS?"gap":prev.ids!==ids?"change":null;
        if(stop){
          add(at,stop);missing.clear();
        }else{
          let lost=0,weak=0,back=0,roam=0;
          for(const [mac,last] of prev.clients){
            if(!next.has(mac)){
              lost++; if(last.weak)weak++;
              missing.add(mac);
              if(missing.size>MAX_CLIENTS)missing.delete(missing.values().next().value);
            }else if(next.get(mac).id!==last.id)roam++;
          }
          for(const mac of next.keys())if(missing.delete(mac))back++;
          if(lost)add(at,"lost",lost,weak);
          if(back)add(at,"back",back);
          if(roam)add(at,"roam",roam);
        }
      }
      prev={at,uptime,clients:next,ids};
    }
    return {observe,gap,clear,reset:clear,events:()=>history.map(clone)};
  }

  // Snapshot boundary. Keep only explicitly typed, non-secret evidence.
  function clients(data, stations, port) {
    const rows = data?.clients;
    if (!rows || typeof rows !== "object" || Array.isArray(rows)) return null;
    const seen = new Set(), out = [];
    for (const [raw, info] of Object.entries(rows)) {
      const mac = raw.toUpperCase();
      if (!validMac(mac) || seen.has(mac) || seen.size >= 256 ||
          ![0,1,true,false].includes(info?.assoc)) return null;
      seen.add(mac);
      if (!info.assoc) continue;
      const peers = stations.filter(s=>s?.ap===port && s.mac===mac);
      const extra = peers.length===1 ? peers[0] : null;
      const facts = link(info);
      const checked = info.authorized===true || info.authorized===1;
      const merge = (a,b,absent) => {
        if(!checked || (a==null && !absent))return null;
        return typeof b!=="boolean" ? a : a==null||a===b ? b : null;
      };
      const signal = extra?.signal ?? info.signal;
      out.push({mac, pmf:merge(facts.pmf,extra?.pmf,info.mfp==null),
        wpa3:merge(facts.wpa3,extra?.sae,info.akm==null && info.key_mgmt==null),
        signal:Number.isInteger(signal) && signal<0 && signal>=-127 ? signal : null});
    }
    return out;
  }
  async function collect(wifi, fw, status, extra, read) {
    const aps=[], used=new Set(), stations=Array.isArray(extra?.stations)?extra.stations:[];
    let complete=!!wifi;
    for (const [id, ap] of Object.entries(wifi||{})) {
      if (ap?.[".type"]!=="wifi-iface" || ap.mode!=="ap") continue;
      const radio=wifi[ap.device], info=status?.[ap.device];
      if (ap.disabled==="1" || radio?.disabled==="1") continue;
      const ports = Array.isArray(info?.interfaces) ? info.interfaces.filter(v=>v?.section===id) : [];
      const port=ports.length===1 ? ports[0].ifname : null;
      if (aps.length>=12) { complete=false; break; }
      const row={id, wps:wpsRisk(ap), pmf:pmf(ap.ieee80211w), port:null, clients:null};
      aps.push(row);
      if (used.has(port)) {
        for(const other of aps)if(other.port===port)other.port=null;
        complete=false;
        continue;
      }
      if (radio?.[".type"]!=="wifi-device" || info?.up!==true ||
          typeof port!=="string" || !/^[\w][\w.-]{0,14}$/.test(port)) {
        complete=false;
        continue;
      }
      row.port=port;
      used.add(port);
    }
    await Promise.all(aps.map(async row=>{
      if (!row.port) return;
      try { row.clients=clients(await read(row.port),stations,row.port); }
      catch { row.clients=null; } // optional read can be unavailable without expiring the login
      if (!row.clients) complete=false;
    }));
    const unique=new Set();
    for(const a of aps) for(const c of a.clients||[]){
      if(unique.has(c.mac) || unique.size>=512)complete=false;
      unique.add(c.mac);
    }
    return {aps,complete:complete && aps.length>0, guests:guests(wifi,fw), at:Date.now()};
  }

  const none="Неизвестно";
  const labels=["Выключена","По возможности","Обязательна"];
  const mode=m=>labels[m]??none;
  const stamp=at=>new Date(at).toLocaleTimeString("ru-RU");
  const fresh=g=>g && !failure && Date.now()>=g.at && Date.now()-g.at<=75000;
  function card(){
    const g=state.guard;
    if (stock) return '<section class="card"><h2>Защита Wi-Fi</h2><p>На BE7000 нет данных PMF и WPA3 по устройствам. Проверьте изоляцию гостей и журнал в штатной панели Xiaomi.</p></section>';
    return '<section class="card"><div class="row"><h2>Защита Wi-Fi</h2>'+icon("ShieldCheck")+'</div>'+
      '<p>Защита кадров PMF, совместимость с WPA3, изоляция гостей и журнал отключений.</p>'+
      '<button class="primary" data-action="wifiGuard" aria-haspopup="dialog">Открыть проверку</button>'+
      '<small class="note">'+(fresh(g)?(demo?"Пример":"Опрос")+" в "+stamp(g.at)+(g.complete?"":" · Неполные данные"):"Нет свежих данных")+' · Только чтение</small></section>';
  }
  const fact=(name,text,status)=>'<div class="wgRow"><span>'+esc(name)+'</span><b class="'+(status===false?"wgAlert":status===true?"wgOk":"")+'">'+esc(text)+'</b></div>';
  const wpsHint=ap=>ap?.wps?'<p class="wgAlert">В настройках указан WPS. Если он не нужен, отключите его в LuCI.</p>':"";
  function networks(g){
    const aps=state.wifi||[];
    return '<p>PMF защищает управляющие кадры Wi-Fi. Для WPA3 она обязательна. В смешанном режиме проверяйте каждое подключение.</p>'+
      (aps.map(n=>{
        const ap=g.aps.find(a=>a.id===n.id);
        const needs=n.encryption==="sae";
        return '<section class="wgBox"><h3>'+esc(n.ssid||"Без названия")+'</h3>'+
          fact("Режим сети",({psk2:"WPA2",sae:"WPA3","sae-mixed":"WPA2 / WPA3",none:"Открытая сеть"})[n.encryption]||n.encryption,n.encryption==="none"?false:null)+
          wpsHint(ap)+
          (/^(?:wep|psk$|psk[+-]mixed|psk\+)|tkip/i.test(n.encryption)?'<p class="wgAlert">Устаревший режим. Проверьте возможность перехода на WPA2 с AES или WPA3.</p>':"")+
          fact("Настройка PMF",!n.enabled?"Точка выключена":mode(ap?.pmf),ap?.pmf===0?false:ap?.pmf===2?true:null)+
          (ap?.pmf===0||needs&&ap?.pmf===1?'<p class="wgAlert">Проверьте PMF в LuCI и поддержку на старых устройствах.</p>':'')+
          (!n.enabled?"":connections(ap))+'</section>';
      }).join("")||'<p>Нет данных о домашних точках.</p>')+
      '<p>Поддержку WPA3 Personal подтверждает соединение с SAE или FT-SAE. Подключение по WPA2 не исключает поддержку WPA3. Сверьте остальные устройства в разделе «Сценарии Wi-Fi».</p>';
  }
  function connections(ap){
    if(!ap?.clients)return "<p>Список подключений недоступен. Состояние PMF и WPA3 для устройств неизвестно.</p>";
    if(!ap.clients.length)return "<p>Сейчас нет подключений.</p>";
    return ap.clients.map(({mac,pmf,wpa3,signal},i)=>{
      const label=state.devices?.find(d=>d.mac===mac)?.name || "Устройство "+(i+1);
      return '<div class="wgClient"><strong>'+esc(label)+'</strong>'+
        (signal!=null?' · '+signal+' дБм':'')+'</div>'+
        fact("PMF в соединении",pmf==null?none:pmf?"Включена":"Выключена",pmf)+
        fact("WPA3",wpa3==null?none:wpa3?"Подтверждён · SAE":"Сейчас WPA2",wpa3||null)+
        ((wpa3||ap.pmf===2)&&pmf===false||pmf===true&&ap.pmf===0?'<small class="wgAlert">Показания расходятся. Проверьте повторно.</small>':'');
    }).join("");
  }
  function guestView(g){
    const tri=(name,v)=>fact(name,v==null?none:v?"По профилю":"Проверить",v);
    return '<p>Сверка конфигурации OpenWrt. Отдельный файл пароля не доказывает, что ключ действует.</p>'+g.guests.map(x=>
      '<section class="wgBox"><h3>Гости '+x.room+'</h3>'+
      (x.present===false?"Профиль не найден.":x.present===null?"Нет данных об однозначной привязке сети.":
      tri("Изоляция клиентов",x.isolate)+tri("Запрет доступа к LAN",x.lan)+tri("Отдельный файл пароля",x.separate)+
      wpsHint(x)+fact("Настройка PMF",mode(x.pmf),x.pmf===0?false:null)+
      '<p>'+evaluateGuestProfile(x).join(" ")+'</p>'+
      (x.pmf===0?"<small>Защита кадров отключена. Перед изменением проверьте совместимость гостевого профиля.</small>":""))+
      '</section>').join("")+
      '<p>До выдачи доступа проверьте с двух гостевых устройств, что они не видят друг друга, домашнюю сеть и панель роутера.</p>';
  }

  const journal=createJournal();
  let tab="guardNet", seeded=false;
  function observe(s) {
    if (demo) {
      const aps=s.wifi.filter(n=>n.enabled).map((n,i)=>({id:n.id,port:n.id,pmf:i?2:1,
        clients:s.devices.filter(d=>d.network===n.id).map((d,j)=>({
          mac:d.mac,pmf:i?true:j===1?false:true,wpa3:i||j===0?true:j===1?false:null,signal:-46-j*8
        }))}));
      const at=Date.now(), uptime=s.uptime;
      s.guard={at,aps,complete:aps.length>0,guests:[
        {room:"A",present:true,isolate:true,lan:true,separate:true,pmf:0},
        {room:"B",present:true,isolate:null,lan:true,separate:true,pmf:1}
      ]};
      if (!seeded && aps.length) {
        seeded=true;
        const seed=aps.map(a=>({...a,id:a.id+"/"+a.port}));
        seed[0].clients=seed[0].clients.map((c,i)=>i?c:{...c,signal:-79});
        journal.observe({at:at-60000,uptime:uptime-60,aps:seed});
        journal.observe({at:at-30000,uptime:uptime-30,aps:seed.map(a=>({...a,clients:a.clients.slice(1)}))});
      }
    }
    const g=s.guard;
    if(!g?.complete || document.hidden) return journal.gap();
    journal.observe({at:g.at,uptime:s.uptime,aps:g.aps.map(a=>({id:a.id+"/"+a.port,clients:a.clients}))});
  }
  function reset(){ journal.reset();seeded=false;tab="guardNet"; }
  function logView(){
    const events=journal.events().reverse();
    const names={lost:"Отключились",back:"Вернулись",roam:"Сменили точку",gap:"Перерыв в наблюдении",reboot:"Возможная перезагрузка",change:"Состав точек изменился"};
    return '<p>До 50 записей в этой вкладке. Сравниваем полные опросы примерно раз в 30 секунд. Короткие обрывы можно пропустить. Смена точки не считается отключением. Слабый сигнал — от −75 дБм и ниже.</p>'+
      '<div class="wgActions"><button data-action="guardExport" '+(!events.length?"disabled":"")+'>Скачать JSON</button>'+
      '<button data-action="guardClear" '+(!events.length?"disabled":"")+'>Очистить журнал</button></div>'+
      (events.length?events.map(e=>'<div class="wgClient">'+fact(names[e.kind]+(e.count?" · "+e.count:""),new Date(e.at).toLocaleString("ru-RU"),e.kind==="lost"?false:null)+
        (e.kind==="lost"&&e.count>=3?'<small class="wgAlert">Групповое отключение. Проверьте питание и доступность точки.</small>':"")+
        (e.weak?'<small>Слабый сигнал до отключения · '+e.weak+'</small>':'')+'</div>').join(""):'<p>Нет записей. Оставьте панель открытой для наблюдения.</p>')+
      '<p>Время соответствует опросу. Пропуск может быть связан со сном устройства или паузой вкладки. Сам по себе обрыв не доказывает атаку.</p>';
  }
  function update(){
    const view=$("#guardView");
    if(!modal.open || !view) return;
    const g=state.guard, ok=fresh(g);
    const old=document.activeElement;
    const focus=view.contains(old)?old.dataset.action:null;
    const position=modal.scrollTop;
    const source=demo?"Демонстрационные данные":tab==="guardGuest"?"Конфигурация UCI":"UCI · hostapd · телеметрия";
    view.innerHTML='<div class="wgRow"><small>'+source+(g?" · "+stamp(g.at):"")+'</small></div>'+
      (!ok?'<p class="wgAlert">Нет свежих данных. Обновите состояние.</p>':
       !g.complete?'<p class="wgAlert">Неполный опрос. Сравнение подключений приостановлено.</p>':'')+
      (tab==="guardLog"?logView():ok?tab==="guardGuest"?guestView(g):networks(g):"");
    if(focus) view.querySelector('[data-action="'+focus+'"]')?.focus({preventScroll:true});
    modal.scrollTop=position;
  }
  function action(key) {
    if(key==="guardRefresh"){
      if(busy)return;
      const button=modal.querySelector("[data-action=guardRefresh]");
      button.disabled=true;
      button.textContent="Обновляем…";
      return refresh().finally(()=>{button.disabled=false;button.textContent="Обновить данные";});
    }
    if(key==="guardExport"){
      const data={schema:"mango-wifi-1",demo,events:journal.events()};
      const a=document.createElement("a");
      a.href=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:"application/json"}));
      a.download="mango-wifi.json";a.click();
      setTimeout(()=>URL.revokeObjectURL(a.href),5000);
      return;
    }
    if(key==="guardClear"){journal.clear();update();return;}
    if(key==="wifiGuard"){
      tab="guardNet";
      show("Защита Wi-Fi",'<div class="wgTabs" role="group" aria-label="Раздел проверки">'+
        [["guardNet","Защита"],["guardGuest","Гости"],["guardLog","Журнал"]].map(([k,v])=>
        '<button data-action="'+k+'">'+v+'</button>').join("")+
        '</div><div id="guardView"></div><div class="wgActions"><button data-action="guardRefresh">Обновить данные</button><small>Только чтение</small></div>');
    } else tab=key;
    modal.querySelectorAll(".wgTabs button").forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.action===tab)));
    modal.scrollTop=0;
    update();
  }
  return {wpsRisk,collect,observe,gap:journal.gap,reset,card,action,update,pmf,link,clients,guests,createJournal,evaluateGuestProfile};
})();
