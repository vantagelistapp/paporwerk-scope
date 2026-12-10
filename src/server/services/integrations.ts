import "server-only";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/server/db";
import { customers, integrationConnections, integrationSyncLog, invoiceLines, invoicePayments, invoices } from "@/server/db/schema";
import { assertCan, can, type OrgContext } from "@/server/context";
import { owned } from "@/server/tenancy";
import { audit } from "@/server/audit";
import { forbidden, invalid } from "@/server/errors";
import { planFor } from "@/lib/plans";
import { randomToken } from "@/server/auth/crypto";
import { env } from "@/server/env";
import { PROVIDER_LABEL, type IntegrationProvider } from "@/server/integrations/config";
import { clearConnection, findConnection, isConnected, refreshTokenOf, storeConnection, updateSettings, type ConnectionRow } from "@/server/integrations/connections";
import { errorText, IntegrationError } from "@/server/integrations/errors";
import { newNonce, signState, verifyState, type StateCheck } from "@/server/integrations/oauth-state";
import { exchangeQboCode, qboApi, qboAuthorizeUrl, qboConfig, qboQuery, revokeQbo } from "@/server/integrations/quickbooks/client";
import { usableItems, type QboItem, type QboTaxMode } from "@/server/integrations/quickbooks/mapping";
import { qboSettings, queueQboSync } from "@/server/integrations/quickbooks/sync";
import { exchangeGoogleCode, gcalConfig, googleAuthorizeUrl, hasCalendarScope, identityFromIdToken, revokeGoogle } from "@/server/integrations/google/client";
import { gcalSettings, queueUserBackfill } from "@/server/integrations/google/sync";

/**
 * Integrations screen + OAuth connect / disconnect (More → Integrations).
 *
 * QuickBooks: org-level, Pro & Business plans, owner/admin connect and configure
 * (`integrations.manage`); the status is visible to roles that see money (`invoices.view`).
 * Google Calendar: per person, any role (`integrations.calendar`), every plan.
 */

const QBO: IntegrationProvider = "quickbooks";
const GCAL: IntegrationProvider = "google_calendar";

export type ConnState = "off" | "plan" | "not_connected" | "connected" | "needs_reauth";

function connState(c: ConnectionRow | null): ConnState {
  if (!c) return "not_connected";
  if (c.status === "connected" && c.refreshTokenEnc) return "connected";
  if (c.status === "needs_reauth") return "needs_reauth";
  return "not_connected";
}

export interface SyncLogView {
  id: string;
  entityType: string;
  entityId: string | null;
  entityLabel: string | null;
  action: string | null;
  status: string;
  attempt: number;
  error: string | null;
  at: Date;
  nextAttemptAt: Date | null;
}

async function recentLog(ctx: OrgContext, provider: IntegrationProvider, userId: string | null, limit = 12): Promise<SyncLogView[]> {
  const rows = await db
    .select()
    .from(integrationSyncLog)
    .where(and(eq(integrationSyncLog.orgId, ctx.orgId), eq(integrationSyncLog.provider, provider), userId ? eq(integrationSyncLog.userId, userId) : undefined))
    .orderBy(desc(integrationSyncLog.createdAt))
    .limit(limit);
  return rows.map((r) => ({ id: r.id, entityType: r.entityType, entityId: r.entityId, entityLabel: r.entityLabel, action: r.action, status: r.status, attempt: r.attempt, error: r.error, at: r.finishedAt ?? r.startedAt, nextAttemptAt: r.nextAttemptAt }));
}

