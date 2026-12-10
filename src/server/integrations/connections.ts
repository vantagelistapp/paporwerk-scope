import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import { db, type DbOrTx } from "@/server/db";
import { integrationConnections, integrationSyncLog } from "@/server/db/schema";
import { notify, membersWith } from "@/server/services/notifications";
import type { IntegrationProvider } from "./config";
import { decryptToken, encryptToken, tokenAad, TokenDecryptError, tokenKeys } from "./crypto";
import { errorText, IntegrationError, ReauthRequiredError } from "./errors";

/**
 * Connection storage and token lifecycle shared by QuickBooks and Google Calendar.
 *
 * Refresh locking: an access token is refreshed inside a transaction holding a Postgres advisory
 * lock on the connection (`pg_advisory_xact_lock`). A second job (any process) that needs a token
 * at the same moment waits on the lock, then re-reads the row and finds the token the first one just
 * stored, so the refresh token is used exactly once. That matters for Intuit, which rotates refresh
 * tokens and may revoke the whole chain if an old one is replayed.
 */
export type ConnectionRow = typeof integrationConnections.$inferSelect;

export interface TokenSet {
  accessToken: string;
  /** Absent when the provider keeps the old refresh token (Google usually does on refresh). */
  refreshToken?: string | null;
  expiresInSec: number;
  refreshExpiresInSec?: number | null;
  scopes?: string | null;
}

/** Refresh margin: a token with less than this left is refreshed before use. */
const EARLY_REFRESH_MS = 120_000;

export async function withAdvisoryLock<T>(key: string, fn: (tx: DbOrTx) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
    return fn(tx);
  });
}

const ownerCond = (userId: string | null) => (userId ? eq(integrationConnections.userId, userId) : isNull(integrationConnections.userId));

export async function findConnection(orgId: string, provider: IntegrationProvider, userId: string | null, tx: DbOrTx = db): Promise<ConnectionRow | null> {
  const [c] = await tx.select().from(integrationConnections).where(and(eq(integrationConnections.orgId, orgId), eq(integrationConnections.provider, provider), ownerCond(userId))).limit(1);
  return c ?? null;
}

export const isConnected = (c: ConnectionRow | null | undefined): c is ConnectionRow => !!c && c.status === "connected" && !!c.refreshTokenEnc;

function tokenColumns(id: string, t: TokenSet, now: Date, keepRefreshEnc: string | null) {
  return {
    accessTokenEnc: encryptToken(t.accessToken, tokenAad(id, "access")),
    refreshTokenEnc: t.refreshToken ? encryptToken(t.refreshToken, tokenAad(id, "refresh")) : keepRefreshEnc,
    accessTokenExpiresAt: new Date(now.getTime() + Math.max(60, t.expiresInSec) * 1000),
    ...(t.refreshExpiresInSec ? { refreshTokenExpiresAt: new Date(now.getTime() + t.refreshExpiresInSec * 1000) } : {}),
    tokenRefreshedAt: now,
    keyId: tokenKeys()[0].id,
  };
}

/** Creates or re-activates the (org, provider, user) connection with fresh tokens. */
export async function storeConnection(p: {
  orgId: string;
  provider: IntegrationProvider;
  userId: string | null;
  connectedBy: string;
  tokens: TokenSet;
  externalAccountId: string | null;
  externalAccountName: string | null;
  environment?: string | null;
  settings?: Record<string, unknown>;
}): Promise<{ row: ConnectionRow; previous: ConnectionRow | null }> {
  return withAdvisoryLock(`integration-connect:${p.orgId}:${p.provider}:${p.userId ?? "org"}`, async (tx) => {
    const previous = await findConnection(p.orgId, p.provider, p.userId, tx);
    const id = previous?.id ?? randomUUID();
    const now = new Date();
    if (!p.tokens.refreshToken) throw new IntegrationError("The provider didn't return a refresh token. Try connecting again.", { retryable: false });
    const values = {
      status: "connected",
      externalAccountId: p.externalAccountId,
      externalAccountName: p.externalAccountName,
      environment: p.environment ?? null,
      scopes: p.tokens.scopes ?? null,
      ...tokenColumns(id, p.tokens, now, null),
      settings: { ...((previous?.settings as Record<string, unknown>) ?? {}), ...(p.settings ?? {}) },
      connectedBy: p.connectedBy,
      connectedAt: now,
      disconnectedAt: null,
      lastError: null,
      lastErrorAt: null,
      updatedAt: now,
    };
    const [row] = previous
      ? await tx.update(integrationConnections).set(values).where(eq(integrationConnections.id, id)).returning()
      : await tx.insert(integrationConnections).values({ id, orgId: p.orgId, provider: p.provider, userId: p.userId, ...values }).returning();
    return { row, previous };
  });
}

export async function updateSettings(conn: Pick<ConnectionRow, "id">, patch: Record<string, unknown>, tx: DbOrTx = db) {
  await tx
    .update(integrationConnections)
    .set({ settings: sql`${integrationConnections.settings} || ${JSON.stringify(patch)}::jsonb`, updatedAt: new Date() })
    .where(eq(integrationConnections.id, conn.id));
}

/**
 * A usable access token for `conn`, refreshing it under the advisory lock when it is (nearly)
 * expired or when `force` is set (the API just answered 401 for `staleAccessToken`).
 */
