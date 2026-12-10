"use client";

/**
 * Durable offline upload queue (client-only, IndexedDB via idb-keyval).
 *
 * Every field capture (audio chunk, photo, typed note, measurement) can be put here first so nothing is lost when
 * the network drops or the tab is closed. Items are POSTed as multipart forms to their endpoint.
 * Servers MUST be idempotent on `clientId` (= queue item id): a replayed upload returns success.
 *
 *  - 2xx and 409 → done, removed.
 *  - Network errors, 401 (signed out), 408, 429, 5xx → kept, retried on the next flush.
 *  - Other 4xx (validation/permission) → marked "rejected" with the server's message; the user can
 *    retry or discard. They are never silently dropped.
 *
 * Flushes automatically on mount of `useUploadQueue()`, on the `online` event, when the tab becomes
 * visible, and every 30 s while items are pending. Where the Background Sync API exists (Chromium),
 * enqueueing also registers a one-off sync so the service worker can flush after the tab is closed;
 * iOS Safari has no Background Sync, so the in-page flush stays the baseline.
 *
 * Ownership: each item is stamped with the user/org signed in when it was saved (device-data.ts) and
 * sent as `queueUserId`/`queueOrgId`. Items of another account are "held": never sent from this
 * session. The stored identity is confirmed with the server before the first flush of a page load
 * (`ensureIdentityFresh`); a 403 `queue_owner` answer keeps the item pending (held) and re-checks the
 * identity; a 401 clears it. Status rules live in ./queue-logic.ts.
 *
 * Several tabs and the service worker share the queue: a flush runs under a Web Lock (FLUSH_LOCK)
 * where available, each send under a per-item lock, and results are written back only if the item
 * still exists (another tab/the worker may have uploaded or the user discarded it meanwhile).
 */
import { useCallback, useEffect, useSyncExternalStore } from "react";
import { createStore, del, entries, get, set, type UseStore } from "idb-keyval";
import { ensureIdentityFresh, getIdentity, identitySignedOut, onDeviceDataChange } from "./device-data";
import {
  FLUSH_LOCK,
  SYNC_TAG,
  classifyResponse,
  classifyStatus,
  countQueue,
  flushable,
  itemLock,
  ownerMatches,
  stampOwner,
  type QueueOwner,
  type UploadKind,
} from "./queue-logic";

export type { UploadKind } from "./queue-logic";

export interface QueuedUpload {
  /** clientId — the server's idempotency key. Sent as the `clientId` field if not already present. */
  id: string;
  kind: UploadKind;
  endpoint: string;
  fields: Record<string, string>;
  /** Optional: typed notes have no file. */
  blob?: Blob | null;
  filename?: string;
  createdAt: number;
  /** Set automatically from the signed-in identity when enqueued. */
  owner?: QueueOwner | null;
}

interface StoredUpload extends QueuedUpload {
  attempts: number;
  lastError: string | null;
  status: "pending" | "rejected";
  lastAttemptAt: number | null;
}

/** Queue item metadata without the blob (safe to keep in React state). */
export interface QueueItemSummary {
  id: string;
  kind: UploadKind;
  fields: Record<string, string>;
  filename?: string;
  size: number;
  createdAt: number;
  attempts: number;
  lastError: string | null;
  status: "pending" | "rejected";
  sending: boolean;
  /** Saved by another account (or while signed out): not sent in this session. */
  held: boolean;
}

export interface UploadResult {
  id: string;
  kind: UploadKind;
  fields: Record<string, string>;
  status: number;
  body: unknown;
}

export type SendOutcome =
  | { state: "sent"; status: number; body: unknown }
  | { state: "queued"; error: string }
  | { state: "rejected"; status: number; error: string };

/* ─────────── storage ─────────── */

/** Must match public/sw.js (Background Sync flushes from the worker). */
export const QUEUE_DB = "paporwerk-scope-offline";
export const QUEUE_STORE = "uploads";

let _store: UseStore | null = null;
function store(): UseStore {
  if (typeof indexedDB === "undefined") throw new Error("Offline storage is not available in this browser.");
  _store ??= createStore(QUEUE_DB, QUEUE_STORE);
  return _store;
}

