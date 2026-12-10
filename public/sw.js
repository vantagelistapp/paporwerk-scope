/* PAPORWERK Scope service worker.
 * - Cache-first: immutable build assets (/_next/static/*), app icons and brand marks.
 * - Network-first for page navigations. Offline fallbacks (both static, session-free pages):
 *     capture URLs (/app, /app/capture*, /app/projects/:id[/capture*], the PWA start URL)
 *       → redirect to the precached offline capture shell /offline/capture[?project=:id]
 *     everything else → the precached /offline page (which links to the shell).
 * - NEVER caches /api/* or any authenticated HTML. Only /offline and /offline/capture are stored;
 *   per-user data for the shell lives in IndexedDB (written by the app, cleared on logout).
 * - Background Sync (Chromium): flushes the IndexedDB upload queue when connectivity returns. iOS
 *   Safari has no Background Sync; the page's online/visibility/interval flush is the baseline.
 * - Web Push: shows notifications sent by the server (src/server/push/providers.ts) and opens their
 *   in-app link on click (focusing an open tab when there is one).
 */
const VERSION = "scope-v4";
const STATIC_CACHE = `${VERSION}-static`;
const OFFLINE_CACHE = `${VERSION}-offline`;
const OFFLINE_URL = "/offline";
const SHELL_URL = "/offline/capture";
const PAGES = [OFFLINE_URL, SHELL_URL];
const ICONS = ["/icons/icon-192.png", "/icons/icon-512.png", "/icons/maskable-512.png", "/icons/apple-touch-icon.png", "/manifest.webmanifest", "/brand/p-mark-128.png"];

// Must match src/lib/offline/{queue,device-data,queue-logic}.ts
const QUEUE_DB = "paporwerk-scope-offline";
const QUEUE_STORE = "uploads";
const DEVICE_DB = "paporwerk-scope-device";
const DEVICE_STORE = "kv";
const SYNC_TAG = "scope-upload-queue";
const QUEUE_OWNER_CODE = "queue_owner";
const FLUSH_LOCK = "paporwerk-scope-queue-flush";
const itemLock = (id) => `paporwerk-scope-queue-item:${id}`;

/** Fetch the static offline pages and the build assets they reference into the caches. */
async function precachePages({ required }) {
  const offline = await caches.open(OFFLINE_CACHE);
  const s = await caches.open(STATIC_CACHE);
  const assets = new Set(ICONS);
  for (const page of PAGES) {
    try {
      const res = await fetch(new Request(page, { cache: "reload", credentials: "omit" }));
      if (!res.ok || res.redirected) throw new Error(`${page} unavailable`);
      const html = await res.clone().text();
      await offline.put(page, res);
      for (const a of html.match(/\/_next\/static\/[^"'\s)\\]+/g) || []) assets.add(a);
    } catch (e) {
      if (required) throw e;
    }
  }
  await Promise.all(
    [...assets].map(async (u) => {
      if (await s.match(u)) return; // content-hashed: already have it
      await s.add(u).catch(() => undefined);
    }),
  );
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      await precachePages({ required: true });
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
  return url.pathname.startsWith("/_next/static/") || url.pathname.startsWith("/icons/") || url.pathname.startsWith("/brand/") || url.pathname === "/manifest.webmanifest";
}

/** Offline target for a failed navigation: the capture shell (with project preselected) or null. */
function shellTarget(url) {
  const p = url.pathname.replace(/\/+$/, "") || "/";
  const m = p.match(/^\/app\/projects\/([0-9a-f-]{36})(\/capture(\/.*)?)?$/i);
  if (m) return `${SHELL_URL}?project=${m[1]}`;
  if (p === "/app" || p === "/app/capture" || p.startsWith("/app/capture/")) return SHELL_URL;
  if (p === "/welcome" && url.searchParams.has("pwa")) return SHELL_URL; // PWA start_url cold-open
  return null;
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
          if (url.pathname === SHELL_URL) {
            const shell = await caches.match(SHELL_URL, { cacheName: OFFLINE_CACHE, ignoreSearch: true });
            if (shell) return shell;
          }
          const target = shellTarget(url);
          if (target && (await caches.match(SHELL_URL, { cacheName: OFFLINE_CACHE }))) return Response.redirect(target, 302);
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
  const d = event.data;
  if (d === "SKIP_WAITING") self.skipWaiting();
  // Sent by the signed-in app (online) so the offline shell tracks the current deploy.
  if (d && typeof d === "object" && d.type === "REFRESH_SHELL") event.waitUntil(precachePages({ required: false }).catch(() => undefined));
});

/* ─────────── Background Sync: flush the upload queue ─────────── */

self.addEventListener("sync", (event) => {
  if (event.tag === SYNC_TAG) event.waitUntil(syncQueue());
});

async function syncQueue() {
  const wins = await self.clients.matchAll({ type: "window" });
  if (wins.length) {
    // An open tab owns flushing (it shows progress); just nudge it.
    wins.forEach((c) => c.postMessage({ type: "FLUSH_QUEUE" }));
    return;
  }
  await flushFromWorker();
}

function idbOpen(name, store) {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(name);
    r.onupgradeneeded = () => r.result.createObjectStore(store);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
function idbReq(db, store, mode, fn) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const req = fn(tx.objectStore(store));
    tx.oncomplete = () => resolve(req ? req.result : undefined);
    tx.onerror = () => reject(tx.error);
  });
}

