"use strict";
const $ = id => document.getElementById(id);
const token = location.hash.slice(1);
history.replaceState(null, "", "/");
const warning = $("firmware").textContent;
const states = {stock:"Xiaomi",incomplete:"Нет версии",unknown:"Без данных",offline:"Нет связи",different:"Другая модель"};
const watchText = $("health").textContent;
let target="", result=null, timer=null, busy=false, active=false, version="", samples=0, losses=0;
async function call(name,data={}) {
 let r;
 try {
   r=await fetch("/api/"+name,{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},body:JSON.stringify(data),cache:"no-store",redirect:"error"});
 } catch {
   throw Error("Соединение с мастером закрыто. Запустите Mango Router из меню «Пуск».");
 }
 const v=await r.json();
 if(!r.ok) throw Error(v.error||"Не удалось завершить действие.");
 return v;
}
function text(id,value){$(id).textContent=value}
function notice(message="") {
 $("notice").hidden=!message;
 text("notice",message);
}
function lock(value) {
 busy=value;
 for(const id of ["run","user","stop","retry","gateway","watch","quit","save"]) if($(id))$(id).disabled=value;
}
function cancelWatch(){
 clearInterval(timer);timer=null;
 text("watch","Начать наблюдение");
}
async function job(fn) {
 if(busy)return;
 lock(true);notice();
 try{await fn()}catch(e){cancelWatch();notice(e.message)}
 finally{lock(false)}
}
function render(r,ip) {
 target=ip;result=r;
 text("badge",states[r.state]||"Проверка");
 text("ip",ip||"—");
 text("device",r.model||(r.state==="different"?"Другая модель":"Модель не определена"));
 text("rom",r.version||"—");
 text("info",r.message);
 text("firmware",warning+(r.state==="stock"&&r.version==="1.1.41"?" Версия 1.1.41 не подтверждает совместимость с Mango.":""));
 $("module").hidden=r.state!=="stock";
 $("monitor").hidden=r.state!=="stock"&&!timer;
 $("save").hidden=!ip;
 $("progress").textContent="";
}
async function detect(ip,watching=false){
 if(!watching){
  cancelWatch();text("health",watchText);
  render({state:"loading",message:"Запрашиваем модель и версию у шлюза…"},ip);
 }
 const d=await call("detect",{ip});
 render(d,ip);
 if(watching){
  samples++;
  if(d.state!=="stock")losses++;
  const summary=new Date().toLocaleTimeString("ru-RU")+" · Ответов RC06 "+(samples-losses)+" из "+samples+".";
  if(d.state==="different"||(d.state==="stock"&&d.version!==version)){
   cancelWatch();notice("Модель или версия изменилась. Наблюдение остановлено.");
  }
  text("health",summary);
 }
}
function connected(key,ip){
 active=true;cancelWatch();
 for (const id of ["module","monitor","choose","retry"])$(id).hidden=true;
 $("connected").hidden=false;
 $("open").href="/panel/#"+key;
 text("badge","Подключено");
 text("device","Xiaomi BE7000 (RC06)");
 text("ip",ip);text("info","Данные поступают через защищённое соединение SSH. Прошивка Xiaomi сохранена.");
}
async function find(){
 cancelWatch();
 $("connected").hidden=true;
 $("open").removeAttribute("href");
 $("retry").hidden=false;
 $("choose").hidden=true;
 render({state:"loading",message:"Проверяем сетевые подключения…"},"");
 const {gateways,active:ip,panel}=await call("networks");
 if(panel)return connected(panel,ip);
 active=false;
 if(!gateways.length)return render({state:"offline",message:"Нет подходящего шлюза. Подключитесь к локальной сети BE7000 по кабелю или Wi-Fi. Проверьте IPv4 и повторите поиск."},"");
 if(gateways.length===1)return detect(gateways[0]);
 $("gateway").replaceChildren(new Option("Выберите шлюз",""),...gateways.map(g=>new Option(g,g)));
 $("choose").hidden=false;
 text("badge","Выбор сети");text("info","Найдено несколько шлюзов. Выберите адрес своего роутера.");
}
$("retry").onclick=()=>job(find);
$("gateway").onchange=e=>job(async()=>{
 if(e.target.value)await detect(e.target.value);else await find();
});
$("watch").onclick=()=>job(async()=>{
 if(timer){ cancelWatch();text("health",watchText);$("monitor").hidden=result.state!=="stock";return; }
 samples=losses=0;version=result.version;
 text("watch","Остановить наблюдение");
 timer=setInterval(()=>{if(!document.hidden)job(()=>detect(target,true))},30000);
 await detect(target,true);
});
$("deploy").onsubmit=e=>{
 e.preventDefault();
 job(async()=>{
  const user=$("user").value.trim();
  if(!/^[a-zA-Z_][a-zA-Z0-9_-]{0,31}$/.test(user))throw Error("Введите имя существующей учётной записи SSH без адреса и пароля.");
  cancelWatch();
  text("progress","Сверяем версию и ключ узла. Передача в память может занять до 35 секунд.");
  try{
   const {panel}=await call("install",{ip:target,version:result.version,user});
   $("user").value="";
   connected(panel,target);
  }catch(e){ text("progress",e.message); }
 });
};
$("stop").onclick=()=>job(async()=>{await call("stop");await find()});
$("quit").onclick=()=>job(async()=>{
 cancelWatch();
 await call("quit");
 document.querySelector("main").replaceChildren();
 const p=document.createElement("h1");
 p.className="headline";p.textContent="Сеанс завершён. Закройте вкладку.";
 document.querySelector("main").append(p);
 $("quit").hidden=true;document.querySelector("footer").hidden=true;
});
$("save").onclick=()=>{
 if(!result)return;
 const data=["Mango Router 0.2.1 Preview",new Date().toISOString(),result.model||"Модель не определена","Версия Xiaomi "+(result.version||"не определена"),result.message,"Установка прошивки закрыта.",active?"Временный модуль запускался.":""].join("\r\n");
 const a=document.createElement("a");
 a.href=URL.createObjectURL(new Blob(["\uFEFF",data],{type:"text/plain;charset=utf-8"}));
 a.download="Mango-Router-report.txt";a.click();
 setTimeout(()=>URL.revokeObjectURL(a.href),2000);
};
const refs={
 31981568:["5949e5d6f786274b619979a17d2f39086682e95434169bef413c3cf0da7de959",".ubi","Factory UBI для лаборатории"],
 30628324:["da84508391414ac4f7903e17e85bcfd8b40c5079d926a8f5ffa2c08a1a5b755a",".bin","Sysupgrade для совместимой Beam WRT"]
};
$("image").onchange=async e=>{
 const [file]=e.target.files;
 if(!file)return;
 e.target.disabled=true;
 try{
  const ref=refs[file.size];
  if(!ref||!file.name.toLowerCase().endsWith(ref[1]))return text("match","Размер или расширение не соответствует ни одному эталону. Не используйте файл.");
  text("match","Вычисляем SHA-256…");
  const bytes=new Uint8Array(await crypto.subtle.digest("SHA-256",await file.arrayBuffer()));
  const hash=Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");
  text("match",(hash===ref[0]?"Совпадение с эталоном. "+ref[2]+". В меню Xiaomi загружать нельзя.":"SHA-256 не совпал. Не используйте файл.")+"\nSHA-256 "+hash);
 }catch{text("match","Ошибка при чтении файла. Проверка не выполнена.")}
 finally{e.target.disabled=false;e.target.value=""}
};
if(/^[a-f0-9]{64}$/.test(token))job(find);
else notice("Запустите Mango Router через ярлык Windows. Ссылка действует только при запуске мастера.");
