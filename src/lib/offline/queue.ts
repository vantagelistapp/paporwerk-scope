"use client";

/**
 * Durable offline upload queue (client-only, IndexedDB via idb-keyval).
 *
 * Every field capture (audio chunk, photo, typed note) can be put here first so nothing is lost when
 * the network drops or the tab is closed. Items are POSTed as multipart forms to their endpoint.
 * Servers MUST be idempotent on `clientId` (= queue item id): a replayed upload returns success.
 *
 *  - 2xx and 409 → done, removed.
 *  - Network errors, 401 (signed out), 408, 429, 5xx → kept, retried on the next flush.
 *  - Other 4xx (validation/permission) → marked "rejected" with the server's message; the user can
 *    retry or discard. They are never silently dropped.
 *
 * Flushes automatically on mount of `useUploadQueue()`, on the `online` event, when the tab becomes
 * visible, and every 30 s while items are pending.
 */
import { useCallback, useEffect, useSyncExternalStore } from "react";
import { createStore, del, entries, get, set, type UseStore } from "idb-keyval";

export type UploadKind = "audio" | "photo" | "note";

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

let _store: UseStore | null = null;
function store(): UseStore {
  if (typeof indexedDB === "undefined") throw new Error("Offline storage is not available in this browser.");
  _store ??= createStore("paporwerk-scope-offline", "uploads");
  return _store;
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
  flushing: boolean;
  items: QueueItemSummary[];
}
const EMPTY: Snapshot = { pending: 0, rejected: 0, flushing: false, items: [] };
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
    snapshot = {
      pending: items.filter((i) => i.status === "pending").length,
      rejected: items.filter((i) => i.status === "rejected").length,
      flushing: flushing !== null,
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
      })),
    };
  } catch {
    snapshot = { ...EMPTY };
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
  const fields = { ...item.fields, clientId: item.fields.clientId ?? item.id };
  const row: StoredUpload = { ...item, fields, attempts: 0, lastError: null, status: "pending", lastAttemptAt: null };
  await set(item.id, row, store());
  await refreshSnapshot();
}

export async function pendingCount(): Promise<number> {
  return (await allItems()).filter((i) => i.status === "pending").length;
}

export async function discardUpload(id: string): Promise<void> {
  await del(id, store());
  await refreshSnapshot();
}

/** Move a rejected item back to pending and try again. */
export async function retryUpload(id: string): Promise<SendOutcome | null> {
  const it = await get<StoredUpload>(id, store());
  if (!it) return null;
  await set(id, { ...it, status: "pending", lastError: null }, store());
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

async function sendOne(it: StoredUpload): Promise<SendOutcome & { network?: boolean }> {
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
      await set(it.id, { ...it, attempts: it.attempts + 1, lastError: "No connection", lastAttemptAt: Date.now() }, store());
      return { state: "queued", error: "No connection — saved on this device and will upload automatically.", network: true };
    }
    if (res.ok || res.status === 409) {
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
    const { msg } = await errorMessage(res);
    const transient = res.status >= 500 || res.status === 401 || res.status === 408 || res.status === 429;
    if (transient) {
      const note = res.status === 401 ? "Signed out — sign in again to sync" : msg;
      await set(it.id, { ...it, attempts: it.attempts + 1, lastError: note, lastAttemptAt: Date.now() }, store());
      return { state: "queued", error: note };
    }
    await set(it.id, { ...it, attempts: it.attempts + 1, lastError: msg, status: "rejected", lastAttemptAt: Date.now() }, store());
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
      const items = (await allItems()).filter((i) => i.status === "pending");
      if (!items.length) return { sent, failed };
      if (isOffline()) return { sent, failed: items.length };
      for (let i = 0; i < items.length; i++) {
        if (inFlight.has(items[i].id)) continue;
        const r = await sendOne(items[i]);
        if (r.state === "sent") sent++;
        else {
          failed++;
          if (r.network) {
            failed += items.length - i - 1;
            break;
          }
        }
      }
      return { sent, failed };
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

/* ─────────── auto flush + React hook ─────────── */

let autoInstalled = false;
function installAutoFlush() {
  if (autoInstalled || typeof window === "undefined") return;
  autoInstalled = true;
  channel();
  window.addEventListener("online", () => void flushQueue());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void flushQueue();
  });
  window.setInterval(() => {
    if (snapshot.pending > 0 && !isOffline()) void flushQueue();
  }, 30_000);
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
    void refreshSnapshot().then(() => flushQueue());
  }, []);

  useEffect(() => {
    if (!onResult) return;
    return onUploadResult(onResult);
  }, [onResult]);

  const flush = useCallback(() => flushQueue(), []);
  return { ...snap, online, flush, discard: discardUpload, retry: retryUpload };
}
