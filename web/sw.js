// Cache only versioned static assets. Never cache credentials, router data or RPC.
const version = "mango-router-0.1.0-preview-12";
const files = [
  "./",
  "app.js",
  "incidents.js",
  "api.js",
  "telemetry.js",
  "companion.js",
  "stay.js",
  "guest-ui.js",
  "guide.js",
  "lab.js",
  "planner-core.js",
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
  "icon-192.png",
  "icon-512.png",
];
self.addEventListener("install", (e) =>
  e.waitUntil(
    caches
      .open(version)
      .then((c) => c.addAll(files))
      .then(() => self.skipWaiting()),
  ),
);
self.addEventListener("activate", (e) =>
  e.waitUntil(
    caches
      .keys()
      .then((list) =>
        Promise.all(
          list
            .filter((k) => k.startsWith("mango-router-") && k !== version)
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  ),
);
self.addEventListener("fetch", (e) => {
  if (
    e.request.method !== "GET" ||
    !files.some(
      (f) => new URL(f, self.registration.scope).href === e.request.url,
    )
  )
    return;
  e.respondWith(
    fetch(e.request).catch(() =>
      caches.open(version).then((c) => c.match(e.request)),
    ),
  );
});