export async function accessTokenFor(
  conn: Pick<ConnectionRow, "id">,
  refresh: (refreshToken: string) => Promise<TokenSet>,
  opts: { force?: boolean; staleAccessToken?: string; now?: () => Date } = {},
): Promise<string> {
  const now = opts.now ?? (() => new Date());
  const read = async (tx: DbOrTx) => {
    const [c] = await tx.select().from(integrationConnections).where(eq(integrationConnections.id, conn.id)).limit(1);
    if (!c || c.status !== "connected" || !c.refreshTokenEnc) throw new ReauthRequiredError("Not connected.");
    return c;
  };
  const usable = (c: ConnectionRow) => {
    if (!c.accessTokenEnc || !c.accessTokenExpiresAt || c.accessTokenExpiresAt.getTime() - now().getTime() < EARLY_REFRESH_MS) return null;
    const tok = decryptToken(c.accessTokenEnc, tokenAad(c.id, "access"));
    if (opts.force && (!opts.staleAccessToken || tok === opts.staleAccessToken)) return null;
    return tok;
  };
  try {
    const fast = usable(await read(db));
    if (fast) return fast;
    return await withAdvisoryLock(`integration-token:${conn.id}`, async (tx) => {
      const c = await read(tx);
      const again = usable(c); // another job refreshed while we waited for the lock
      if (again) return again;
      const rt = decryptToken(c.refreshTokenEnc!, tokenAad(c.id, "refresh"));
      const t = await refresh(rt);
      const at = now();
      await tx.update(integrationConnections).set({ ...tokenColumns(c.id, t, at, c.refreshTokenEnc), ...(t.scopes ? { scopes: t.scopes } : {}), updatedAt: at }).where(eq(integrationConnections.id, c.id));
      return t.accessToken;
    });
  } catch (e) {
    if (e instanceof TokenDecryptError) throw new ReauthRequiredError("Stored credentials can't be decrypted (the encryption key changed). Reconnect to resume syncing.");
    throw e;
  }
}

/** Decrypted refresh token (for revoking on disconnect); null when missing or undecryptable. */
export function refreshTokenOf(c: ConnectionRow): string | null {
  if (!c.refreshTokenEnc) return null;
  try {
    return decryptToken(c.refreshTokenEnc, tokenAad(c.id, "refresh"));
  } catch {
    return null;
  }
}

/** Clears tokens and marks the connection disconnected (after the caller revoked them). */
export async function clearConnection(c: Pick<ConnectionRow, "id">, status: "disconnected" | "needs_reauth", error: string | null = null) {
  const now = new Date();
  await db
    .update(integrationConnections)
    .set({
      status,
      accessTokenEnc: null,
      refreshTokenEnc: null,
      accessTokenExpiresAt: null,
      refreshTokenExpiresAt: null,
      ...(status === "disconnected" ? { disconnectedAt: now, lastError: null, lastErrorAt: null } : { lastError: error, lastErrorAt: now }),
      updatedAt: now,
    })
    .where(eq(integrationConnections.id, c.id));
}

/** Refresh token rejected: tokens are useless — clear them and tell whoever can reconnect. */
export async function markNeedsReauth(c: ConnectionRow, message: string) {
  await clearConnection(c, "needs_reauth", message);
  const label = c.provider === "quickbooks" ? "QuickBooks" : "Google Calendar";
  const to = c.userId ? [c.userId] : await membersWith(c.orgId, "integrations.manage");
  await notify({ orgId: c.orgId }, to, {
    kind: "integration.reauth",
    title: `${label} needs to be reconnected`,
    body: `Syncing to ${label} stopped: ${message}`,
    link: "/app/more/integrations",
    dedupeKey: `integration.reauth:${c.id}:${new Date().toISOString().slice(0, 10)}`,
  }).catch((e) => console.error("[integrations] reauth notification failed", e));
}

export async function touchConnection(c: Pick<ConnectionRow, "id">, ok: boolean, error?: string | null) {
  const now = new Date();
  await db
    .update(integrationConnections)
    .set(ok ? { lastSyncAt: now, lastError: null, lastErrorAt: null } : { lastError: (error ?? "").slice(0, 1000), lastErrorAt: now })
    .where(eq(integrationConnections.id, c.id));
}

/* ─────────── Sync log ─────────── */

export type SyncStatus = "pending" | "success" | "warning" | "retrying" | "failed" | "skipped";
export interface SyncLogInput {
  orgId: string;
  connectionId: string | null;
  provider: IntegrationProvider;
  userId?: string | null;
  entityType: string;
  entityId?: string | null;
  entityLabel?: string | null;
  action?: string | null;
  attempt?: number;
}

export async function logStart(i: SyncLogInput): Promise<string> {
  const [r] = await db
    .insert(integrationSyncLog)
    .values({ orgId: i.orgId, connectionId: i.connectionId, provider: i.provider, userId: i.userId ?? null, entityType: i.entityType, entityId: i.entityId ?? null, entityLabel: i.entityLabel?.slice(0, 200) ?? null, action: i.action ?? null, attempt: i.attempt ?? 1, status: "pending" })
    .returning({ id: integrationSyncLog.id });
  return r.id;
}

export async function logFinish(id: string, status: SyncStatus, extra: { error?: unknown; externalId?: string | null; action?: string | null; nextAttemptAt?: Date | null; label?: string | null } = {}) {
  await db
    .update(integrationSyncLog)
    .set({
      status,
      finishedAt: new Date(),
      ...(extra.error !== undefined ? { error: extra.error === null ? null : errorText(extra.error) } : {}),
      ...(extra.externalId !== undefined ? { externalId: extra.externalId } : {}),
      ...(extra.action ? { action: extra.action } : {}),
      ...(extra.label ? { entityLabel: extra.label.slice(0, 200) } : {}),
      nextAttemptAt: extra.nextAttemptAt ?? null,
    })
    .where(eq(integrationSyncLog.id, id));
}
