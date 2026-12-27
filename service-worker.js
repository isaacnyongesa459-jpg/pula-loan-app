const CACHE = "pula-finance-v5";
const VERSION = "5";
const ASSETS = ["./", "./index.html", "./admin.html", "./offline.html", "./manifest.webmanifest",
  `./assets/css/app.css?v=${VERSION}`, `./assets/js/logic.js?v=${VERSION}`,
  `./assets/js/app.js?v=${VERSION}`, `./assets/js/admin.js?v=${VERSION}`,
  "./icons/icon.svg"];
self.addEventListener("install", e => {
  // cache:'reload' bypasses the HTTP cache so a new worker never precaches
  // stale HTML/JS/CSS left over from a previous deploy.
  e.waitUntil(caches.open(CACHE)
    .then(c => Promise.all(ASSETS.map(url =>
      fetch(url, { cache: "reload" }).then(r => { if (r.ok) return c.put(url, r); }).catch(() => {})
    )))
    .then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys()
    .then(k => Promise.all(k.filter(x => x !== CACHE).map(x => caches.delete(x))))
    .then(() => self.clients.claim()));
});
self.addEventListener("fetch", e => {
  if (e.request.method !== "GET") return;
  const url = new URL(e.request.url);
  const networkFirst = e.request.mode === "navigate"
    || /\.(?:html|js|css)$/.test(url.pathname);
  if (networkFirst) {
    // Network-first for HTML/JS/CSS: always try the fresh deploy first
    // (revalidating past the HTTP cache), fall back to cache/offline page.
    e.respondWith(fetch(e.request, { cache: "no-cache" }).then(r => {
      if (r.ok && url.origin === self.location.origin) {
        const c = r.clone();
        caches.open(CACHE).then(x => x.put(e.request, c));
      }
      return r;
    }).catch(() => caches.match(e.request, { ignoreSearch: true })
      .then(r => r || caches.match("./offline.html"))));
    return;
  }
  // Other assets (images, icons, manifest): cache-first, then network.
  e.respondWith(caches.match(e.request).then(hit => hit || fetch(e.request).then(r => {
    if (r.ok && url.origin === self.location.origin) {
      const c = r.clone();
      caches.open(CACHE).then(x => x.put(e.request, c));
    }
    return r;
  })));
});