// Mirrors classifyResponse / ownerMatches in src/lib/offline/queue-logic.ts.
function classify(status, code) {
  if (status === 403 && code === QUEUE_OWNER_CODE) return "held";
  if ((status >= 200 && status < 300) || status === 409) return "done";
  if (status === 401 || status === 408 || status === 429 || status >= 500 || status === 0) return "retry";
  return "rejected";
}
function ownerMatches(owner, me) {
  if (!owner) return true;
  if (!me) return false;
  return owner.userId === me.userId && owner.orgId === me.orgId;
}

/** Runs fn under a Web Lock shared with the app's tabs; skips (returns undefined) when it is taken. */
async function withLock(name, fn) {
  if (!self.navigator || !self.navigator.locks) return fn();
  return self.navigator.locks.request(name, { ifAvailable: true }, (lock) => (lock ? fn() : undefined));
}

/** Writes fn(current) only if the item still exists (never resurrects one a tab already uploaded/discarded). */
function updateIfPresent(db, id, fn) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(QUEUE_STORE, "readwrite");
    const os = tx.objectStore(QUEUE_STORE);
    const r = os.get(id);
    r.onsuccess = () => {
      if (r.result) os.put(fn(r.result), id);
    };
    tx.oncomplete = () => resolve(!!r.result);
    tx.onerror = () => reject(tx.error);
  });
}

