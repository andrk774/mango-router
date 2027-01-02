"use strict";
const assert=require("node:assert/strict");
const fs=require("node:fs");
const vm=require("node:vm");
const code=name=>fs.readFileSync("web/"+name+".js","utf8");
const ctx=vm.createContext({TextEncoder});
vm.runInContext(code("api")+"\n"+code("wifi-guard"),ctx);
const {wpsRisk,pmf,link,clients,collect,guests,createJournal,validateWifi,evaluateGuestProfile}=vm.runInContext(
  "({...WifiGuard,validateWifi})",ctx);
const plain=x=>JSON.parse(JSON.stringify(x));
const m="02:00:00:00:00:01",b="02:00:00:00:00:02",c="02:00:00:00:00:03";
assert.equal(wpsRisk({wps_pushbutton:"1"}),true);
assert.equal(wpsRisk({wps_pin:"fixture"}),true);
assert.equal(wpsRisk({wps_state:"0",wps_pushbutton:false}),false);
const sta={assoc:1,authorized:true,mfp:true,akm:"SAE"};
for(const v of [0,1,2]) for(const raw of [v,String(v)]) assert.equal(pmf(raw),v);
for(const v of [null,undefined,false,true,[],{},3,-1,"","00","2 "]) assert.equal(pmf(v),null);
for(const akm of ["SAE","FT-SAE","00-0f-ac-8","00-0f-ac-9"])
  assert.deepEqual(plain(link({...sta,akm})),{pmf:true,wpa3:true});
for(const akm of ["WPA-PSK","00-0f-ac-2"]) assert.equal(link({...sta,akm}).wpa3,false);
for(const akm of ["SAE-mixed","WPA3","00-0f-ac-80",null,[],{}])
  assert.equal(link({...sta,akm}).wpa3,null);
for(const authorized of [undefined,false,"1","true",2])assert.equal(link({...sta,authorized}).wpa3,null);
assert.equal(link({assoc:true,authorized:true,mfp:0}).pmf,false);
assert.equal(link({assoc:true,authorized:true}).pmf,null);
assert.equal(link({...sta,akm:"SAE",key_mgmt:"WPA-PSK"}).wpa3,null);
assert.equal(clients({clients:{[m]:{assoc:true,authorized:true}}},[{ap:"ap0",mac:m,sae:true,pmf:true}],"ap0")[0].wpa3,true);
assert.equal(clients({clients:{[m]:sta}},[{ap:"ap0",mac:m,sae:false}],"ap0")[0].wpa3,null);
assert.equal(clients({clients:{[m]:sta}},[{ap:"ap1",mac:m,sae:false}],"ap0")[0].wpa3,true);
for(const raw of [null,{},[],{clients:[]},{clients:{[m]:{}}},{clients:{x:sta}}])assert.equal(clients(raw,[],"ap"),null);
const guest={".type":"wifi-iface",device:"radio",mode:"ap",ifname:"mgstay",network:"mguest",
  encryption:"psk2",wpa_psk_file:"/var/run/mango-stay.psk",isolate:"1",ap_isolate:"1",ieee80211w:"0"};
const zone={".type":"zone",name:"mguest",network:["mguest"],input:"DROP",forward:"REJECT"};
const fw={zone,dhcp:{".type":"rule",src:"mguest",proto:"udp",src_port:"68",dest_port:"67",target:"ACCEPT"},
  wan:{".type":"forwarding",src:"mguest",dest:"wan"}};
const check=(a={},f={},w={})=>guests({a:{...guest,...a},...w},{...fw,...f})[0];
const ok=check();
assert.equal(ok.present,true); assert.equal(ok.lan,true); assert.equal(ok.separate,true); assert.equal(ok.isolate,true);
assert.equal(ok.pmf,0);
assert.match(evaluateGuestProfile(ok)[0],/отдельно/);
assert.equal(evaluateGuestProfile({...ok,lan:false,separate:null}).length,2);
assert.equal(evaluateGuestProfile(Object.freeze({})).length,3);
assert.equal(check({},{d:{".type":"defaults",flow_offloading:"1"}}).lan,null);
assert.equal(check({},{inc:{".type":"include"}}).lan,null);
assert.equal(check({},{wan:{".type":"zone",name:"wan",network:["lan"]}}).lan,false);
assert.equal(check({},{},{other:{".type":"wifi-iface",wpa_psk_file:"/var/run/./mango-stay.psk"}}).separate,false);
for(const path of ["/tmp/run/mango-stay.psk","/var/run/../run/mango-stay.psk","/tmp//run/./mango-stay.psk"])
  assert.equal(check({},{},{other:{".type":"wifi-iface",wpa_psk_file:path}}).separate,false);
