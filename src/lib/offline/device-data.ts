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

/** Logout: forget who was signed in and their project list. Queued captures are handled separately. */
export async function clearDeviceUserData(): Promise<void> {
  const s = store();
  if (!s) return;
  await Promise.all([del("identity", s), del("projects", s), del("bootstrapAt", s), del("generatedAt", s)]).catch(() => undefined);
  changed();
}
