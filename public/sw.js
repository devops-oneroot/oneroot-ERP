// Offline shell for the POS: app files are cached, page loads fall back to the cached copy.
// API calls are never cached here — the app keeps its own offline copies and a sales queue.
// Bump the version to wipe every cached copy on all browsers (activate deletes the other caches).
// v2: v1 kept `next dev` chunks forever, so an old API address (NEXT_PUBLIC_API_URL) stuck after .env changed.
const CACHE = "oneroot-shell-v2";

/** Only files the server marks immutable (content-hashed production builds) may be served from the cache */
const immutable = (res) => res.ok && /immutable/i.test(res.headers.get("Cache-Control") || "");

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Built JS / CSS: cache first, but only what the server says never changes. `next dev` serves its chunks
  // no-store under the same names after every edit — those always go to the network, so nothing goes stale
  if (url.pathname.startsWith("/_next/static/")) {
    e.respondWith(
      caches.open(CACHE).then(async (c) => {
        const hit = await c.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        if (immutable(res)) c.put(req, res.clone());
        return res;
      }),
    );
    return;
  }

  // Icons, fonts, manifest: network first (picks up a new logo), cached copy when offline
  if (/\.(png|svg|ico|woff2?|webmanifest)$/.test(url.pathname)) {
    e.respondWith(
      (async () => {
        const c = await caches.open(CACHE);
        try {
          const res = await fetch(req);
          if (res.ok) c.put(req, res.clone());
          return res;
        } catch {
          return (await c.match(req)) || Response.error();
        }
      })(),
    );
    return;
  }

  // Pages: network first, cached copy when offline
  if (req.mode === "navigate") {
    e.respondWith(
      (async () => {
        const c = await caches.open(CACHE);
        try {
          const res = await fetch(req);
          if (res.ok) c.put(req, res.clone());
          return res;
        } catch {
          return (await c.match(req)) || (await c.match("/sales/new")) || (await c.match("/dashboard")) || Response.error();
        }
      })(),
    );
  }
});