export async function integrationsOverview(ctx: OrgContext) {
  assertCan(ctx, "integrations.view");
  const q = qboConfig();
  const g = gcalConfig();
  const canSeeQbo = can(ctx, "invoices.view");
  const manage = can(ctx, "integrations.manage");

  let quickbooks = null as null | {
    state: ConnState; environment: "sandbox" | "production"; setupIssue: string | null; canManage: boolean; planName: string;
    companyName: string | null; connectedAt: Date | null; lastSyncAt: Date | null; lastError: string | null; lastErrorAt: Date | null;
    settings: { itemId: string | null; itemName: string | null; incomeAccount: string | null; taxMode: QboTaxMode; autoSync: boolean; companyCountry: string | null };
    counts: { synced: number; failed: number; pending: number };
    log: SyncLogView[];
  };
  if (canSeeQbo) {
    const c = await findConnection(ctx.orgId, QBO, null);
    const planOk = planFor(ctx.plan).features.accountingSync;
    const state: ConnState = !q.enabled ? "off" : !planOk ? "plan" : connState(c);
    const s = c ? qboSettings(c) : {};
    let counts = { synced: 0, failed: 0, pending: 0 };
    if (c && state !== "off") {
      const [r] = await db.execute<{ synced: number; failed: number; pending: number }>(sql`
        with latest as (
          select distinct on (entity_id) entity_id, status from integration_sync_log
          where org_id = ${ctx.orgId} and provider = 'quickbooks' and entity_type = 'invoice' and entity_id is not null
          order by entity_id, created_at desc)
        select
          (select count(*)::int from invoices where org_id = ${ctx.orgId} and external_provider = 'quickbooks' and external_id is not null) as synced,
          (select count(*)::int from latest where status = 'failed') as failed,
          (select count(*)::int from latest where status in ('pending', 'retrying')) as pending`).then((x) => x.rows);
      counts = { synced: Number(r?.synced ?? 0), failed: Number(r?.failed ?? 0), pending: Number(r?.pending ?? 0) };
    }
    quickbooks = {
      state,
      environment: q.environment,
      setupIssue: manage && q.requested && !q.enabled ? q.disabledReason : null,
      canManage: manage,
      planName: planFor(ctx.plan).name,
      companyName: c?.externalAccountName ?? null,
      connectedAt: c?.connectedAt ?? null,
      lastSyncAt: c?.lastSyncAt ?? null,
      lastError: c?.lastError ?? null,
      lastErrorAt: c?.lastErrorAt ?? null,
      settings: { itemId: s.itemId ?? null, itemName: s.itemName ?? null, incomeAccount: s.incomeAccount ?? null, taxMode: s.taxMode ?? "send_total", autoSync: s.autoSync !== false, companyCountry: s.companyCountry ?? null },
      counts,
      log: c && state !== "off" ? await recentLog(ctx, QBO, null) : [],
    };
  }

  const gc = await findConnection(ctx.orgId, GCAL, ctx.userId);
  const gs = gc ? gcalSettings(gc) : {};
  const google = {
    state: (!g.enabled ? "off" : connState(gc)) as ConnState,
    setupIssue: manage && g.requested && !g.enabled ? g.disabledReason : null,
    canConnect: can(ctx, "integrations.calendar"),
    accountEmail: gc?.externalAccountName ?? null,
    calendarName: gs.calendarName ?? null,
    connectedAt: gc?.connectedAt ?? null,
    lastSyncAt: gc?.lastSyncAt ?? null,
    lastError: gc?.lastError ?? null,
    lastErrorAt: gc?.lastErrorAt ?? null,
    log: gc && g.enabled ? await recentLog(ctx, GCAL, ctx.userId) : [],
  };
  return { quickbooks, google };
}

/* ─────────── OAuth: start ─────────── */

function assertCanConnect(ctx: OrgContext, provider: IntegrationProvider) {
  if (provider === QBO) {
    assertCan(ctx, "integrations.manage", "Only owners and admins can connect QuickBooks.");
    if (!qboConfig().enabled) throw invalid("QuickBooks isn't switched on yet.");
    if (!planFor(ctx.plan).features.accountingSync) throw forbidden("QuickBooks sync is part of the Pro and Business plans.");
  } else {
    assertCan(ctx, "integrations.calendar");
    if (!gcalConfig().enabled) throw invalid("Google Calendar sync isn't switched on yet.");
  }
}

/**
 * Builds the provider's consent URL. Returns the cookie value to set (nonce + PKCE verifier).
 * `sessionId` = sha256 of the session token (sessions.id) — the callback must come back in it.
 */
export function startConnect(ctx: OrgContext, provider: IntegrationProvider, sessionId: string, loginHint?: string | null): { url: string; cookie: string } {
  assertCanConnect(ctx, provider);
  const nonce = newNonce();
  const { state } = signState({ p: provider, o: ctx.orgId, u: ctx.userId, s: sessionId, n: nonce }, env().APP_SECRET);
  if (provider === QBO) return { url: qboAuthorizeUrl(qboConfig(), state), cookie: `${nonce}.-` };
  const verifier = randomToken(48);
  return { url: googleAuthorizeUrl(gcalConfig(), state, verifier, loginHint), cookie: `${nonce}.${verifier}` };
}

