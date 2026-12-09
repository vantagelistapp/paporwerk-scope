"use client";

/**
 * Per-user data kept on the device for offline capture (IndexedDB, separate from the upload queue):
 * who is signed in and their recent projects (+ areas). Written by the app while online
 * (`<OfflineDeviceSync>` in the app layout), read by the offline capture shell, cleared on logout.
 * Nothing here is ever put in HTML the service worker caches.
 */
import { createStore, del, get, set, setMany, type UseStore } from "idb-keyval";
import type { QueueOwner } from "./queue-logic";

export interface DeviceIdentity extends QueueOwner {
  role: string;
  canCapture: boolean;
  savedAt: number;
}
export interface OfflineProject {
  id: string;
  name: string;
  referenceNumber: string;
  areas: { id: string; name: string }[];
  /** Open walkthrough offline captures join (null when none / not a walkthrough-mode project). */
  walkthroughId?: string | null;
}
export interface BootstrapPayload {
  identity: { userId: string; orgId: string; role: string; canCapture: boolean };
  projects: OfflineProject[];
  generatedAt: string;
}

/** Must match public/sw.js (it reads the identity for Background Sync). */
export const DEVICE_DB = "paporwerk-scope-device";
export const DEVICE_STORE = "kv";

let _store: UseStore | null = null;
function store(): UseStore | null {
  if (typeof indexedDB === "undefined") return null;
  _store ??= createStore(DEVICE_DB, DEVICE_STORE);
  return _store;
}

const listeners = new Set<() => void>();
let _channel: BroadcastChannel | null | undefined;
function channel() {
  if (_channel !== undefined) return _channel;
  _channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("paporwerk-scope-device") : null;
  _channel?.addEventListener("message", () => listeners.forEach((l) => l()));
  return _channel;
}
function changed() {
  listeners.forEach((l) => l());
  try {
    channel()?.postMessage("changed");
  } catch {
    /* ignore */
  }
}
/** Called when identity or recent projects change (this tab or another). */
export function onDeviceDataChange(l: () => void): () => void {
  channel();
  listeners.add(l);
  return () => listeners.delete(l);
}

export async function getIdentity(): Promise<DeviceIdentity | null> {
  const s = store();
  if (!s) return null;
  try {
    return (await get<DeviceIdentity>("identity", s)) ?? null;
  } catch {
    return null;
  }
}

export async function getRecentProjects(): Promise<OfflineProject[]> {
  const s = store();
  if (!s) return [];
  try {
    return (await get<OfflineProject[]>("projects", s)) ?? [];
  } catch {
    return [];
  }
}

export async function getBootstrapAt(): Promise<number> {
  const s = store();
  if (!s) return 0;
  return (await get<number>("bootstrapAt", s).catch(() => 0)) ?? 0;
}

/**
 * Record who is signed in. Switching user or org drops the previous account's project list
 * (queued captures stay, tied to their owner, and are held back for other accounts).
 */
export async function saveIdentity(id: Omit<DeviceIdentity, "savedAt">): Promise<boolean> {
  const s = store();
  if (!s) return false;
  const cur = await getIdentity();
  const same = cur && cur.userId === id.userId && cur.orgId === id.orgId;
  if (same && cur.role === id.role && cur.canCapture === id.canCapture) return false;
  if (!same) await Promise.all([del("projects", s), del("bootstrapAt", s), del("generatedAt", s)]);
  await set("identity", { ...id, savedAt: Date.now() } satisfies DeviceIdentity, s);
  changed();
  return true;
}

export async function saveBootstrap(b: BootstrapPayload): Promise<void> {
  const s = store();
  if (!s) return;
  const cur = await getIdentity();
  // Only accept data for the account this device currently belongs to.
  if (cur && (cur.userId !== b.identity.userId || cur.orgId !== b.identity.orgId)) return;
  // Responses can arrive out of order: never overwrite newer data with an older snapshot.
  const generated = Date.parse(b.generatedAt) || Date.now();
  const prev = (await get<number>("generatedAt", s).catch(() => 0)) ?? 0;
  if (generated < prev) return;
  await setMany(
    [
      ["identity", { ...b.identity, savedAt: Date.now() } satisfies DeviceIdentity],
      ["projects", b.projects],
      ["bootstrapAt", Date.now()],
      ["generatedAt", generated],
    ],
    s,
  );
  changed();
}

/* ─────────── identity freshness (before any queue flush) ─────────── */

/**
 * The identity in IndexedDB is only a hint: another account may have signed in since (another tab,
 * a shared phone). Before the queue sends anything in a page load, the identity is confirmed once:
 * either by the server-rendered app layout (`confirmIdentity`) or by GET /api/offline/bootstrap
 * (`ensureIdentityFresh`). A 401 clears it (stamped captures are then held, not sent); a network
 * failure keeps it (offline use).
 */
let confirmed = false;
let refreshing: Promise<IdentityRefresh> | null = null;
export type IdentityRefresh = "confirmed" | "signed_out" | "unreachable";

/** Server-known identity for this page load (app layout). Replaces a stale/different stored identity. */
export async function confirmIdentity(id: Omit<DeviceIdentity, "savedAt">): Promise<boolean> {
  const changedIdentity = await saveIdentity(id);
  confirmed = true;
  return changedIdentity;
}

/** The session ended (401 from the server): forget the device identity so nothing is sent as it. */
export async function identitySignedOut(): Promise<void> {
  confirmed = false;
  if (await getIdentity()) await clearDeviceUserData();
}

/**
 * Confirms the stored identity with the server once per page load (single-flight; `force` re-checks).
 * Resolves quickly when offline. Never throws.
 */
export function ensureIdentityFresh(opts: { force?: boolean; timeoutMs?: number } = {}): Promise<IdentityRefresh> {
  if (confirmed && !opts.force) return Promise.resolve("confirmed");
  if (refreshing && !opts.force) return refreshing;
  const run = (async (): Promise<IdentityRefresh> => {
    if (typeof fetch === "undefined" || (typeof navigator !== "undefined" && navigator.onLine === false)) return "unreachable";
    const ctl = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = setTimeout(() => ctl?.abort(), opts.timeoutMs ?? 6000);
    try {
      const res = await fetch("/api/offline/bootstrap", { credentials: "same-origin", cache: "no-store", signal: ctl?.signal });
      if (res.status === 401) {
        await identitySignedOut();
        return "signed_out";
      }
      if (!res.ok) return "unreachable";
      const body = (await res.json()) as BootstrapPayload;
      if (!body?.identity?.userId || !body.identity.orgId) return "unreachable";
      await saveIdentity(body.identity);
      await saveBootstrap(body);
      confirmed = true;
      return "confirmed";
    } catch {
      return "unreachable";
    } finally {
      clearTimeout(timer);
    }
  })();
  refreshing = run;
  void run.finally(() => {
    if (refreshing === run) refreshing = null;
  });
  return run;
}

/** Logout: forget who was signed in and their project list. Queued captures are handled separately. */
export async function clearDeviceUserData(): Promise<void> {
  confirmed = false;
  const s = store();
  if (!s) return;
  await Promise.all([del("identity", s), del("projects", s), del("bootstrapAt", s), del("generatedAt", s)]).catch(() => undefined);
  changed();
}