assert.equal(check({},{wanZone:{".type":"zone",name:"wan",network:["wan"],device:["br-lan"]}}).lan,false);
assert.equal(check({},{wanZone:{".type":"zone",name:"wan",network:["wan"],subnet:"192.168.1.0/24"}}).lan,null);
const clash=clients({clients:{[m]:{...sta,key_mgmt:"WPA-PSK",mfp:"unknown"}}},[{ap:"ap0",mac:m,sae:true,pmf:true}],"ap0")[0];
assert.equal(clash.wpa3,null);
assert.equal(clash.pmf,null);
assert.equal(link({...sta,mfp:"optional"}).pmf,null);
assert.equal(link({...sta,akm:"PSK"}).wpa3,false);
for(const prop of ["ap_isolate","isolate"]) assert.notEqual(check({[prop]:"0"}).isolate,true);
assert.notEqual(check({key:"hidden"}).separate,true);
assert.notEqual(check({},{},{other:{...guest,ifname:"other",network:"lan"}}).separate,true);
assert.notEqual(check({network:["mguest","lan"]}).lan,true);
for(const extra of [
  {...zone,name:"lan"},{...zone,network:["lan"]},{".type":"forwarding",src:"mguest",dest:"lan"},
  {".type":"forwarding",src:"*",dest:"mguest2"},{".type":"rule",src:"mguest",dest:"lan",target:"ACCEPT"},
  {".type":"redirect",src:"mguest",dest:"lan",target:"DNAT"}]) assert.notEqual(check({},{extra}).lan,true);
assert.notEqual(check({},{zone:{...zone,forward:"ACCEPT"}}).lan,true);
assert.equal(guests({guest},null)[0].lan,null);
assert.equal(guests(null,null)[0].present,null);
assert.equal(guests({guest},fw)[1].present,false);
const gb={...guest,network:"mguest2",ifname:"mgstay2",wpa_psk_file:"/var/run/mango-stay2.psk"};
assert.equal(guests({guest,gb},{zone,zb:{...zone,name:"mguest2",network:"mguest2"}})[1].separate,true);
for(const encryption of ["sae+ccmp","wpa3","unknown","owe"])assert.throws(()=>validateWifi({encryption},"home","example123",true),/LuCI/);
for(const encryption of ["none","psk2","sae","sae-mixed"])validateWifi({encryption},"home","example123",true);
async function run(){
  const wifi={radio:{".type":"wifi-device"},home:{".type":"wifi-iface",mode:"ap",device:"radio",key:"hidden",encryption:"sae-mixed",ieee80211w:"2"}};
  const status={radio:{up:true,interfaces:[{section:"home",ifname:"phy0-ap0"}]}};
  let calls=[];
  const res=await collect(wifi,{},status,null,async port=>{
    calls.push(port);return {clients:{[m]:{...sta,key:"hidden"},[b]:{assoc:false}}};
  });
  assert.equal(res.complete,true);
  assert.deepEqual(calls,["phy0-ap0"]);
  assert.equal(res.aps[0].clients.length,1);
  assert.equal(res.aps[0].pmf,2);
  assert.equal(JSON.stringify(res).includes("hidden"),false);
  assert.equal((await collect(wifi,{},status,null,async()=>{throw Error("denied")})).complete,false);
  status.radio.interfaces[0].ifname="../bad";
  assert.equal((await collect(wifi,{},status,null,async()=>calls.push("bad"))).complete,false);
  assert.deepEqual(calls,["phy0-ap0"]);
  const dup=await collect({...wifi,second:{...wifi.home}}, {}, {radio:{up:true,interfaces:[
    {section:"home",ifname:"wlan0"},{section:"second",ifname:"wlan0"}]}},null,async()=>{calls.push("shared");return {clients:{[m]:sta}}});
  assert.equal(dup.complete,false);
  assert.ok(dup.aps.every(a=>a.port===null && a.clients===null));
  assert.deepEqual(calls,["phy0-ap0"]);
  const j=createJournal();
  let at=1730000000000,uptime=6000;
  const ap=(id,macs)=>({id,clients:macs.map(mac=>({mac,signal:mac===m?-80:-50}))});
  function read(one=[],two=[],extra=[]) {
    j.observe({at:at+=30000,uptime:uptime+=30,aps:[ap("home",one),ap("away",two),...extra]});
  }
  function last(kind){return j.events().filter(e=>e.kind===kind).at(-1)}
  read([m,b,c]);read([m,b],[c]);assert.equal(last("roam").count,1);assert.equal(last("lost"),undefined);
  read([],[c]);assert.equal(last("lost").count,2);assert.equal(last("lost").weak,1);
  read([b],[c]);assert.equal(last("back").count,1);
  j.gap();read();assert.equal(last("lost").count,2);
  read([m]);uptime=0;read();assert.ok(last("reboot"));
  read([b]);at+=90000;read();assert.equal(last("lost").count,2);
  read([m]);at-=55000;read();assert.equal(last("lost").count,2);
  read([m]);read([],[],[ap("new",[])]);assert.equal(last("lost").count,2);assert.ok(last("change"));
  j.reset(); read([b]);read([]);j.clear();assert.equal(j.events().length,0);
  for(let i=0;i<140;i++)read(i%2?[m]:[]);
  assert.equal(j.events().length,50);
  const copy=j.events();copy[0].kind="changed";assert.notEqual(j.events()[0].kind,"changed");
  for(const e of j.events()) {
    assert.deepEqual(Object.keys(e).sort(),["at","count","kind","weak"]);
    assert.ok(Number.isSafeInteger(e.at)&&Number.isSafeInteger(e.count)&&Number.isSafeInteger(e.weak));
  }
  assert.doesNotMatch(JSON.stringify(j.events()),/home|away|02:00|hidden/);
  console.log("PASS PMF, WPA3, guest zones, privacy, validated snapshots, gaps, recovery and roaming");
}
run().catch(e=>{console.error(e);process.exitCode=1});