export function checkState(raw: string | null, provider: IntegrationProvider, ctx: OrgContext, sessionId: string | null, cookieNonce: string | null): StateCheck {
  return verifyState(raw, { provider, sessionId, cookieNonce, orgId: ctx.orgId, userId: ctx.userId }, env().APP_SECRET);
}

/* ─────────── OAuth: complete ─────────── */

/** QuickBooks mappings point at one company: switching companies drops them (the new books know none of our ids). */
async function clearQboMappings(orgId: string) {
  const none = { externalProvider: null, externalId: null, externalSyncedAt: null };
  await db.transaction(async (tx) => {
    await tx.update(customers).set(none).where(and(eq(customers.orgId, orgId), eq(customers.externalProvider, QBO)));
    await tx.update(invoices).set({ ...none, externalSyncToken: null, externalSyncHash: null }).where(and(eq(invoices.orgId, orgId), eq(invoices.externalProvider, QBO)));
    await tx.update(invoicePayments).set(none).where(and(eq(invoicePayments.orgId, orgId), eq(invoicePayments.externalProvider, QBO)));
    await tx.update(invoiceLines).set({ externalLineId: null }).where(and(eq(invoiceLines.orgId, orgId), sql`${invoiceLines.externalLineId} is not null`));
  });
}

export async function completeQboConnect(ctx: OrgContext, p: { code: string; realmId: string }) {
  assertCanConnect(ctx, QBO);
  const realmId = z.string().regex(/^\d{1,30}$/, "Invalid QuickBooks company id").parse(p.realmId);
  const cfg = qboConfig();
  const tokens = await exchangeQboCode(cfg, p.code);
  const { row, previous } = await storeConnection({
    orgId: ctx.orgId, provider: QBO, userId: null, connectedBy: ctx.userId, tokens, externalAccountId: realmId, externalAccountName: null, environment: cfg.environment,
  });
  if (previous?.externalAccountId && previous.externalAccountId !== realmId) {
    await clearQboMappings(ctx.orgId);
    await updateSettings(row, { itemId: null, itemName: null, incomeAccount: null });
  }
  // Company name / country / home currency for the screen and the tax + currency checks.
  let companyName: string | null = null;
  try {
    const info = await qboApi<{ CompanyInfo?: { CompanyName?: string; Country?: string } }>(cfg, row, "GET", `companyinfo/${realmId}`);
    companyName = info.CompanyInfo?.CompanyName ?? null;
    const prefs = await qboQuery<{ QueryResponse?: { Preferences?: { CurrencyPrefs?: { HomeCurrency?: { value?: string } } }[] } }>(cfg, row, "select * from Preferences").catch(() => null);
    await updateSettings(row, { companyCountry: info.CompanyInfo?.Country ?? null, homeCurrency: prefs?.QueryResponse?.Preferences?.[0]?.CurrencyPrefs?.HomeCurrency?.value ?? null });
    await db.update(integrationConnections).set({ externalAccountName: companyName }).where(eq(integrationConnections.id, row.id));
  } catch (e) {
    console.warn("[integrations] QuickBooks company info failed", errorText(e));
  }
  await audit(ctx, "integration.connect", { type: "integration", id: row.id }, { provider: QBO, environment: cfg.environment, realmId, companyName, switchedCompany: !!previous?.externalAccountId && previous.externalAccountId !== realmId });
  return { companyName };
}