/** Current identity (cached; refreshed when device-data changes). */
let identity: QueueOwner | null = null;
let identityLoaded: Promise<QueueOwner | null> | null = null;
function loadIdentity(force = false): Promise<QueueOwner | null> {
  if (!identityLoaded || force)
    identityLoaded = getIdentity().then((i) => {
      identity = i ? { userId: i.userId, orgId: i.orgId } : null;
      return identity;
    });
  return identityLoaded;
}

/**
 * Writes `fn(current)` back only if the item still exists, in one readwrite transaction, so a result
 * never resurrects an item another tab or the service worker deleted meanwhile. Returns false when gone.
 */
async function updateIfPresent(id: string, fn: (cur: StoredUpload) => StoredUpload): Promise<boolean> {
  return store()("readwrite", (os) => {
    return new Promise<boolean>((resolve, reject) => {
      const r = os.get(id);
      r.onerror = () => reject(r.error);
      r.onsuccess = () => {
        const cur = r.result as StoredUpload | undefined;
        if (!cur) return resolve(false);
        os.put(fn(cur), id);
        os.transaction.addEventListener("complete", () => resolve(true));
        os.transaction.addEventListener("error", () => reject(os.transaction.error));
      };
    });
  });
}

type LockManagerLike = { request<T>(name: string, opts: { ifAvailable: boolean }, cb: (lock: unknown) => Promise<T>): Promise<T> };
function locks(): LockManagerLike | null {
  return typeof navigator !== "undefined" && (navigator as { locks?: LockManagerLike }).locks ? (navigator as unknown as { locks: LockManagerLike }).locks : null;
}
/** Runs `fn` holding the named Web Lock; `busy()` when another tab/worker holds it. Without Web Locks, just runs. */
async function withLock<T>(name: string, fn: () => Promise<T>, busy: () => T): Promise<T> {
  const l = locks();
  if (!l) return fn();
  return l.request(name, { ifAvailable: true }, async (lock) => (lock ? fn() : busy()));
}

async function allItems(): Promise<StoredUpload[]> {
  if (typeof indexedDB === "undefined") return [];
  const rows = await entries<string, StoredUpload>(store());
  return rows.map(([, v]) => v).sort((a, b) => a.createdAt - b.createdAt);
}

/* ─────────── change notification ─────────── */

interface Snapshot {
  pending: number;
  rejected: number;
  held: number;
  flushing: boolean;
  /** False until the first IndexedDB read (avoid flashing "All synced" before we know). */
  ready: boolean;
  items: QueueItemSummary[];
}
const EMPTY: Snapshot = { pending: 0, rejected: 0, held: 0, flushing: false, ready: false, items: [] };
let snapshot: Snapshot = EMPTY;
const changeListeners = new Set<() => void>();
const resultListeners = new Set<(r: UploadResult) => void>();
const inFlight = new Set<string>();
let flushing: Promise<{ sent: number; failed: number }> | null = null;

function emitChange() {
  changeListeners.forEach((l) => l());
}
/** Re-read IndexedDB into the in-memory snapshot and notify subscribers in this tab. */
async function refreshLocalOnly() {
  try {
    const items = await allItems();
    const me = await loadIdentity();
    snapshot = {
      ...countQueue(items, me),
      flushing: flushing !== null,
      ready: true,
      items: items.map((i) => ({
        id: i.id,
        kind: i.kind,
        fields: i.fields,
        filename: i.filename,
        size: i.blob?.size ?? 0,
        createdAt: i.createdAt,
        attempts: i.attempts,
        lastError: i.lastError,
        status: i.status,
        sending: inFlight.has(i.id),
        held: !ownerMatches(i.owner, me),
      })),
    };
  } catch {
    snapshot = { ...EMPTY, ready: true };
  }
  emitChange();
}

/** Refresh this tab and tell other tabs of the app to re-read. */
async function refreshSnapshot() {
  await refreshLocalOnly();
  try {
    channel()?.postMessage("changed");
  } catch {
    /* ignore */
  }
}

let _channel: BroadcastChannel | null | undefined;
function channel(): BroadcastChannel | null {
  if (_channel !== undefined) return _channel;
  _channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("paporwerk-scope-upload-queue") : null;
  _channel?.addEventListener("message", () => void refreshLocalOnly());
  return _channel;
}

