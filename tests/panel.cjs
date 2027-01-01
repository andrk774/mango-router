const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const read = path => fs.readFileSync('web/'+path,'utf8');
async function guard(){
  const calls=[];
  const OpenWrt=vm.runInNewContext(read('api.js')+'\nOpenWrt',{
    AbortSignal,fetch:async path=>{calls.push(path); return Response.json({commands:0})}
  });
  const backend = new OpenWrt();
  for(const [obj, method] of [['uci','add'],['uci','delete'],['mango','issue']])
    await assert.rejects(backend.rpc(obj,method),/верси/i);
  assert.ok(calls.every(p=>p==='platform.json'));
  assert.equal(JSON.parse(read('platform.json')).commands, 1);
  backend.sid="test";
  backend.verified=true;
  backend.readOnly=true;
  const before=calls.length;
  await assert.rejects(backend.apply("wireless",()=>assert.fail("write")),/для чтения/);
  assert.equal(calls.length,before);
  backend.readOnly=false;
  backend.board=async()=>({});
  backend.rpc=async()=>({});
  let ran=0;
  await backend.apply("wireless",()=>ran++);
  assert.equal(ran,1);
}
async function cache(){
  const scope='https://example.test/a/';
  const handlers={};
  let bad=false;
  const storage=new Map([['mango-router:https://example.test/b/:1',new Map()]]);
  const caches={
    keys:async()=>[...storage.keys()], delete:async k=>storage.delete(k),
    open:async k=>{
      if(!storage.has(k))storage.set(k,new Map());
      const m=storage.get(k);
      return {match:async p=>m.get(p)?.clone(), put:async(p,v)=>m.set(p,v)};
    }
  };
  const self={registration:{scope},addEventListener:(k,v)=>handlers[k]=v,clients:{claim:()=>{},matchAll:()=>[]}};
  const env={self,caches,URL,Promise,fetch:async url=>new Response('a',{headers:{'content-type':url.endsWith('.js')&&bad?'text/html':'application/javascript'}})};
  const core=vm.runInNewContext(read('sw.js')+'\n({version,fill,usage,clearScope})',env);
  bad=true;
  await assert.rejects(core.fill());
  bad=false;
  await core.fill();
  const own=storage.get(core.version);
  const font=[...own.keys()].find(p=>p.endsWith('latin.woff2'));
  assert.ok(font); own.delete(font); await core.fill();
  assert.ok(own.has(font));
  assert.ok(![...own.keys()].some(p=>p.endsWith('.png')));
  assert.equal(Object.values(await core.usage()).reduce((x,y)=>x+y,0),own.size);
  await core.clearScope();
  assert.equal(storage.size,1);
  assert.ok(storage.has('mango-router:https://example.test/b/:1'));
}
Promise.all([guard(),cache()]).then(()=>console.log('PASS panel'));