export async function completeGoogleConnect(ctx: OrgContext, p: { code: string; verifier: string }) {
  assertCanConnect(ctx, GCAL);
  const cfg = gcalConfig();
  const tokens = await exchangeGoogleCode(cfg, p.code, p.verifier);
  if (!hasCalendarScope(tokens.scopes)) {
    if (tokens.refreshToken) await revokeGoogle(cfg, tokens.refreshToken);
    throw new IntegrationError("Calendar access wasn't allowed. Connect again and tick the calendar permission.", { retryable: false, code: "scope" });
  }
  const who = identityFromIdToken(tokens.idToken, cfg.clientId!);
  const { row } = await storeConnection({ orgId: ctx.orgId, provider: GCAL, userId: ctx.userId, connectedBy: ctx.userId, tokens, externalAccountId: who?.sub ?? null, externalAccountName: who?.email ?? null });
  await audit(ctx, "integration.connect", { type: "integration", id: row.id }, { provider: GCAL, account: who?.email ?? null });
  await queueUserBackfill(ctx.orgId, ctx.userId);
  return { email: who?.email ?? null };
}

/* ─────────── Disconnect ─────────── */

/** Revokes the tokens at the provider (best effort), clears them here and stops syncing. */
export async function disconnect(ctx: OrgContext, provider: IntegrationProvider) {
  if (provider === QBO) assertCan(ctx, "integrations.manage", "Only owners and admins can disconnect QuickBooks.");
  else assertCan(ctx, "integrations.calendar");
  const c = await findConnection(ctx.orgId, provider, provider === QBO ? null : ctx.userId);
  if (!c || c.status === "disconnected") return { revoked: false };
  const token = refreshTokenOf(c);
  let revoked = false;
  if (token) revoked = provider === QBO ? await revokeQbo(qboConfig(), token) : await revokeGoogle(gcalConfig(), token);
  await clearConnection(c, "disconnected");
  await audit(ctx, "integration.disconnect", { type: "integration", id: c.id }, { provider, revoked });
  return { revoked };
}

/**
 * Account deletion: revoke and clear every connection that is going away — all connections of the
 * organizations being deleted (QuickBooks and everyone's Google Calendar there) plus this person's
 * own Google Calendar connections in companies they leave. Provider revocation is best effort (the
 * tokens are wiped here either way). System-level: callers have already authorised the deletion.
 */
export async function revokeConnectionsForDeletion(p: { userId: string; deleteOrgIds: string[] }): Promise<{ cleared: number; revoked: number }> {
  const rows = await db
    .select()
    .from(integrationConnections)
    .where(
      and(
        sql`${integrationConnections.status} <> 'disconnected'`,
        p.deleteOrgIds.length
          ? sql`(${inArray(integrationConnections.orgId, p.deleteOrgIds)} or ${eq(integrationConnections.userId, p.userId)})`
          : eq(integrationConnections.userId, p.userId),
      ),
    );
  let revoked = 0;
  for (const c of rows) {
    const token = refreshTokenOf(c);
    if (token && (c.provider === QBO ? await revokeQbo(qboConfig(), token) : await revokeGoogle(gcalConfig(), token))) revoked++;
    await clearConnection(c, "disconnected");
  }
  return { cleared: rows.length, revoked };
}

/* ─────────── QuickBooks settings + sync ─────────── */

async function qboConn(ctx: OrgContext) {
  const c = await findConnection(ctx.orgId, QBO, null);
  if (!qboConfig().enabled || !isConnected(c)) throw invalid("QuickBooks isn't connected.");
  if (!planFor(ctx.plan).features.accountingSync) throw forbidden("QuickBooks sync is part of the Pro and Business plans.");
  return c;
}

export async function listQboItems(ctx: OrgContext): Promise<QboItem[]> {
  assertCan(ctx, "integrations.manage");
  const c = await qboConn(ctx);
  const r = await qboQuery(qboConfig(), c, "select * from Item where Active = true maxresults 1000");
  return usableItems(r);
}

export const QboSettingsInput = z.object({
  itemId: z.string().trim().min(1, "Choose a product or service").max(40),
  taxMode: z.enum(["send_total", "qbo_calculates"]).default("send_total"),
  autoSync: z.boolean().default(true),
});

export async function saveQboSettings(ctx: OrgContext, input: z.input<typeof QboSettingsInput>) {
  assertCan(ctx, "integrations.manage");
  const d = QboSettingsInput.parse(input);
  const c = await qboConn(ctx);
  const item = (await listQboItems(ctx)).find((i) => i.id === d.itemId);
  if (!item) throw invalid("That product or service isn't in QuickBooks (or isn't active). Pick another one.");
  await updateSettings(c, { itemId: item.id, itemName: item.name, incomeAccount: item.incomeAccount, taxMode: d.taxMode, autoSync: d.autoSync });
  await audit(ctx, "integration.settings", { type: "integration", id: c.id }, { provider: QBO, itemId: item.id, itemName: item.name, taxMode: d.taxMode, autoSync: d.autoSync });
  return { itemName: item.name };
}