/** Subscribe to successful uploads (2xx/409), e.g. to refresh a feed. Returns an unsubscribe fn. */
export function onUploadResult(listener: (r: UploadResult) => void): () => void {
  resultListeners.add(listener);
  return () => resultListeners.delete(listener);
}

/* ─────────── public API ─────────── */

/** Persist an upload. Resolves once it is safely stored on the device. Re-enqueueing an id is a no-op. */
export async function enqueueUpload(item: QueuedUpload): Promise<void> {
  if (!item.id) throw new Error("Upload id (clientId) is required");
  const existing = await get<StoredUpload>(item.id, store());
  if (existing) return;
  const owner = item.owner !== undefined ? item.owner : await loadIdentity();
  const fields = stampOwner({ ...item.fields, clientId: item.fields.clientId ?? item.id }, owner);
  const row: StoredUpload = { ...item, owner: owner ?? null, fields, attempts: 0, lastError: null, status: "pending", lastAttemptAt: null };
  await set(item.id, row, store());
  await refreshSnapshot();
  void registerBackgroundSync();
}

/** Ask the service worker to flush when connectivity returns, even if the tab is closed (Chromium only). */
async function registerBackgroundSync() {
  try {
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
    const reg = (await Promise.race([navigator.serviceWorker.ready, new Promise((r) => setTimeout(r, 2000, null))])) as
      | (ServiceWorkerRegistration & { sync?: { register(tag: string): Promise<void> } })
      | null;
    await reg?.sync?.register(SYNC_TAG);
  } catch {
    /* unsupported or denied: in-page flush covers it */
  }
}

/** Unsynced items (pending + rejected) that belong to the signed-in account on this device. */
export async function unsyncedCount(): Promise<number> {
  const me = await loadIdentity(true);
  const c = countQueue(await allItems(), me);
  return c.pending + c.rejected;
}

export async function pendingCount(): Promise<number> {
  return countQueue(await allItems(), await loadIdentity()).pending;
}

/** Delete every queued capture of the signed-in account (logout → "delete them"). Others' items are kept. */
export async function discardMine(): Promise<number> {
  const me = await loadIdentity(true);
  const mine = (await allItems()).filter((i) => ownerMatches(i.owner, me));
  for (const i of mine) await del(i.id, store());
  await refreshSnapshot();
  return mine.length;
}

export async function discardUpload(id: string): Promise<void> {
  await del(id, store());
  await refreshSnapshot();
}

/** Move a rejected item back to pending and try again. */
export async function retryUpload(id: string): Promise<SendOutcome | null> {
  const it = await get<StoredUpload>(id, store());
  if (!it) return null;
  if (!ownerMatches(it.owner, await loadIdentity())) return { state: "queued", error: "Saved by a different account — sign in as that account to sync it." };
  if (!(await updateIfPresent(id, (cur) => ({ ...cur, status: "pending", lastError: null })))) return null;
  return sendQueuedNow(id);
}

function isOffline() {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

async function errorMessage(res: Response): Promise<{ msg: string; body: unknown }> {
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    /* non-JSON */
  }
  const msg = body && typeof body === "object" && "error" in body && typeof (body as { error: unknown }).error === "string" ? (body as { error: string }).error : `Upload failed (${res.status})`;
  return { msg, body };
}

const HELD_NOTE = "Saved by a different account — sign in as that account to sync it.";

async function sendOne(queued: StoredUpload): Promise<SendOutcome & { network?: boolean; held?: boolean; stop?: boolean }> {
  return withLock(itemLock(queued.id), () => sendLocked(queued.id), () => ({ state: "queued", error: "Uploading…" }));
}

