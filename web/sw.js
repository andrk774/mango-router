// Static resources only. Never cache configuration, RPC or sessions.
const scope = self.registration.scope;
const prefix = "mango-router:" + scope + ":";
const version = prefix + "15";
const files = [
  "./",
  "app.js",
  "incidents.js",
  "api.js",
  "wifi-guard.js",
  "telemetry.js",
  "companion.js",
  "stay.js",
  "guest-ui.js",
  "guide.js",
  "lab.js",
  "planner-core.js",
  "field.js",
  "measurements.js",
  "planner.js",
  "policies.js",
  "accounting.js",
  "planner.css",
  "icons.js",
  "style.css",
  "icon.svg",
  "latin.woff2",
  "cyrillic.woff2",
  "manifest.webmanifest",
].map(path => new URL(path,scope).href);

async function asset(url) {
  const response = await fetch(url,{redirect:"error",cache:"no-store",credentials:"omit"});
  if (!response.ok || (url.endsWith(".js") && !/^(application|text)\/(java|ecma)script\b/i.test(response.headers.get("content-type")||"")))
    throw Error("Неверный ресурс");
  return response;
}
async function fill() {
  const cache = await caches.open(version);
  await Promise.all(files.map(async url => {
    if (!await cache.match(url)) await cache.put(url, await asset(url));
  }));
}
async function clearScope(except) {
  await Promise.all((await caches.keys()).filter(k => k.startsWith(prefix) && k!==except)
    .map(k => caches.delete(k)));
}
async function usage() {
  const cache=await caches.open(version), totals={};
  for (const url of files) {
    const item=await cache.match(url);
    if(!item) continue;
    const group = url.endsWith("/") ? "html" : url.split(".").at(-1);
    totals[group]=(totals[group]||0)+(await item.blob()).size;
  }
  return totals;
}
self.addEventListener("install", e=>e.waitUntil(fill()));
self.addEventListener("activate", e=>e.waitUntil(clearScope(version).then(()=>self.clients.claim())));
self.addEventListener("message", e=>e.waitUntil((async()=>{
  const reply = message=>e.ports[0]?.postMessage(message);
  try {
    if (e.data==="clear") { await clearScope(); reply("Ресурсы этой установки удалены"); }
    if (e.data==="repair") { await fill(); reply(await usage()); }
    if (e.data==="activate") {
      if ((await self.clients.matchAll({includeUncontrolled:true})).filter(c=>c.url.startsWith(scope)).length>1)
        return reply("Закройте другие вкладки панели");
      await fill();
      await self.skipWaiting();
      reply("Панель обновлена. После завершения правок обновите страницу.");
    }
  } catch { reply("Не все ресурсы доступны. Проверьте сеть."); }
})()));
self.addEventListener("fetch", e=>{
  const url=e.request.url;
  if(e.request.method!=="GET" || !files.includes(url)) return;
  e.respondWith((async()=>{
    const cache=await caches.open(version);
    const current=await cache.match(url);
    if(current) return current;
    const response=await asset(url);
    await cache.put(url,response.clone());
    return response;
  })());
});
