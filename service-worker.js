const CACHE = "zaka-v2";
const ASSETS = ["./", "./index.html", "./admin.html", "./offline.html", "./manifest.webmanifest",
  "./assets/css/app.css", "./assets/js/logic.js", "./assets/js/app.js", "./assets/js/admin.js",
  "./icons/icon.svg", "./icons/icon-192.png", "./icons/icon-512.png",
  "./assets/images/gaborone.webp", "./assets/images/cattle.webp", "./assets/images/farming.webp",
  "./assets/images/flag.webp", "./assets/images/landscape.webp", "./assets/images/market.webp",
  "./assets/images/education.webp", "./assets/images/road.webp"];
self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys()
    .then(k => Promise.all(k.filter(x => x !== CACHE).map(x => caches.delete(x))))
    .then(() => self.clients.claim()));
});
self.addEventListener("fetch", e => {
  if (e.request.method !== "GET") return;
  e.respondWith(fetch(e.request).then(r => {
    const c = r.clone();
    caches.open(CACHE).then(x => x.put(e.request, c));
    return r;
  }).catch(() => caches.match(e.request).then(r => r || caches.match("./offline.html"))));
});