async function sendLocked(id: string): Promise<SendOutcome & { network?: boolean; held?: boolean; stop?: boolean }> {
  // Re-read under the lock: another tab or the worker may have sent/discarded it already.
  const it = await get<StoredUpload>(id, store());
  if (!it || it.status !== "pending") return { state: "queued", error: "Already uploaded" };
  inFlight.add(it.id);
  void refreshLocalOnly();
  try {
    const form = new FormData();
    for (const [k, v] of Object.entries(it.fields)) form.append(k, v);
    if (it.blob) form.append("file", it.blob, it.filename ?? `${it.kind}-${it.id}`);
    let res: Response;
    try {
      res = await fetch(it.endpoint, { method: "POST", body: form, credentials: "same-origin" });
    } catch {
      await updateIfPresent(it.id, (cur) => ({ ...cur, attempts: cur.attempts + 1, lastError: "No connection", lastAttemptAt: Date.now() }));
      return { state: "queued", error: "No connection — saved on this device and will upload automatically.", network: true };
    }
    if (classifyStatus(res.status) === "done") {
      let body: unknown = null;
      try {
        body = await res.json();
      } catch {
        /* empty body */
      }
      await del(it.id, store());
      const r: UploadResult = { id: it.id, kind: it.kind, fields: it.fields, status: res.status, body };
      resultListeners.forEach((l) => {
        try {
          l(r);
        } catch (e) {
          console.error(e);
        }
      });
      return { state: "sent", status: res.status, body };
    }
    const { msg, body } = await errorMessage(res);
    const code = body && typeof body === "object" && typeof (body as { code?: unknown }).code === "string" ? (body as { code: string }).code : null;
    const cls = classifyResponse(res.status, code);
    if (cls === "held") {
      // The server has a different account signed in than this device thought: keep the item for its
      // owner and re-learn who is signed in (the change event re-flushes what now matches).
      await updateIfPresent(it.id, (cur) => ({ ...cur, attempts: cur.attempts + 1, lastError: HELD_NOTE, lastAttemptAt: Date.now() }));
      void ensureIdentityFresh({ force: true }).then(() => loadIdentity(true)).then(() => refreshSnapshot());
      return { state: "queued", error: HELD_NOTE, held: true, stop: true };
    }
    if (cls === "retry") {
      const note = res.status === 401 ? "Signed out — sign in again to sync" : msg;
      await updateIfPresent(it.id, (cur) => ({ ...cur, attempts: cur.attempts + 1, lastError: note, lastAttemptAt: Date.now() }));
      if (res.status === 401) {
        // No session: forget the device identity so stamped captures are held until someone signs in.
        await identitySignedOut();
        await loadIdentity(true);
        return { state: "queued", error: note, stop: true };
      }
      return { state: "queued", error: note };
    }
    await updateIfPresent(it.id, (cur) => ({ ...cur, attempts: cur.attempts + 1, lastError: msg, status: "rejected", lastAttemptAt: Date.now() }));
    return { state: "rejected", status: res.status, error: msg };
  } finally {
    inFlight.delete(it.id);
    await refreshSnapshot();
  }
}

/**
 * Send one queued item right away (used right after capture, to show results immediately).
 * If it is already being sent by a flush, resolves "queued" and the result arrives via onUploadResult.
 */
export async function sendQueuedNow(id: string): Promise<SendOutcome> {
  if (inFlight.has(id)) return { state: "queued", error: "Uploading…" };
  const it = await get<StoredUpload>(id, store());
  if (!it) return { state: "queued", error: "Already uploaded" };
  await ensureIdentityFresh({ timeoutMs: 4000 });
  if (!ownerMatches(it.owner, await loadIdentity(true))) return { state: "queued", error: HELD_NOTE };
  if (isOffline()) return { state: "queued", error: "Offline — saved on this device and will upload automatically." };
  return sendOne(it);
}

/** Send every pending item, oldest first. Stops at the first network failure (we're offline). */
export function flushQueue(): Promise<{ sent: number; failed: number }> {
  if (flushing) return flushing;
  flushing = (async () => {
    let sent = 0;
    let failed = 0;
    try {
      // Nothing to send at all: skip the identity check (and the network).
      if (!(await allItems()).some((i) => i.status === "pending")) return { sent, failed };
      if (isOffline()) return { sent, failed: flushable(await allItems(), await loadIdentity(), inFlight).length };
      // Confirm who is signed in BEFORE sending anything stamped with the stored identity.
      await ensureIdentityFresh();
      return await withLock(
        FLUSH_LOCK,
        async () => {
          const items = flushable(await allItems(), await loadIdentity(true), inFlight);
          for (let i = 0; i < items.length; i++) {
            if (inFlight.has(items[i].id)) continue;
            const r = await sendOne(items[i]);
            if (r.state === "sent") sent++;
            else {
              failed++;
              if (r.network || r.stop) {
                failed += items.length - i - 1;
                break;
              }
            }
          }
          return { sent, failed };
        },
        // Another tab (or the service worker) is flushing; it will report through the change events.
        () => ({ sent, failed }),
      );
    } catch (e) {
      console.error("flushQueue", e);
      return { sent, failed };
    } finally {
      flushing = null;
      void refreshSnapshot();
    }
  })();
  void refreshLocalOnly();
  return flushing;
}

