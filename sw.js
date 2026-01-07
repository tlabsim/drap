/* sw.js — Drap (Diagram + Graph) v1.2
   Offline-first caching for a self-contained app.
   No external requests; caches local files only.
*/

const CACHE_NAME = "drap-v1.2.0";
const ASSETS = [
  "./",
  "./index.html",
  "./styles.css",
  "./app.js",
  "./model.js",
  "./dsl.js",
  "./renderer.js",
  "./layout.js",
  "./sw.js",
];

// Install: cache core assets
self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      await cache.addAll(ASSETS);
      self.skipWaiting();
    })()
  );
});

// Activate: clean old caches
self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => (k === CACHE_NAME ? null : caches.delete(k))));
      self.clients.claim();
    })()
  );
});

// Fetch: cache-first for same-origin GET requests
self.addEventListener("fetch", (event) => {
  const req = event.request;

  // only handle GET
  if (req.method !== "GET") return;

  const url = new URL(req.url);

  // same-origin only (no CDNs anyway)
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(req, { ignoreSearch: true });
      if (cached) return cached;

      // network fallback + cache it
      const res = await fetch(req);
      // only cache successful basic responses
      if (res && res.ok && res.type === "basic") {
        cache.put(req, res.clone());
      }
      return res;
    })()
  );
});
