/* PAPORWERK Scope service worker.
 * - Cache-first: immutable build assets (/_next/static/*) and app icons.
 * - Network-first for page navigations, falling back to the precached /offline page.
 * - NEVER caches /api/* or any authenticated HTML (only the static /offline page is stored).
 */
const VERSION = "scope-v1";
const STATIC_CACHE = `${VERSION}-static`;
const OFFLINE_CACHE = `${VERSION}-offline`;
const OFFLINE_URL = "/offline";
const ICONS = ["/icon.svg", "/icons/icon-192.png", "/icons/icon-512.png", "/icons/maskable-512.png", "/icons/apple-touch-icon.png", "/manifest.webmanifest"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const offline = await caches.open(OFFLINE_CACHE);
      const res = await fetch(new Request(OFFLINE_URL, { cache: "reload", credentials: "omit" }));
      if (!res.ok) throw new Error("offline page unavailable");
      await offline.put(OFFLINE_URL, res.clone());
      // Also cache the build assets the offline page needs (CSS, fonts, JS) so it renders styled.
      const html = await res.text();
      const assets = [...new Set(html.match(/\/_next\/static\/[^"'\s)\\]+/g) || [])];
      const s = await caches.open(STATIC_CACHE);
      await Promise.all([...ICONS, ...assets].map((u) => s.add(u).catch(() => undefined)));
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => !k.startsWith(VERSION)).map((k) => caches.delete(k)));
      if (self.registration.navigationPreload) await self.registration.navigationPreload.enable().catch(() => undefined);
      await self.clients.claim();
    })(),
  );
});

const MAX_STATIC_ENTRIES = 300;
async function trim(cache) {
  const keys = await cache.keys();
  // Oldest entries first (insertion order); keep icons.
  const removable = keys.filter((k) => new URL(k.url).pathname.startsWith("/_next/static/"));
  for (let i = 0; i < removable.length - MAX_STATIC_ENTRIES; i++) await cache.delete(removable[i]);
}

function isStaticAsset(url) {
  return url.pathname.startsWith("/_next/static/") || url.pathname.startsWith("/icons/") || url.pathname === "/icon.svg" || url.pathname === "/manifest.webmanifest";
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/")) return; // always network, never cached

  if (req.mode === "navigate") {
    event.respondWith(
      (async () => {
        try {
          const preload = await event.preloadResponse;
          if (preload) return preload;
          return await fetch(req);
        } catch {
          const cached = await caches.match(OFFLINE_URL, { cacheName: OFFLINE_CACHE });
          return cached || new Response("You are offline.", { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" } });
        }
      })(),
    );
    return;
  }

  if (isStaticAsset(url)) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(STATIC_CACHE);
        const hit = await cache.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        if (res.ok && res.type === "basic") cache.put(req, res.clone()).then(() => trim(cache)).catch(() => undefined);
        return res;
      })(),
    );
  }
  // Everything else (RSC payloads, media, pages via fetch) goes straight to the network.
});

self.addEventListener("message", (event) => {
  if (event.data === "SKIP_WAITING") self.skipWaiting();
});