export async function syncNow(ctx: OrgContext, provider: IntegrationProvider) {
  if (provider === QBO) {
    assertCan(ctx, "integrations.manage");
    await qboConn(ctx);
    await queueQboSync(ctx.orgId, "all", undefined, { ignoreAutoSync: true });
  } else {
    assertCan(ctx, "integrations.calendar");
    const c = await findConnection(ctx.orgId, GCAL, ctx.userId);
    if (!gcalConfig().enabled || !isConnected(c)) throw invalid("Google Calendar isn't connected.");
    await queueUserBackfill(ctx.orgId, ctx.userId);
  }
  await audit(ctx, "integration.sync_now", { type: "integration", id: ctx.orgId }, { provider });
}

/** "Sync failed — retry" on an invoice page. */
export async function retryInvoiceSync(ctx: OrgContext, invoiceId: string) {
  assertCan(ctx, "integrations.sync");
  const inv = await owned(ctx, invoices, invoiceId, "Invoice");
  await qboConn(ctx);
  if (inv.status === "draft") throw invalid("Send the invoice first — drafts aren't synced.");
  await queueQboSync(ctx.orgId, "invoice", inv.id, { force: true, ignoreAutoSync: true });
  const pays = await db.select({ id: invoicePayments.id }).from(invoicePayments).where(and(eq(invoicePayments.orgId, ctx.orgId), eq(invoicePayments.invoiceId, inv.id), isNull(invoicePayments.externalId), eq(invoicePayments.status, "recorded")));
  for (const p of pays) await queueQboSync(ctx.orgId, "payment", p.id, { ignoreAutoSync: true });
  await audit(ctx, "integration.retry", { type: "invoice", id: inv.id }, { provider: QBO, projectId: inv.projectId, number: inv.number });
}

export type InvoiceSyncState = "synced" | "warning" | "failed" | "pending" | "not_synced" | "draft";

/** Badge for one invoice; null when QuickBooks isn't in play for this org / person. */
export async function invoiceSyncStatus(ctx: OrgContext, invoiceId: string): Promise<null | { state: InvoiceSyncState; at: Date | null; error: string | null; canRetry: boolean; environment: string | null }> {
  if (!can(ctx, "invoices.view") || !qboConfig().enabled || !planFor(ctx.plan).features.accountingSync) return null;
  const c = await findConnection(ctx.orgId, QBO, null);
  if (!c || c.status === "disconnected") return null;
  const inv = await owned(ctx, invoices, invoiceId, "Invoice");
  const [last] = await db
    .select()
    .from(integrationSyncLog)
    .where(and(eq(integrationSyncLog.orgId, ctx.orgId), eq(integrationSyncLog.provider, QBO), eq(integrationSyncLog.entityType, "invoice"), eq(integrationSyncLog.entityId, inv.id), inArray(integrationSyncLog.status, ["pending", "retrying", "failed", "success", "warning", "skipped"])))
    .orderBy(desc(integrationSyncLog.createdAt))
    .limit(1);
  const canRetry = can(ctx, "integrations.sync") && isConnected(c);
  const base = { canRetry, environment: c.environment };
  if (inv.status === "draft") return { state: "draft", at: null, error: null, ...base };
  if (last?.status === "failed") return { state: "failed", at: last.finishedAt ?? last.startedAt, error: last.error, ...base };
  if (last && (last.status === "pending" || last.status === "retrying")) return { state: "pending", at: last.nextAttemptAt, error: last.status === "retrying" ? last.error : null, ...base };
  if (inv.externalProvider === QBO && inv.externalId) return { state: last?.status === "warning" ? "warning" : "synced", at: inv.externalSyncedAt, error: last?.status === "warning" ? last.error : null, ...base };
  return { state: "not_synced", at: null, error: null, ...base };
}

export const integrationLabel = (p: IntegrationProvider) => PROVIDER_LABEL[p];
