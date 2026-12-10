import "server-only";
import { createHash } from "node:crypto";
import { and, asc, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { db } from "@/server/db";
import { customers, invoiceLines, invoicePayments, invoices, organizations, projects } from "@/server/db/schema";
import { enqueue, kickJobs, registerJob } from "@/server/jobs";
import { membersWith, notify } from "@/server/services/notifications";
import { planFor } from "@/lib/plans";
import { formatMoney } from "@/lib/calc/decimal";
import { MAX_SYNC_ATTEMPTS, retryDelayMs, type QboConfig } from "../config";
import { findConnection, isConnected, logFinish, logStart, markNeedsReauth, touchConnection, withAdvisoryLock, type ConnectionRow, type SyncStatus } from "../connections";
import { errorText, IntegrationError, isRetryable, ReauthRequiredError } from "../errors";
import { qboApi, QboApiError, qboConfig, qboQuery } from "./client";
import {
  buildCustomerPayload, buildInvoicePayload, buildInvoiceVoidPayload, buildPaymentPayload, buildPaymentVoidPayload, MappingError, qboDisplayName, qboJson, qboQuote, qboRequestId, totalsDiffer,
  type QboTaxMode,
} from "./mapping";

/**
 * One-way push Paporwerk → QuickBooks Online: customers (matched by display name, then email,
 * before creating), invoices (create / update with SyncToken / void), payments (applied to the
 * invoice; a removed payment is voided). Nothing is ever deleted in QuickBooks.
 *
 * Runs in the job queue (`qbo.sync`). All sync for one org is serialised by an advisory lock, so a
 * payment job never races the invoice it depends on. Each record attempt writes an
 * integration_sync_log row. Retryable failures (network, 5xx, 429 — honouring Retry-After) are
 * re-queued with exponential backoff up to MAX_SYNC_ATTEMPTS; others fail at once with a message
 * the office can act on. Writes carry a deterministic `requestid` so a retried create is never
 * duplicated in QuickBooks.
 */
export const QBO_JOB = "qbo.sync";
const PROVIDER = "quickbooks";

export interface QboSettings {
  itemId?: string | null;
  itemName?: string | null;
  incomeAccount?: string | null;
  taxMode?: QboTaxMode;
  autoSync?: boolean;
  companyCountry?: string | null;
  homeCurrency?: string | null;
}
export const qboSettings = (c: Pick<ConnectionRow, "settings">): QboSettings => (c.settings ?? {}) as QboSettings;

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

type Outcome = { status: SyncStatus; externalId?: string | null; action?: string; note?: string | null };

/* ─────────── Customers ─────────── */

interface QboCustomer { Id: string; DisplayName?: string; PrimaryEmailAddr?: { Address?: string } }

async function findQboCustomer(cfg: QboConfig, conn: ConnectionRow, displayName: string, email: string | null): Promise<QboCustomer | null> {
  const byName = await qboQuery<{ QueryResponse?: { Customer?: QboCustomer[] } }>(cfg, conn, `select Id, DisplayName, PrimaryEmailAddr from Customer where DisplayName = ${qboQuote(displayName)}`);
  if (byName.QueryResponse?.Customer?.[0]) return byName.QueryResponse.Customer[0];
  if (email) {
    try {
      const byEmail = await qboQuery<{ QueryResponse?: { Customer?: QboCustomer[] } }>(cfg, conn, `select Id, DisplayName, PrimaryEmailAddr from Customer where PrimaryEmailAddr = ${qboQuote(email)}`);
      if (byEmail.QueryResponse?.Customer?.[0]) return byEmail.QueryResponse.Customer[0];
    } catch (e) {
      if (!(e instanceof QboApiError) || e.retryable) throw e; // an unsupported filter is not fatal: create instead
    }
  }
  return null;
}

/** QBO customer id for an invoice's client: stored mapping → match → create. */
export async function ensureQboCustomer(cfg: QboConfig, conn: ConnectionRow, inv: typeof invoices.$inferSelect): Promise<string> {
  const billTo = (inv.billTo ?? {}) as { name?: string; company?: string; email?: string; phone?: string; addressLine1?: string; city?: string; region?: string; postalCode?: string };
  const [cust] = inv.customerId ? await db.select().from(customers).where(and(eq(customers.orgId, inv.orgId), eq(customers.id, inv.customerId))).limit(1) : [];
  if (cust?.externalProvider === PROVIDER && cust.externalId) return cust.externalId;
  const src = cust ?? (billTo.name ? { id: null, ...billTo, name: billTo.name } : null);
  if (!src || !src.name) throw new MappingError("This invoice has no client. Add a customer (Bill to) before syncing to QuickBooks.");
  const displayName = qboDisplayName(src.name);
  const logId = await logStart({ orgId: inv.orgId, connectionId: conn.id, provider: PROVIDER, entityType: "customer", entityId: cust?.id ?? null, entityLabel: src.name, action: "match" });
  try {
    let found = await findQboCustomer(cfg, conn, displayName, src.email ?? null);
    let action = "match";
    if (!found) {
      action = "create";
      const create = async (name: string) =>
        (await qboApi<{ Customer: QboCustomer }>(cfg, conn, "POST", "customer", { body: buildCustomerPayload(src, { displayName: name }), requestId: qboRequestId(["customer", inv.orgId, cust?.id ?? inv.id, name], sha) })).Customer;
      try {
        found = await create(displayName);
      } catch (e) {
        // 6240: the name is taken by a vendor / employee (names are unique across all three lists).
        if (e instanceof QboApiError && e.fault?.code === "6240") found = await create(qboDisplayName(src.name, (cust?.id ?? inv.id).slice(0, 6)));
        else throw e;
      }
    }
    if (cust) {
      // Several of our customers may legitimately match one QBO customer: store the mapping only if it's free.
      const [taken] = await db.select({ id: customers.id }).from(customers).where(and(eq(customers.orgId, inv.orgId), eq(customers.externalProvider, PROVIDER), eq(customers.externalId, found.Id))).limit(1);
      if (!taken || taken.id === cust.id) await db.update(customers).set({ externalProvider: PROVIDER, externalId: found.Id, externalSyncedAt: new Date() }).where(and(eq(customers.orgId, inv.orgId), eq(customers.id, cust.id)));
    }
    await logFinish(logId, "success", { externalId: found.Id, action });
    return found.Id;
  } catch (e) {
    await logFinish(logId, "failed", { error: e });
    throw e;
  }
}

/* ─────────── Invoices ─────────── */

interface QboInvoice { Id: string; SyncToken: string; TotalAmt?: number; Line?: { Id?: string; DetailType?: string }[] }

async function loadInvoice(orgId: string, invoiceId: string) {
  const [inv] = await db.select().from(invoices).where(and(eq(invoices.orgId, orgId), eq(invoices.id, invoiceId))).limit(1);
  if (!inv) return null;
  const lines = await db.select().from(invoiceLines).where(and(eq(invoiceLines.orgId, orgId), eq(invoiceLines.invoiceId, inv.id))).orderBy(asc(invoiceLines.sortOrder), asc(invoiceLines.createdAt));
  const [p] = await db.select({ name: projects.name }).from(projects).where(and(eq(projects.orgId, orgId), eq(projects.id, inv.projectId))).limit(1);
  return { inv, lines, projectName: p?.name ?? "" };
}

async function currentQboInvoice(cfg: QboConfig, conn: ConnectionRow, id: string): Promise<QboInvoice> {
  try {
    return (await qboApi<{ Invoice: QboInvoice }>(cfg, conn, "GET", `invoice/${encodeURIComponent(id)}`)).Invoice;
  } catch (e) {
    if (e instanceof QboApiError && (e.fault?.code === "610" || e.opts.status === 404))
      throw new IntegrationError("This invoice was deleted in QuickBooks. Paporwerk doesn't re-create deleted invoices automatically — record it in QuickBooks by hand or contact support.", { retryable: false, code: "deleted" });
    throw e;
  }
}

/** Pushes one invoice. Drafts are skipped; void invoices are voided in QBO (if they were synced). */
export async function pushInvoice(cfg: QboConfig, conn: ConnectionRow, invoiceId: string, opts: { force?: boolean } = {}): Promise<Outcome & { label: string }> {
  const data = await loadInvoice(conn.orgId, invoiceId);
  if (!data) return { status: "skipped", note: "Invoice no longer exists", label: "Invoice" };
  const { inv, lines } = data;
  const label = inv.number;
  if (inv.status === "void") {
    if (!inv.externalId || inv.externalProvider !== PROVIDER) return { status: "skipped", action: "void", note: "Never synced; nothing to void", label };
    if (inv.externalSyncHash === "void") return { status: "skipped", action: "void", externalId: inv.externalId, label };
    const cur = await currentQboInvoice(cfg, conn, inv.externalId);
    const r = await qboApi<{ Invoice: QboInvoice }>(cfg, conn, "POST", "invoice", { query: { operation: "void" }, body: buildInvoiceVoidPayload(cur.Id, cur.SyncToken), requestId: qboRequestId(["invoice-void", inv.id, cur.SyncToken], sha) });
    await db.update(invoices).set({ externalSyncToken: r.Invoice?.SyncToken ?? cur.SyncToken, externalSyncedAt: new Date(), externalSyncHash: "void" }).where(and(eq(invoices.orgId, inv.orgId), eq(invoices.id, inv.id)));
    return { status: "success", action: "void", externalId: inv.externalId, label };
  }
  if (inv.status === "draft") return { status: "skipped", note: "Drafts aren't synced until they're sent", label };
  const s = qboSettings(conn);
  if (!s.itemId) throw new MappingError("Choose the QuickBooks product/service for invoice lines (More → Integrations → QuickBooks) before syncing.");
  const customerId = await ensureQboCustomer(cfg, conn, inv);
  const payload = buildInvoicePayload(
    { number: inv.number, issueDate: inv.issueDate, dueDate: inv.dueDate, currency: inv.currency, notes: inv.notes, title: inv.title, projectName: data.projectName, subtotal: inv.subtotal, taxTotal: inv.taxTotal, total: inv.total, lines },
    { customerId, itemId: s.itemId, taxMode: s.taxMode ?? "send_total", companyCountry: s.companyCountry ?? null, homeCurrency: s.homeCurrency ?? null },
  );
  const hash = sha(qboJson(payload));
  const mapped = inv.externalProvider === PROVIDER && inv.externalId;
  if (mapped && inv.externalSyncHash === hash && !opts.force) return { status: "skipped", action: "update", externalId: inv.externalId, note: "Already up to date", label };

  let result: QboInvoice;
  let action: string;
  if (!mapped) {
    action = "create";
    result = (await qboApi<{ Invoice: QboInvoice }>(cfg, conn, "POST", "invoice", { body: payload, requestId: qboRequestId(["invoice-create", inv.id, hash], sha) })).Invoice;
  } else {
    action = "update";
    let cur = await currentQboInvoice(cfg, conn, inv.externalId!);
    try {
      result = (await qboApi<{ Invoice: QboInvoice }>(cfg, conn, "POST", "invoice", { body: { ...payload, Id: cur.Id, SyncToken: cur.SyncToken, sparse: true }, requestId: qboRequestId(["invoice-update", inv.id, hash, cur.SyncToken], sha) })).Invoice;
    } catch (e) {
      // 5010 stale object: someone edited it in QBO between our read and write — re-read once.
      if (!(e instanceof QboApiError) || e.fault?.code !== "5010") throw e;
      cur = await currentQboInvoice(cfg, conn, inv.externalId!);
      result = (await qboApi<{ Invoice: QboInvoice }>(cfg, conn, "POST", "invoice", { body: { ...payload, Id: cur.Id, SyncToken: cur.SyncToken, sparse: true }, requestId: qboRequestId(["invoice-update", inv.id, hash, cur.SyncToken], sha) })).Invoice;
    }
  }
  const now = new Date();
  await db.transaction(async (tx) => {
    await tx.update(invoices).set({ externalProvider: PROVIDER, externalId: result.Id, externalSyncToken: result.SyncToken, externalSyncedAt: now, externalSyncHash: hash }).where(and(eq(invoices.orgId, inv.orgId), eq(invoices.id, inv.id)));
    const qLines = (result.Line ?? []).filter((l) => l.DetailType === "SalesItemLineDetail");
    for (let i = 0; i < lines.length && i < qLines.length; i++) {
      if (qLines[i].Id) await tx.update(invoiceLines).set({ externalLineId: String(qLines[i].Id) }).where(and(eq(invoiceLines.orgId, inv.orgId), eq(invoiceLines.id, lines[i].id)));
    }
  });
  if (totalsDiffer(inv.total, result.TotalAmt)) {
    return { status: "warning", action, externalId: result.Id, note: `QuickBooks shows a total of ${result.TotalAmt} but this invoice totals ${inv.total} (usually sales tax calculated by QuickBooks).`, label };
  }
  return { status: "success", action, externalId: result.Id, label };
}

/* ─────────── Payments ─────────── */

interface QboPayment { Id: string; SyncToken: string }

export async function pushPayment(cfg: QboConfig, conn: ConnectionRow, paymentId: string): Promise<Outcome & { label: string }> {
  const [p] = await db.select().from(invoicePayments).where(and(eq(invoicePayments.orgId, conn.orgId), eq(invoicePayments.id, paymentId))).limit(1);
  if (!p) return { status: "skipped", note: "Payment no longer exists", label: "Payment" };
  const [inv] = await db.select().from(invoices).where(and(eq(invoices.orgId, conn.orgId), eq(invoices.id, p.invoiceId))).limit(1);
  const label = `Payment ${formatMoney(p.amount, inv?.currency ?? "USD")} on ${inv?.number ?? "invoice"}`;
  const mapped = p.externalProvider === PROVIDER && p.externalId;
  if (p.status === "removed") {
    if (!mapped) return { status: "skipped", action: "void", note: "Never synced; nothing to void", label };
    const cur = (await qboApi<{ Payment: QboPayment }>(cfg, conn, "GET", `payment/${encodeURIComponent(p.externalId!)}`)).Payment;
    await qboApi(cfg, conn, "POST", "payment", { query: { operation: "update", include: "void" }, body: buildPaymentVoidPayload(cur.Id, cur.SyncToken), requestId: qboRequestId(["payment-void", p.id, cur.SyncToken], sha) });
    await db.update(invoicePayments).set({ externalSyncedAt: new Date() }).where(and(eq(invoicePayments.orgId, conn.orgId), eq(invoicePayments.id, p.id)));
    return { status: "success", action: "void", externalId: p.externalId, label };
  }
  if (mapped) return { status: "skipped", externalId: p.externalId, note: "Already in QuickBooks", label };
  if (!inv) return { status: "skipped", label };
  // The invoice must exist in QBO first (same lock, so this can't race the invoice's own job).
  if (!(inv.externalProvider === PROVIDER && inv.externalId)) {
    const r = await recordAttempt(conn, { entityType: "invoice", entityId: inv.id, entityLabel: inv.number }, () => pushInvoice(cfg, conn, inv.id), 1, { requeue: false });
    if (r.status === "failed" || r.status === "retrying") throw new IntegrationError(`The invoice ${inv.number} couldn't be synced first.`, { retryable: r.status === "retrying" });
  }
  const [fresh] = await db.select().from(invoices).where(and(eq(invoices.orgId, conn.orgId), eq(invoices.id, inv.id))).limit(1);
  if (!fresh?.externalId) throw new IntegrationError(`The invoice ${inv.number} isn't in QuickBooks yet.`, { retryable: true });
  const customerId = await ensureQboCustomer(cfg, conn, fresh);
  const body = buildPaymentPayload({ amount: p.amount, receivedOn: p.receivedOn, method: p.method, reference: p.reference, note: p.note, invoiceNumber: fresh.number }, { customerId, invoiceExternalId: fresh.externalId });
  const r = (await qboApi<{ Payment: QboPayment }>(cfg, conn, "POST", "payment", { body, requestId: qboRequestId(["payment-create", p.id], sha) })).Payment;
  await db.update(invoicePayments).set({ externalProvider: PROVIDER, externalId: r.Id, externalSyncedAt: new Date() }).where(and(eq(invoicePayments.orgId, conn.orgId), eq(invoicePayments.id, p.id)));
  return { status: "success", action: "create", externalId: r.Id, label };
}

/* ─────────── Attempt bookkeeping, retries ─────────── */

export interface QboJobPayload { orgId: string; kind: "invoice" | "payment" | "all"; id?: string; attempt?: number; force?: boolean }

/**
 * Runs one record sync with its log row. Retryable failures are re-queued (unless `requeue` is
 * false) with backoff; a refresh-token rejection marks the connection for reconnecting.
 */
async function recordAttempt(
  conn: ConnectionRow,
  entity: { entityType: "invoice" | "payment"; entityId: string; entityLabel: string | null },
  fn: () => Promise<Outcome & { label: string }>,
  attempt: number,
  o: { requeue?: boolean; force?: boolean } = {},
): Promise<{ status: SyncStatus }> {
  const logId = await logStart({ orgId: conn.orgId, connectionId: conn.id, provider: PROVIDER, ...entity, attempt });
  try {
    const r = await fn();
    await logFinish(logId, r.status, { externalId: r.externalId ?? null, action: r.action ?? null, error: r.note ?? null, label: r.label });
    if (r.status !== "skipped") await touchConnection(conn, true);
    return { status: r.status };
  } catch (e) {
    if (e instanceof ReauthRequiredError) {
      await logFinish(logId, "failed", { error: e });
      await markNeedsReauth(conn, e.message);
      return { status: "failed" };
    }
    const retryable = !(e instanceof MappingError) && isRetryable(e) && attempt < MAX_SYNC_ATTEMPTS;
    if (retryable && o.requeue !== false) {
      const delay = retryDelayMs(attempt + 1, e instanceof IntegrationError ? (e.opts.retryAfterMs ?? null) : null);
      const at = new Date(Date.now() + delay);
      await enqueue(QBO_JOB, { orgId: conn.orgId, kind: entity.entityType, id: entity.entityId, attempt: attempt + 1, force: o.force ?? false } satisfies QboJobPayload, conn.orgId, at, { maxAttempts: 2 });
      await logFinish(logId, "retrying", { error: e, nextAttemptAt: at });
      return { status: "retrying" };
    }
    if (retryable) {
      await logFinish(logId, "retrying", { error: e });
      return { status: "retrying" };
    }
    await logFinish(logId, "failed", { error: e });
    await touchConnection(conn, false, errorText(e));
    if (entity.entityType === "invoice" || entity.entityType === "payment") {
      const to = await membersWith(conn.orgId, "integrations.manage");
      await notify({ orgId: conn.orgId }, to, {
        kind: "integration.sync_failed",
        title: `QuickBooks sync failed: ${entity.entityLabel ?? entity.entityType}`,
        body: errorText(e).slice(0, 300),
        link: entity.entityType === "invoice" ? `/app/invoices/${entity.entityId}` : "/app/more/integrations",
        entity: { type: entity.entityType, id: entity.entityId },
        dedupeKey: `integration.sync_failed:${entity.entityId}:${new Date().toISOString().slice(0, 10)}`,
      }).catch((err) => console.error("[integrations] failure notification failed", err));
    }
    return { status: "failed" };
  }
}

/** Why QBO sync can't run for an org right now (null = it can). */
export async function qboBlocker(orgId: string, cfg: QboConfig = qboConfig()): Promise<{ reason: string; conn: ConnectionRow | null } | null> {
  if (!cfg.enabled) return { reason: "QuickBooks isn't switched on", conn: null };
  const [o] = await db.select({ plan: organizations.plan }).from(organizations).where(eq(organizations.id, orgId)).limit(1);
  if (!o || !planFor(o.plan).features.accountingSync) return { reason: "QuickBooks sync is part of the Pro and Business plans", conn: null };
  const conn = await findConnection(orgId, PROVIDER, null);
  if (!isConnected(conn)) return { reason: "QuickBooks isn't connected", conn };
  return null;
}

/** Job handler. Never throws for sync failures (they are logged and re-queued explicitly). */
export async function runQboJob(p: QboJobPayload) {
  const cfg = qboConfig();
  const blocked = await qboBlocker(p.orgId, cfg);
  if (blocked) return { skipped: blocked.reason };
  await withAdvisoryLock(`qbo-sync:${p.orgId}`, async () => {
    const conn = (await findConnection(p.orgId, PROVIDER, null))!;
    if (!isConnected(conn)) return;
    const attempt = p.attempt ?? 1;
    if (p.kind === "invoice" && p.id) {
      const [inv] = await db.select({ number: invoices.number }).from(invoices).where(and(eq(invoices.orgId, p.orgId), eq(invoices.id, p.id))).limit(1);
      await recordAttempt(conn, { entityType: "invoice", entityId: p.id, entityLabel: inv?.number ?? null }, () => pushInvoice(cfg, conn, p.id!, { force: p.force }), attempt, { force: p.force });
    } else if (p.kind === "payment" && p.id) {
      await recordAttempt(conn, { entityType: "payment", entityId: p.id, entityLabel: null }, () => pushPayment(cfg, conn, p.id!), attempt);
    } else if (p.kind === "all") {
      await syncEverything(cfg, conn);
    }
  });
  return { ok: true };
}

/**
 * "Sync now": every sent / paid invoice that isn't in QBO yet or changed since, every void one
 * still open in QBO, then every payment not yet pushed (and removed ones to void). Up to 200 each.
 */
async function syncEverything(cfg: QboConfig, conn: ConnectionRow) {
  const invs = await db
    .select({ id: invoices.id, number: invoices.number })
    .from(invoices)
    .where(and(eq(invoices.orgId, conn.orgId), ne(invoices.status, "draft"), or(and(ne(invoices.status, "void"), or(isNull(invoices.externalId), sql`${invoices.externalSyncedAt} < ${invoices.updatedAt}`)), and(eq(invoices.status, "void"), sql`${invoices.externalId} is not null`, sql`coalesce(${invoices.externalSyncHash}, '') <> 'void'`))))
    .orderBy(asc(invoices.createdAt))
    .limit(200);
  for (const i of invs) {
    const r = await recordAttempt(conn, { entityType: "invoice", entityId: i.id, entityLabel: i.number }, () => pushInvoice(cfg, conn, i.id), 1);
    const fresh = await findConnection(conn.orgId, PROVIDER, null);
    if (r.status === "failed" && !isConnected(fresh)) return;
  }
  const pays = await db
    .select({ id: invoicePayments.id })
    .from(invoicePayments)
    .innerJoin(invoices, eq(invoices.id, invoicePayments.invoiceId))
    .where(and(eq(invoicePayments.orgId, conn.orgId), or(and(eq(invoicePayments.status, "recorded"), isNull(invoicePayments.externalId)), and(eq(invoicePayments.status, "removed"), sql`${invoicePayments.externalId} is not null`, sql`${invoicePayments.externalSyncedAt} < ${invoicePayments.removedAt}`))))
    .orderBy(asc(invoicePayments.createdAt))
    .limit(200);
  for (const p of pays) await recordAttempt(conn, { entityType: "payment", entityId: p.id, entityLabel: null }, () => pushPayment(cfg, conn, p.id), 1);
}

registerJob(QBO_JOB, async (payload) => {
  await runQboJob(payload as unknown as QboJobPayload);
});

/** Queue a sync (callers: invoice send / void / payments, "Sync now", retry). No-op when QBO can't run. */
export async function queueQboSync(orgId: string, kind: QboJobPayload["kind"], id?: string, opts: { force?: boolean; ignoreAutoSync?: boolean } = {}) {
  const blocked = await qboBlocker(orgId);
  if (blocked) return false;
  const conn = (await findConnection(orgId, PROVIDER, null))!;
  if (!opts.ignoreAutoSync && qboSettings(conn).autoSync === false) return false;
  await enqueue(QBO_JOB, { orgId, kind, ...(id ? { id } : {}), attempt: 1, force: opts.force ?? false } satisfies QboJobPayload, orgId, undefined, { maxAttempts: 2 });
  kickJobs();
  return true;
}

/** Ids of payments on an invoice (to queue them after a void / when catching up). */
export async function paymentIdsOf(orgId: string, invoiceIds: string[]) {
  if (!invoiceIds.length) return [];
  return (await db.select({ id: invoicePayments.id }).from(invoicePayments).where(and(eq(invoicePayments.orgId, orgId), inArray(invoicePayments.invoiceId, invoiceIds)))).map((r) => r.id);
}
