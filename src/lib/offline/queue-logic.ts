/**
 * Pure (IndexedDB-free) rules of the offline capture queue, shared by the queue module, the UI and
 * unit tests. The service worker (public/sw.js) mirrors `classifyStatus` and `ownerMatches`; keep
 * them in sync.
 */

export type UploadKind = "audio" | "photo" | "note" | "measurement";

/** Who was signed in on this device when a capture was saved. */
export interface QueueOwner {
  userId: string;
  orgId: string;
}

/** Form fields stamped on every queued capture; the server rejects a mismatch with the session (403). */
export const QUEUE_USER_FIELD = "queueUserId";
export const QUEUE_ORG_FIELD = "queueOrgId";

/** Background Sync tag (Chromium only; the online/visibility/interval flush is the baseline everywhere). */
export const SYNC_TAG = "scope-upload-queue";

/** Error `code` the capture endpoints answer (403) when the stamped owner isn't the signed-in account. */
export const QUEUE_OWNER_CODE = "queue_owner";

/** Web Locks names (tabs and the service worker): one flush at a time, one send per item. */
export const FLUSH_LOCK = "paporwerk-scope-queue-flush";
export const itemLock = (id: string) => `paporwerk-scope-queue-item:${id}`;

export type ResponseClass = "done" | "retry" | "rejected";
export type ResponseOutcome = ResponseClass | "held";

/**
 * What to do with a queued item after the server answered `status`:
 *  - 2xx, 409 → done (removed). Endpoints answer a replayed clientId with 200 `{duplicate:true}`.
 *  - 401 (signed out), 408, 429, 5xx → retry later, kept pending.
 *  - other 4xx (validation, permission, wrong account) → rejected: kept for the user to retry or discard.
 */
export function classifyStatus(status: number): ResponseClass {
  if ((status >= 200 && status < 300) || status === 409) return "done";
  if (status === 401 || status === 408 || status === 429 || status >= 500 || status === 0) return "retry";
  return "rejected";
}

/**
 * Like `classifyStatus`, with the error code of the JSON body: a 403 `queue_owner` means this device
 * thinks a different account is signed in than the server does. That item is not wrong, it just
 * belongs to someone else: it is "held" (kept pending, never marked rejected) and syncs once its
 * owner signs back in on this device.
 */
export function classifyResponse(status: number, code?: string | null): ResponseOutcome {
  if (status === 403 && code === QUEUE_OWNER_CODE) return "held";
  return classifyStatus(status);
}

/**
 * May this device send an item for the current identity? Unstamped items (saved before owners were
 * recorded) are sent as before. Stamped items are held back unless the same user AND org is signed in;
 * with nobody known to be signed in (e.g. after logout), they wait.
 */
export function ownerMatches(owner: QueueOwner | null | undefined, identity: QueueOwner | null | undefined): boolean {
  if (!owner) return true;
  if (!identity) return false;
  return owner.userId === identity.userId && owner.orgId === identity.orgId;
}

/** Fields with the owner stamp added (never overrides an existing stamp). */
export function stampOwner(fields: Record<string, string>, owner: QueueOwner | null | undefined): Record<string, string> {
  if (!owner) return { ...fields };
  return { [QUEUE_USER_FIELD]: owner.userId, [QUEUE_ORG_FIELD]: owner.orgId, ...fields };
}

export interface CountableItem {
  id: string;
  status: "pending" | "rejected";
  owner?: QueueOwner | null;
  createdAt: number;
}

export interface QueueCounts {
  /** Waiting to upload (current account). */
  pending: number;
  /** Server refused; needs the user (current account). */
  rejected: number;
  /** Saved on this device by another account (or while signed out) — not sent for this session. */
  held: number;
}

export function countQueue(items: readonly CountableItem[], identity: QueueOwner | null | undefined): QueueCounts {
  const c: QueueCounts = { pending: 0, rejected: 0, held: 0 };
  for (const i of items) {
    if (!ownerMatches(i.owner, identity)) c.held++;
    else if (i.status === "rejected") c.rejected++;
    else c.pending++;
  }
  return c;
}

/** Items a flush should send now, oldest first. */
export function flushable<T extends CountableItem>(items: readonly T[], identity: QueueOwner | null | undefined, inFlight: ReadonlySet<string> = new Set()): T[] {
  return items.filter((i) => i.status === "pending" && !inFlight.has(i.id) && ownerMatches(i.owner, identity)).sort((a, b) => a.createdAt - b.createdAt);
}

export type SyncState = "synced" | "syncing" | "waiting" | "offline" | "attention";

/** One calm status for indicators. Rejected items win (they need the user); then activity; then connectivity. */
export function syncState(s: { pending: number; rejected: number; flushing: boolean; online: boolean }): SyncState {
  if (s.rejected > 0) return "attention";
  if (s.pending > 0 && s.flushing && s.online) return "syncing";
  if (s.pending > 0) return s.online ? "waiting" : "offline";
  return "synced";
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function syncLabel(s: { pending: number; rejected: number; flushing: boolean; online: boolean }): string {
  switch (syncState(s)) {
    case "attention":
      return `${plural(s.rejected, "item")} couldn’t upload`;
    case "syncing":
      return `Syncing ${plural(s.pending, "item")}…`;
    case "waiting":
      return `${plural(s.pending, "item")} waiting to sync`;
    case "offline":
      return `${plural(s.pending, "item")} waiting to sync · offline`;
    default:
      return "All synced";
  }
}

export const KIND_LABEL: Record<UploadKind, string> = { audio: "Voice note", photo: "Photo", note: "Typed note", measurement: "Measurement" };
