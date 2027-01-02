"use strict";
// Local, redacted inputs only. No requests to an operator or a device.
function fieldCases({add, check, num, count, list, name, bool, sum, round, group, ordered, unique}) {
 const avg = a=>a.length ? round(sum(a)/a.length) : null;
 const median = a=>{
   const b=[...a].sort((x,y)=>x-y);
   return b.length ? (b[Math.floor((b.length-1)/2)]+b[Math.floor(b.length/2)])/2 : null;
 };
 // A local training heuristic, not an outage verdict. Keep the input order.
 const delaySummary = samples => {
   const middle = median(samples);
   return {
     "Медиана, мс":middle,
     "Скачки, мс":samples.length<3 ? [] : samples.filter(t=>t>3*middle),
     "Порог скачка":samples.length<3 ? "нужно хотя бы три замера" : "строго выше трёх медиан",
   };
 };
 const signed = x=>num(x,-1e6,1e6);
 const interval = (a,b)=>round(num(b,num(a))-a);

 function stable(rows, fits, start){
   let count=0;
   for(const row of rows){
     if(row.t<=start) continue;
     count=fits(row)?count+1:0;
     if(count===3)return round(row.t-start);
   }
   return null;
 }
 add("pppoe","PPPoE · журнал подключения",
 "Секунды по возрастанию. Коды PADI, PADO, PADR, PADS, LCP, AUTH_FAIL, CARRIER_DOWN, PADT, IPCP, IPv6CP, IPCP_FAIL, IPv6CP_FAIL. Замените имя концентратора ac и номер сеанса id локальными метками. retry — пауза оператора, с. В экспорт попадают только коды, интервалы и итоговые расчёты.",{
  retry:60,contract:[35],terminal:[35],router:[35],previousMru:1492,
  events:[{t:0,code:"PADI"},{t:1,code:"PADO",ac:"A"},{t:2,code:"PADR",ac:"A"},{t:3,code:"PADS",ac:"A",id:3},{t:4,code:"LCP",mru:1480},{t:10,code:"IPCP"},{t:11,code:"IPv6CP_FAIL"}]
 },d=>{
   const labels={PADI:"ожидание ответа оператора",PADO:"концентратор найден",PADR:"ожидание сеанса",PADS:"сеанс открыт",LCP:"согласование линии",AUTH_FAIL:"отказ авторизации",CARRIER_DOWN:"проверьте кабель Ethernet",PADT:"сеанс завершён",IPCP:"IPv4 выдан",IPv6CP:"IPv6 согласован",IPCP_FAIL:"отказ IPCP",IPv6CP_FAIL:"отказ IPv6CP"};
   const events=ordered(d.events), history=[], attempts=[], closed=[];
   let phase="нет активного сеанса", ac, id, start=null, ip=null, v4="ожидание",v6=v4,mru=null,foreign=0;
   const negotiation = new Set(["LCP","IPCP","IPv6CP","IPCP_FAIL","IPv6CP_FAIL"]);
   let outside=0;
   for(const r of events){
     check(Object.hasOwn(labels,r.code),"Неизвестная стадия");
     const {code,t}=r;
     if(code==="PADI"){
       attempts.push(t); ac=id=undefined; start=ip=mru=null; v4=v6="ожидание";
     }
     if(code==="PADR")ac=name(r.ac);
     if((ac!=null && r.ac!=null && ac!==r.ac)||(id!=null && r.id!=null && id!==r.id)){foreign++;continue}
     // Late negotiation messages do not reopen a closed session. Only PADS
     // can provide a new session start, including when a capture starts there.
     if(start===null && negotiation.has(code)){outside++;continue}
     if(code==="PADS"){
       ac=name(r.ac);id=count(r.id,1,65534);start=t;
       ip=mru=null;v4=v6="ожидание";
     }
     if(code==="LCP")mru=count(r.mru,1,65535);
     if(code==="IPCP"){v4="есть";ip=interval(start,t)}
     if(code==="IPv6CP")v6="есть";
     if(code==="IPCP_FAIL"){v4="отказ";ip=null}
     if(code==="IPv6CP_FAIL")v6="отказ";
     if(code==="PADT"||code==="CARRIER_DOWN"||code==="AUTH_FAIL"){
       if(start!==null && code!=="AUTH_FAIL")closed.push(t);
       v4=v6="отключено";start=ip=mru=null;
     }
     phase=labels[code];
     history.push([code,interval(events[0].t,t)]);
   }
   const tags=[...list(d.terminal,0,2),...list(d.router,0,2)];
   [...tags,...list(d.contract,0,4)].forEach(v=>count(v,1,4094));
   const gaps=closed.slice(1).map((t,i)=>t-closed[i]);
   return {"Стадия":phase,IPv4:v4,IPv6:v6,"IPCP, с":ip,"Чужие":foreign,"Вне сеанса":outside,
    "Метки VLAN":JSON.stringify(tags)===JSON.stringify(d.contract)?"совпадают":tags.length===2&&d.contract.length===1?"двойная метка":"сверьте договор",
    "Суточный лимит возможен":gaps.length>=2&&gaps.every(x=>Math.abs(x-86400)<=60),
    "За минуту, максимум":attempts.reduce((m,t)=>Math.max(m,attempts.filter(at=>at<=t&&at>t-60).length),0),
    "Пауза, с":num(d.retry),"MRU ранее и теперь, Б":[count(d.previousMru),mru],"Стадии от начала, с":history};
 });
 add("iptv","IPTV · подписки и потери",
 "Снимок MDB. Одна строка на зрителя, left отмечает вышедшего. Разрешение задаётся парой источник/группа. Время в секундах. packets — наблюдения, fast — порты быстрого выхода. Дорожки содержат порядковые номера MPEG-TS с полезной нагрузкой, без сбросов и повтора.",{
  now:30,rate:12,pauses:[],change:[0,0.1,0.6,1.1],fast:[],guest:"guest",
  viewers:["lan1","lan1","lan2"].map((port,i)=>({port,source:"s1",group:"g1",mbps:6,left:i===0,query:20,ttl:60})),
  packets:[{port:"lan1",source:"s1",group:"g1",n:35},{port:"guest",source:"s1",group:"g1",n:1}],
  tracks:{audio:[14,15,1],video:[0,1,2]}
 },d=>{
   const now=num(d.now), views=list(d.viewers,0), key=r=>JSON.stringify([name(r.source),name(r.group)]);
   const live=views.filter(v=>!bool(v.left)&&num(v.query,0,now)+num(v.ttl)>now);
   const streams=group(live,key);
   const incoming=sum(streams.map(([,g])=>{
     check(g.every(v=>num(v.mbps)===g[0].mbps),"Укажите одну скорость для пары");
     return g[0].mbps;
   }));
   const [t,join,packet,ready]=list(d.change,4,4), observed=list(d.packets,0).filter(v=>count(v.n)>0);
   const tracks=Object.entries(d.tracks).map(([track,cc])=>{
     list(cc).forEach(i=>count(i,0,15));
     return [name(track),sum(cc.slice(1).map((x,i)=>(15+x-cc[i])%16))];
   });
   return {"Группы и порты":streams.map(([,g])=>[g[0].group,g[0].source,unique(g.map(v=>name(v.port)))]),
    "Риск ухода":list(d.fast,0).filter(port=>live.some(v=>v.port===port&&views.some(o=>o!==v&&o.port===port&&key(o)===key(v)))),
    "Подписка, данные, декодер, с":[interval(t,join),interval(join,packet),interval(packet,ready)],
    "Вход, Мбит/с":incoming,"Эфир, %":round(100*incoming/num(d.rate,0.001)),
    "Паузы после истечения":views.filter(v=>!v.left&&v.query+v.ttl<=now)
      .flatMap(v=>list(d.pauses,0,128).filter(t=>num(t,0,now)>=v.query+v.ttl)
      .map(t=>[v.port,v.query,v.query+v.ttl,t])),
    "Истекли, последний запрос":views.filter(v=>!v.left&&v.query+v.ttl<=now).map(v=>[v.port,v.query]),
    "Гостевые пакеты":sum(observed.filter(v=>v.port===name(d.guest)).map(v=>v.n)),
    "Без подписки":unique(observed.filter(v=>!live.some(o=>key(v)===key(o)&&v.port===o.port)).map(v=>v.port)),
    "Дорожки":Object.fromEntries(tracks)};
 });
 add("discovery","DNS-SD · инвентаризация служб",
 "Время в секундах. full — имя экземпляра и тип службы, точка в имени экранируется обратной косой чертой. Применяются фильтры типов и сегментов. TXT заменяется списком ключей. Не вводите секреты. bridges — двусторонние связи.",{
   now:19,segment:"home",allowed:["_ipp._tcp"],bridges:[["a","b"],["b","c"],["c","a"]],
   records:["Office\\.2","Old"].map((label,i)=>({full:label+"._ipp._tcp.local.",host:"box",port:631,addr:"fe80::3",segment:"work",open:false,t:i?19:0,ttl:i?0:120,txt:{model:"demo"}})),
   queries:Array.from({length:10},(_,t)=>({t,type:"_ipp._tcp"}))
 },d=>{
   const now=num(d.now), permitted=list(d.allowed,0), records=new Map();
   for(const r of [...list(d.records,0)].sort((a,b)=>a.t-b.t)){
     const match=name(r.full).match(/^((?:\\.|[^.\\])+)[.](_[\w-]+[.]_(?:tcp|udp))(?:[.]local[.]?)?$/i);
     check(match,"Проверьте имя службы");
     const end=num(r.t)+(num(r.ttl)||1);
     if(r.t>now)continue;
     const id=JSON.stringify([r.segment,r.full,r.host,r.port,r.addr]);
     if(end<=now){records.delete(id);continue}
     const address=name(r.addr).toLowerCase();
     const local=/^(?:fe[89ab][0-9a-f]:|169[.]254[.])/.test(address);
     records.set(id,{Имя:match[1].replace(/\\(.)/g,"$1"),Тип:match[2],Узел:name(r.host),Порт:count(r.port,1,65535),
       Видна:name(r.segment)===name(d.segment)||permitted.includes(match[2]),
       Адрес:local&&r.segment!==d.segment?null:address,Открыта:bool(r.open),TXT:Object.keys(r.txt)});
   }
   const parent=new Map();
   function root(k){while(parent.has(k))k=parent.get(k);return k}
   let cycle=false;
   for(const [a,b] of list(d.bridges,0)){
     const x=root(name(a)),y=root(name(b));if(x===y)cycle=true;else parent.set(x,y);
   }
   const cards=[...records.values()];
   return {"Объявления":cards,"В сегменте":unique(cards.filter(r=>r.Видна).map(r=>r.Тип)),
     "Старые имена":group(cards,r=>r.Узел+":"+r.Порт).map(([,rows])=>unique(rows.map(r=>r.Имя))).filter(r=>r.length>1),
     "Повторы по минутам":group(list(d.queries,0),q=>Math.floor(num(q.t)/60)).map(([m,g])=>{
       const duplicates=g.length-unique(g.map(q=>name(q.type))).length;
       return [m,duplicates,g.length,round(100*duplicates/g.length)];
     }),
     "Цикл":cycle};
 });
 add("ipp","IPP · проверка виртуальной очереди",
 "Локальная модель ответа Get-Printer-Attributes и выдачи заданий. Только тестовые данные. Укажите тип ответа, код, причину задержки, имя сервера и DNS-имя сертификата. При потере ответа нужна сверка с очередью. Ни один документ не отправляется.",{
  type:"application/ipp",operation:"Get-Printer-Attributes",status:0,request:1,reply:1,queue:"media-empty",
  host:"printer.test",cert:"printer.test",redirect:false,formats:["application/pdf"],client:["application/pdf"],
  pages:6,ppm:3,latency:[520,24,23,25],segments:["home","guest"],allowed:["home"],responseLost:true,listed:true
 },d=>{
   const timing=list(d.latency).map(t=>num(t));
   const status=count(d.status,0,65535);
   const safe=!bool(d.redirect)&&name(d.host).toLowerCase()===name(d.cert).toLowerCase();
   const online=safe&&d.type==="application/ipp"&&d.operation==="Get-Printer-Attributes"&&count(d.request,1)===count(d.reply,1)&&status<=255&&Array.isArray(d.formats);
   const common=online?list(d.client).filter(f=>list(d.formats).includes(f)):[];
   const found=!bool(d.responseLost)||bool(d.listed);
   const allowed=new Set(list(d.allowed,0).map(name));
   const received=unique(list(d.segments).map(name)).filter(s=>allowed.has(s));
   const reason=!safe?"остановлено до отправки":
     !online?"не подтверждён IPP":
     !common.length?"нет общего формата":
     !received.length?"нет разрешённых сегментов среди выбранных":
     !found?"исход неизвестен, проверьте очередь":null;
   check(["media-empty","paused","ready","unknown"].includes(d.queue));
   return {"Связь":online,"Очередь":online?d.queue:"нет данных",
     "Проверка":reason??"принято",
     "Заявки":reason?0:received.length,"Автоповтор":false,"Код IPP":online?status:null,
     ...delaySummary(timing),"Первый ответ, мс":timing[0],"Следующие, мс":timing.slice(1),"Секунды":round(60*count(d.pages,1)/num(d.ppm,0.01))};
 });
 add("tcp","TCP · передача и очередь SQM",
 "Скорость в Мбит/с, RTT в мс. Укажите контрольный размер и фактический объём до повторных передач, число кадров, меток VLAN, наличие PPPoE. runs — прогоны с разной параллельностью. Участки segments упорядочены по времени прихода, смещение от начала в байтах.",{
  mbps:80,rtt:50,intervals:[20,60,80,80],runs:[{n:1,mbps:60},{n:2,mbps:80},{n:4,mbps:80}],
  expected:100,received:99,line:157,frames:1,pppoe:true,vlans:1,window:0,
  queue:[{ecn:true,delivered:true},{ecn:false,delivered:false}],
  uploads:[{saturated:false,acksLost:0,down:80},{saturated:true,acksLost:4,down:71}],
  segments:[{t:10,offset:2,text:"CD"},{t:20,offset:0,text:"AB"}],reference:"ABCD"
 },d=>{
   const rates=list(d.intervals,2).map(n=>num(n)), target=num(d.mbps,0.001);
   const delivered=num(d.received), wire=num(d.line,delivered);
   const additional=(8*Number(bool(d.pppoe))+4*count(d.vlans,0,2))*count(d.frames,1);
   let offset=0, text="";
   const fragments=[...ordered(d.segments)].sort((a,b)=>a.offset-b.offset);
   for(const item of fragments){
     if(count(item.offset)!==offset)break;
     check(typeof item.text==="string"&&/^[ -~]+$/.test(item.text),"Нужен тестовый текст ASCII");
     text+=item.text;offset+=item.text.length;
   }
   return {"Окно, Б":Math.ceil(target*125*num(d.rtt)),
    "Начало и конец, Мбит/с":[rates[0],avg(rates.slice(-Math.ceil(rates.length/2)))],
    "Потоки":list(d.runs).filter(r=>num(r.mbps)>=target).map(r=>count(r.n,1)).sort((a,b)=>a-b)[0]??null,
    "SQM · насыщение, потери ACK, приём":list(d.uploads).map(r=>[bool(r.saturated),count(r.acksLost),num(r.down)]),
    "Доставлено и сверх файла, Б":[delivered,wire-delivered],"Заголовки PPPoE и VLAN, Б":additional,
    "Файл полон":delivered===num(d.expected,1),"Получены с ECN":list(d.queue).filter(q=>bool(q.ecn)&&bool(q.delivered)).length,
    "Потери":d.queue.filter(q=>!bool(q.delivered)).length,"Ожидание":num(d.window)===0?"получатель закрыл окно":"причина неизвестна",
    "После сборки совпадает":text===d.reference&&text.length===sum(fragments.map(r=>r.text.length))};
 });
 add("conntrack","AX3600 · таблица соединений",
 "Временная шкала в секундах. При недоступности счётчиков укажите samples равным null. max — лимит в момент измерения. table — обезличенные записи на пике. normal — верхняя граница фона, closed — время отключения тестовых клиентов.",{
   samples:[{t:0,used:900,max:1000},{t:1,used:899,max:1000},{t:2,used:898,max:1000},{t:3,used:900,max:1000}],
   closed:0,normal:900,desks:20,trial:15,limit:2,oldAlive:true,newAccepted:false,
   table:[["tcp","established",12],["udp","stream",71],["tcp","wait",24]],sessions:[{opened:100,active:5}]
 },d=>{
   if(d.samples===null)return {"Свободно":null,"Причина":"нет счётчиков"};
   const series=ordered(d.samples).map(r=>({t:r.t,used:count(r.used),max:count(r.max,1),pct:round(r.used*100/r.max)}));
   const last=series.at(-1),extra=count(d.desks)*count(d.trial);
   const rows=list(d.table,0).slice(0,count(d.limit,1,2000));
   const types=group(rows,r=>[name(r[0]),name(r[1])].join(" ")).map(([k,v])=>[k,v.length,round(100*v.length/rows.length)]);
   return {"Свободно":Math.max(0,last.max-last.used),"Занято, %":last.pct,"Динамика":series,
    "Лимит менялся":unique(series.map(r=>r.max)).length>1,"Дополнительно":extra,"Дефицит":Math.max(0,extra+last.used-last.max),
    "Протокол и состояние":types,"Минуты до истечения":group(rows,r=>Math.floor(num(r[2])/60)).map(([k,g])=>[k,g.length]),
    "Новое принято":bool(d.newAccepted),"Старое работает":bool(d.oldAlive),"Выборка":rows.length<d.table.length,
    "Сеансов открыто":sum(list(d.sessions).map(r=>count(r.opened))),"Пик одновременно":Math.max(...d.sessions.map(r=>count(r.active))),
    "До нормы, с":stable(series,r=>r.used<=count(d.normal),num(d.closed))};
 });
 add("flash","UBI · осмотр памяти",
 "Только расчёт плана по данным ядра. Проверяйте код платы и геометрию раздела, число резервных блоков, ECC и статус только чтения. Пути — обезличенный перечень изменений. Записи в tmpfs не расходуют флеш-память.",{
  scans:[3,5].map((bad,t)=>({t,board:"A",partition:"root",size:64,erase:128,bad,corrected:1,failed:0,spare:8,readOnly:!!t,maxErase:32,meanErase:null,paths:["/config/demo"]})),
  overlayFree:12,image:34,writes:[{fs:"overlay",bytes:120},{fs:"tmpfs",bytes:3000}]
 },d=>{
   let previous,delta=null,soon=0,repeat=new Map();
   for(const r of ordered(d.scans)){
     const key=JSON.stringify([name(r.board),name(r.partition),num(r.size,1),num(r.erase,1)]);
     if(previous?.key!==key){previous=null;soon=0;repeat=new Map()}
     delta=previous?count(r.bad)-previous.bad:null;
     const worse=previous&&(delta>0||r.failed>previous.failed||r.spare<previous.spare);
     soon=worse||bool(r.readOnly)?2:Math.max(soon-1,0);
     for(const path of unique(list(r.paths,0).map(name)))repeat.set(path,1+(repeat.get(path)||0));
     previous={key,bad:count(r.bad),failed:count(r.failed),spare:count(r.spare)};
   }
   const last=d.scans.at(-1);
   return {"Резерв UBI, блоков":previous.spare,"Overlay свободно, МиБ":num(d.overlayFree),
    "Образ, МиБ":num(d.image),"Удаление файла в образе":"скрывает файл в overlay, не освобождает образ",
    "Можно планировать запись":!bool(last.readOnly)&&!previous.failed&&previous.spare>0,
    "Исправлено ECC":count(last.corrected),"Ошибки чтения":previous.failed,"Новые дефекты":delta,
    "Повторные изменения":[...repeat].filter(([,n])=>n>1),"Запись, Б":sum(list(d.writes,0).map(r=>r.fs==="tmpfs"?0:num(r.bytes))),
    "Максимум стираний":last.maxErase===null?null:count(last.maxErase),"Среднее стираний":last.meanErase===null?null:num(last.meanErase),
    "Стабильных осмотров до обычного интервала":soon};
 });
 add("wake","Wake-on-LAN · план класса",
 "Тренажёр, пакеты не отправляются. Сопоставьте локальные метки карт, режим owner, guest или demo, тип сети и питание. Время в секундах. seen — появление компьютера, ready — подтверждённая владельцем готовность SSH. Без ответа оставьте null. Для команды входа укажите частный IPv4 компьютера и порт SSH. history — отдельные наблюдения владельца.",{
  mode:"owner",selected:"card1",card:"card1",wired:true,led:false,pressed:[0,1,2,3,4],seen:null,ready:null,
  address:"192.168.1.10",sshPort:22,
  count:18,rows:3,history:[{power:"сон",ok:true},{power:"выключен",ok:false}]
 },d=>{
   const eligible=d.mode==="owner"&&bool(d.wired)&&name(d.selected)===name(d.card);
   let last=-Infinity,n=0;
   for(const t of list(d.pressed,0)){
      num(t);if(eligible&&t-last>=60){n++;last=t}
   }
   const rows=count(d.rows,1,100),seats=count(d.count,1,500);
   const login=Boolean(n&&d.ready!=null&&d.seen!=null&&d.seen>=last&&d.ready>=d.seen);
   let command=null;
   if(login&&d.address){
     const octets=name(d.address).split(".");
     check(octets.length===4&&octets.every(x=>/^(0|[1-9]\d{0,2})$/.test(x)&&+x<256)
       &&(octets[0]==="10"||octets[0]==="172"&&+octets[1]>=16&&+octets[1]<=31
           ||octets[0]==="192"&&octets[1]==="168"),"Укажите частный IPv4 компьютера");
     command="ssh -p "+count(d.sshPort??22,1,65535)+" "+octets.join(".");
   }
   return {"Запросы":n,"Подсказка":!bool(d.led)?"проверьте питание сетевой карты":!d.wired?"отдельно проверьте WoWLAN и поддержку точки доступа":d.selected!==d.card?"выберите карту повторно":eligible?"проверьте состояние станции":"запрещено",
    "Итог":!n?"запрос недоступен":d.seen==null?"неизвестно":"устройство обнаружено",
    "До службы, с":d.ready!==null&&d.seen!==null?interval(d.seen,d.ready):null,
    "Вход доступен":login,"Команда входа":command,
    "Этапы":Array.from({length:rows},(_,r)=>Array.from({length:seats},(_,i)=>i+1).filter(i=>Math.floor((i-1)*rows/seats)===r)).filter(r=>r.length),
    "Успехи по питанию":group(list(d.history,0),r=>name(r.power)).map(([k,g])=>[k,g.filter(r=>bool(r.ok)).length,g.length])};
 });
 add("nas","NAS · прогноз копирования",
 "Скорости в десятичных МБ/с. Отдельно укажите контрольный сетевой тест net и прикладной app. start, end и deadline — секунды на общей шкале. Пиковые фрагменты видео заданы в Мбит/с. radioHops — число передач в том же эфире.",{
   read:80,lan:90,write:40,net:80,app:60,flushed:false,files:1000,openMs:5,total:12000,saved:8000,
   internal:true,deadline:21600,capacity:100,radioHops:2,tasks:[{start:0,end:5,speed:60},{start:4,end:10,speed:60}],
   video:[{seconds:4,mbps:500}]
 },d=>{
   const rates=[d.read,d.lan,d.write].map(x=>num(x,0.0001)),min=Math.min(...rates);
   const remaining=num(d.total)-num(d.saved,0,d.total), opens=count(d.files)*num(d.openMs)/1000;
   const duration=remaining/min+opens;
   const tasks=list(d.tasks,0),points=unique(tasks.flatMap(t=>[num(t.start),num(t.end,t.start)])).sort((a,b)=>a-b);
   const peak=points.slice(0,-1).map((a,i)=>[a,points[i+1],sum(tasks.filter(t=>t.start<=a&&a<t.end).map(t=>num(t.speed)))]);
   return {"Ограничение":["чтение","сеть","запись"][rates.indexOf(min)],"Открытие, с":opens,
    "Измерена скорость":bool(d.flushed)?"с сохранением на диск":"передачи","Перегрузки":peak.filter(r=>r[2]>num(d.capacity,1)),
    "Видео без запаса, с":sum(list(d.video,0).filter(v=>num(v.mbps)>8*num(d.app)).map(v=>num(v.seconds))),
    "Мобильный трафик, МБ":bool(d.internal)?0:remaining,"Начать не позднее, с":Math.floor(num(d.deadline)-duration),
    "Осталось, МБ":remaining,"Разрыв, %":round(100*(1-num(d.app)/num(d.net,0.01))),
    "Эфир, МБ":remaining*count(d.radioHops)};
 });
 add("matter","Matter · локальная связь",
 "Модель IPv6, отдельная от WAN. Не вводите QR и коды настройки. Сравните контроллеры, среду подключения и метки наборов Thread. Частотные полосы Wi-Fi и Thread в МГц. Включённые узлы маршрутизации учитываются только для выбранной сети.",{
   ipv6:true,wan:false,border:true,network:"a",wifi:[2402,2422],thread:[2410,2412],
   nodes:[{medium:"Ethernet",up:true},{medium:"Thread",router:false,up:true,network:"a"},{medium:"Thread",router:true,up:false,network:"a"},{medium:"Thread",router:true,up:true,network:"b"}],
   controllers:[{allowed:true,test:true},{allowed:true,test:false}]
 },d=>{
   const nodes=list(d.nodes), ipv6=bool(d.ipv6), mesh=nodes.filter(n=>n.medium==="Thread"&&n.network===name(d.network));
   const thread=ipv6&&bool(d.border)&&mesh.some(n=>bool(n.up)&&bool(n.router));
   const [l,h]=list(d.wifi,2,2),[a,b]=list(d.thread,2,2), lo=Math.max(num(l),num(a)),hi=Math.min(num(h,l),num(b,a));
   const devices=nodes.map((n,i)=>{
     check(["Thread","Ethernet","Wi-Fi"].includes(n.medium));
     return [i+1,n.medium,ipv6&&bool(n.up)&&(n.medium!=="Thread"||(thread&&n.network===d.network))];
   });
   return {"Проводная команда":devices.some(r=>r[1]==="Ethernet"&&r[2]),WAN:bool(d.wan),Thread:thread,
    "Узлы Thread текущей сети":mesh.length,"Нужен пограничный маршрутизатор":mesh.length>0&&!d.border,
    "Пересечение, МГц":lo<hi?[lo,hi]:null,"Узлы":devices,
    "Multi-Admin":list(d.controllers).map((c,i)=>[i+1,bool(c.allowed)?bool(c.test):"нет разрешения"]),
    "Порядок":["Добавление по Bluetooth","Локальная команда по IPv6","Открыть окно Multi-Admin владельцем и проверить другой контроллер"]};
 });
 add("powersave","Wi-Fi · сон станции",
 "Тренажёр энергосбережения. Введите метку BSSID текущей точки ap и точки согласования savedAp, задержки в мс и ток в мА. Фоновая очередь обозначается BK, голос VO. missed — все пропущенные маяки, planned — плановая часть.",{
   tu:100,dtim:3,ap:"A",savedAp:"A",associated:true,asleep:true,confirmed:false,queues:["VO"],available:20,expected:30,missed:5,planned:4,
   latency:[200,5,7],limit:150,runs:[{mode:"обычный",ma:40,delay:40},{mode:"экономия",ma:20,delay:110}]
 },d=>{
   const current=name(d.ap)===name(d.savedAp)&&bool(d.associated), timings=list(d.latency).map(t=>num(t));
   const modes=list(d.runs).map(r=>[name(r.mode),num(r.ma),num(r.delay)]);
   return {"DTIM, мс":current?round(count(d.tu,1)*1.024*count(d.dtim,1)):null,
    "Подключена":bool(d.associated),"Спит":current&&bool(d.asleep),
    ...delaySummary(timings),"Первое и обычное, мс":[timings[0],avg(timings.slice(1))],"Расписание":!current?"нет данных":bool(d.confirmed)?"согласовано":"предложение клиента",
    "Очереди":current?list(d.queues,0).map(name):[],"Риск переполнения":count(d.available)<count(d.expected),
    "Вне плана":count(d.missed)-count(d.planned,0,d.missed),"По режимам":modes,
    "Минимальный ток при допустимой задержке":modes.filter(r=>r[2]<=num(d.limit)).sort((a,b)=>a[1]-b[1])[0]??null};
 });
 add("thermal","Датчики · нагрев и частота",
 "Отдельные записи драйвера. milli и trip в тысячных °C. type и path устойчивы к перенумерации. time — секунды от старта, maxGap — предельный интервал между наблюдениями. Флаг ограничения частоты берётся из диагностики ядра.",{
   room:25,loadEnd:1,maxGap:5,startMax:65,cool:50,
   zones:[{path:"soc/a",type:"cpu",milli:72000,trip:90000},{path:"soc/b",type:"",milli:42500,trip:null}],
   timeline:[0,1,1801,1802,1803].map((t,i)=>({t,c:i?42:95,limit:90,mhz:i?800:1400,throttled:false,softirq:15,pps:1000,bytes:40000,
     zones:[{path:"soc/a",type:"cpu",milli:i?42000:95000},{path:"soc/b",type:"",milli:42500+i*100}]}))
 },d=>{
   const identity=z=>JSON.stringify([z.type?name(z.type):"",name(z.path)]);
   const tracks=new Map();
   const zones=list(d.zones).map(z=>{
     const temperature=signed(z.milli)/1000;
     check(!tracks.has(identity(z)),"Повторяется пара тип и путь устройства");
     tracks.set(identity(z),[]);
     return {Датчик:(z.type?name(z.type):"без имени")+" · "+name(z.path),"Температура, °C":temperature,
      "Запас, °C":z.trip===null?null:round(signed(z.trip)/1000-temperature),"Сверх комнатной, °C":round(temperature-signed(d.room))};
   }).sort((a,b)=>a.Датчик.localeCompare(b.Датчик));
   const series=ordered(d.timeline);
   let hot=0,missing=0,steady=0,cooled=null;
   for(const [i,r] of series.entries()){
     for(const z of list(r.zones??[],0,64)){
       const points=tracks.get(identity(z));
       check(points&&points.at(-1)?.[0]!==r.t,"Проверьте путь и тип датчика в замере");
       points.push([r.t,signed(z.milli)/1000]);
     }
     const prev=series[i-1],dt=prev?r.t-prev.t:0;
     if(dt>num(d.maxGap,0.001)){missing+=dt;steady=0}
     else if(prev&&prev.c>=prev.limit)hot+=dt;
     signed(r.limit);
     steady=r.t>=num(d.loadEnd)&&signed(r.c)<=signed(d.cool)?steady+1:0;
     if(steady===3&&cooled===null)cooled=r.t-d.loadEnd;
   }
   return {"Зоны":zones,"Перегрев, с":hot,"Паузы, с":missing,"До охлаждения, с":cooled,
    "План":series[0].c>signed(d.startMax)?["простой до охлаждения"]:["простой","нагрузка","охлаждение"],
    "Температура и частота":series.map(r=>[r.t,r.c,num(r.mhz)]),
    "Графики зон":[...tracks].filter(([,points])=>points.length).sort(([a],[b])=>a.localeCompare(b))
      .map(([id,points])=>{const [type,path]=JSON.parse(id);return [(type||"без имени")+" · "+path,points]}),
    "Подтверждённое ограничение":series.filter(r=>bool(r.throttled)).map(r=>r.t),
    "softirq %, пак/с, байт":series.map(r=>[num(r.softirq,0,100),num(r.pps),num(r.bytes)])};
 });
 add("optics","ONT · ввод и оптический бюджет",
 "Заполните показания терминала отдельно от WAN. rx и min в дБм, для закрытого экрана укажите null. signals — памятка именно этой модели. weeks — измерения одного терминала. Для обрывов и LOS укажите время в секундах, tolerance — допуск.",{
   model:"A",indication:"LOS",signals:{LOS:"обратитесь к оператору, корпус не вскрывайте",PON:"сверьте услугу у провайдера"},
   rx:-24,min:-28,losses:[3,7],los:[2,22],outages:[3,55],tolerance:2,weeks:[[-18,-17,-19],[-21,-21,-20]],
   terminals:["A","A"],services:{internet:false,tv:false,phone:null}
 },d=>{
   const medians=list(d.weeks,2).map(w=>median(list(w).map(signed))), tolerance=num(d.tolerance);
   const los=list(d.los,0).map(v=>num(v)), outages=list(d.outages,0).map(v=>num(v));
   const ports=list(d.terminals).map(name);
   return {"Терминал":name(d.model),"Индикация":Object.hasOwn(d.signals,d.indication)?name(d.signals[d.indication]):"сверьте инструкцию производителя",
    "Действие":d.indication==="LOS"?"Сверьте индикаторы и обратитесь к оператору. Корпус не вскрывайте.":"Сверьте услуги по договору",
    "Мощность, дБм":d.rx===null?"нет показаний":signed(d.rx),"Запас, дБ":d.rx===null?null:round(d.rx-signed(d.min)),
    "Потери, дБ":round(sum(list(d.losses).map(v=>num(v)))),"WAN с LOS":outages.filter(t=>los.some(e=>Math.abs(e-t)<=tolerance)),
    "WAN без LOS":outages.filter(t=>!los.some(e=>Math.abs(e-t)<=tolerance)),"Медианы":medians,
    "Изменение, дБ":medians.at(-1)-medians.at(-2),"Общий ввод":unique(ports).length<ports.length,
    "Услуги":Object.entries(d.services).map(([k,v])=>[name(k),v===null?"повторить":bool(v)])};
 });
 add("bridge","Радиомост · трасса и запас",
 "Прямая видимость на короткой трассе без кривизны Земли и рефракции. Единица расстояния m или km, высоты и точки x в метрах. Зона Френеля 60%. Частота ГГц, мощность и предел EIRP в дБм, gain в дБи, cable в дБ. limit берите из местных требований, null если неизвестен.",{
   unit:"km",distance:1,ghz:5,limit:20,amps:0.5,ohms:4,
   nodes:[{height:20,tx:14,gain:10,cable:2,min:-72},{height:20,tx:7,gain:11,cable:1,min:-75}],
   points:[{x:100,height:10,leaves:0},{x:500,height:17,leaves:6},{x:950,height:22,leaves:0}],
   angles:[[45,-65],[45,-70],[50,-61]]
 },d=>{
   check(["m","km"].includes(d.unit));
   const length=num(d.distance,0.001)*(d.unit==="km"?1000:1), wavelength=0.299792458/num(d.ghz,0.001);
   const radios=list(d.nodes,2,2),[a,b]=radios;
   const power=radios.map(r=>signed(r.tx)+signed(r.gain)-num(r.cable));
   const pathLoss=20*Math.log10(4*Math.PI*length/wavelength);
   const margin=radios.map((_,i)=>{
     const rx=radios[1-i];
     return round(power[i]-pathLoss+rx.gain-rx.cable-signed(rx.min));
   });
   const profile=ordered(d.points,"x").map(r=>{
     const x=num(r.x,0,length),line=signed(a.height)+(signed(b.height)-a.height)*x/length;
     const radius=Math.sqrt(wavelength*x*(length-x)/length), maximum=line-0.6*radius;
     return {x,"Линия":round(line),"Радиус":round(radius),"Максимум":round(maximum),
       "Преграда выше линии":signed(r.height)>line,"Просвет":round(maximum-r.height),"С листвой":round(maximum-r.height-num(r.leaves))};
   });
   return {"Трасса":profile,"EIRP, дБм":power,"Превышение, дБ":power.map(p=>d.limit===null?null:round(Math.max(0,p-signed(d.limit)))),
    "План":d.limit===null?"уточните предел":power.some(v=>v>d.limit)||margin.some(v=>v<0)||profile.some(p=>p["С листвой"]<0)?"пересмотрите план":"по указанным данным запас есть",
    "Резерв, дБ":margin,"Потеря, В":round(num(d.amps)*num(d.ohms)),
    "Угол, медиана, разброс":group(list(d.angles),r=>signed(r[0])).map(([angle,rows])=>{
      const powers=rows.map(r=>signed(r[1]));
      return [angle,median(powers),rows.length===1?"повторить":Math.max(...powers)-Math.min(...powers)];
    })};
 });
}
if(typeof module!=="undefined")module.exports=fieldCases;