async function flushFromWorker() {
  let networkFailure = false;
  await withLock(FLUSH_LOCK, async () => {
    const qdb = await idbOpen(QUEUE_DB, QUEUE_STORE);
    const ddb = await idbOpen(DEVICE_DB, DEVICE_STORE);
    try {
      const me = await idbReq(ddb, DEVICE_STORE, "readonly", (s) => s.get("identity")).catch(() => null);
      const all = await idbReq(qdb, QUEUE_STORE, "readonly", (s) => s.getAll());
      const items = (all || []).filter((i) => i && i.status === "pending" && ownerMatches(i.owner, me)).sort((a, b) => a.createdAt - b.createdAt);
      for (const queued of items) {
        const stop = await withLock(itemLock(queued.id), async () => {
          // Re-read: a tab may have sent or discarded it since the list was taken.
          const it = await idbReq(qdb, QUEUE_STORE, "readonly", (s) => s.get(queued.id));
          if (!it || it.status !== "pending") return false;
          const form = new FormData();
          for (const [k, v] of Object.entries(it.fields || {})) form.append(k, v);
          if (it.blob) form.append("file", it.blob, it.filename || `${it.kind}-${it.id}`);
          let res;
          try {
            res = await fetch(it.endpoint, { method: "POST", body: form, credentials: "same-origin" });
          } catch {
            networkFailure = true;
            return true;
          }
          if (classify(res.status) === "done") {
            await idbReq(qdb, QUEUE_STORE, "readwrite", (s) => s.delete(it.id));
            return false;
          }
          let msg = `Upload failed (${res.status})`;
          let code = null;
          try {
            const b = await res.json();
            if (b && typeof b.error === "string") msg = b.error;
            if (b && typeof b.code === "string") code = b.code;
          } catch {
            /* non-JSON */
          }
          const cls = classify(res.status, code);
          if (cls === "held") msg = "Saved by a different account — sign in as that account to sync it.";
          if (res.status === 401) msg = "Signed out — sign in again to sync";
          await updateIfPresent(qdb, it.id, (cur) => ({ ...cur, attempts: (cur.attempts || 0) + 1, lastError: msg, lastAttemptAt: Date.now(), status: cls === "rejected" ? "rejected" : "pending" }));
          if (res.status === 401) {
            // No session: forget the device identity (the app re-learns it on the next sign-in).
            await idbReq(ddb, DEVICE_STORE, "readwrite", (s) => s.delete("identity")).catch(() => undefined);
            return true;
          }
          return cls === "held"; // the stored identity is stale: stop, the app re-checks it
        });
        if (stop) break;
      }
    } finally {
      qdb.close();
      ddb.close();
    }
  });
  // Throwing makes the browser retry the sync later.
  if (networkFailure) throw new Error("offline");
}

/* ─────────── Web Push ─────────── */

/** Only same-origin in-app paths are opened from a notification. */
function safeLink(link) {
  try {
    const u = new URL(link || "/app/notifications", self.location.origin);
    if (u.origin !== self.location.origin || !/^\/app(\/|$|\?)/.test(u.pathname)) return "/app/notifications";
    return u.pathname + u.search;
  } catch {
    return "/app/notifications";
  }
}

self.addEventListener("push", (event) => {
  let d = {};
  try {
    d = event.data ? event.data.json() : {};
  } catch {
    d = { title: event.data ? event.data.text() : "" };
  }
  const title = (d && d.title) || "PAPORWERK Scope";
  event.waitUntil(
    (async () => {
      await self.registration.showNotification(String(title).slice(0, 200), {
        body: d && d.body ? String(d.body).slice(0, 500) : undefined,
        icon: "/icons/icon-192.png",
        badge: "/icons/badge-96.png",
        tag: (d && d.tag) || undefined,
        data: { link: safeLink(d && d.link) },
      });
      // Let open tabs refresh their unread badge.
      const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      wins.forEach((c) => c.postMessage({ type: "PUSH_RECEIVED" }));
    })(),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const link = safeLink(event.notification.data && event.notification.data.link);
  event.waitUntil(
    (async () => {
      const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const same = wins.find((c) => new URL(c.url).origin === self.location.origin);
      if (same) {
        await same.focus().catch(() => undefined);
        if ("navigate" in same) return same.navigate(link).catch(() => self.clients.openWindow(link));
      }
      return self.clients.openWindow(link);
    })(),
  );
});

self.addEventListener("pushsubscriptionchange", (event) => {
  // The browser rotated the subscription: re-subscribe with the same key and re-register it.
  const old = event.oldSubscription;
  const key = old && old.options && old.options.applicationServerKey;
  if (!key) return;
  event.waitUntil(
    (async () => {
      const sub = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      const j = sub.toJSON();
      await fetch("/api/push/devices", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ platform: "web", token: j.endpoint, keys: j.keys, previousToken: old.endpoint }),
      }).catch(() => undefined);
    })(),
  );
});