/**
 * Save a capture to the queue, then try to send it right away. Falls back to a direct POST when this
 * browser can't store data offline (private mode etc.).
 */
export async function queueAndSend(item: Omit<QueuedUpload, "createdAt" | "owner"> & { createdAt?: number }): Promise<SendOutcome & { queuedId: string | null }> {
  const fields = { ...item.fields, clientId: item.fields.clientId ?? item.id };
  try {
    await enqueueUpload({ ...item, fields, createdAt: item.createdAt ?? Date.now() });
  } catch {
    return { ...(await postDirect(item.endpoint, fields, item.blob ?? undefined, item.filename)), queuedId: null };
  }
  return { ...(await sendQueuedNow(item.id)), queuedId: item.id };
}

async function postDirect(endpoint: string, fields: Record<string, string>, blob?: Blob, filename?: string): Promise<SendOutcome> {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  if (blob) form.append("file", blob, filename);
  try {
    const res = await fetch(endpoint, { method: "POST", body: form, credentials: "same-origin" });
    const body = await res.json().catch(() => null);
    if (classifyStatus(res.status) === "done") return { state: "sent", status: res.status, body };
    return { state: "rejected", status: res.status, error: (body as { error?: string } | null)?.error ?? `Upload failed (${res.status})` };
  } catch {
    return { state: "rejected", status: 0, error: "No connection, and this browser can't store captures offline. Try again when connected." };
  }
}

/* ─────────── auto flush + React hook ─────────── */

let autoInstalled = false;
function installAutoFlush() {
  if (autoInstalled || typeof window === "undefined") return;
  autoInstalled = true;
  channel();
  // Identity changed (login, org switch, logout): recount and send what now belongs to us.
  onDeviceDataChange(() => {
    void loadIdentity(true).then(() => refreshLocalOnly()).then(() => flushQueue());
  });
  // Background Sync fired while this tab is open: the worker asks us to flush.
  try {
    navigator.serviceWorker?.addEventListener("message", (e) => {
      if (e.data && typeof e.data === "object" && (e.data as { type?: string }).type === "FLUSH_QUEUE") void flushQueue();
      if (e.data && typeof e.data === "object" && (e.data as { type?: string }).type === "QUEUE_CHANGED") void refreshLocalOnly();
    });
  } catch {
    /* no service worker support */
  }
  window.addEventListener("online", () => void flushQueue());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void flushQueue();
  });
  window.setInterval(() => {
    if (snapshot.pending > 0 && !isOffline()) void flushQueue();
  }, 30_000);
}

/** Start auto-flush for the whole signed-in app (called from the app layout) and flush once now. */
export function startQueueAutoFlush() {
  if (typeof indexedDB === "undefined") return;
  installAutoFlush();
  void loadIdentity(true)
    .then(() => refreshSnapshot())
    .then(() => flushQueue());
}

function subscribe(l: () => void) {
  changeListeners.add(l);
  return () => changeListeners.delete(l);
}
const getSnapshot = () => snapshot;
const getServerSnapshot = () => EMPTY;

function subscribeOnline(l: () => void) {
  window.addEventListener("online", l);
  window.addEventListener("offline", l);
  return () => {
    window.removeEventListener("online", l);
    window.removeEventListener("offline", l);
  };
}

/**
 * Queue state for UI: pending/rejected counts, item summaries, online state, and actions.
 * Mounting it starts auto-flush (online event, tab visible, 30 s interval) and flushes once.
 */
export function useUploadQueue(opts: { onResult?: (r: UploadResult) => void } = {}) {
  const snap = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const online = useSyncExternalStore(subscribeOnline, () => navigator.onLine, () => true);
  const { onResult } = opts;

  useEffect(() => {
    installAutoFlush();
    void loadIdentity(true)
      .then(() => refreshSnapshot())
      .then(() => flushQueue());
  }, []);

  useEffect(() => {
    if (!onResult) return;
    return onUploadResult(onResult);
  }, [onResult]);

  const flush = useCallback(() => flushQueue(), []);
  return { ...snap, online, flush, discard: discardUpload, retry: retryUpload };
}
