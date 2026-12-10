import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { db, type DbOrTx } from "@/server/db";
import { invoicePayments, invoices, organizations, paymentEvents, users } from "@/server/db/schema";
import { assertCan, can, type OrgContext } from "@/server/context";
import { audit } from "@/server/audit";
import { AppError, forbidden, invalid } from "@/server/errors";
import { planFor } from "@/lib/plans";
import { dec, money2 } from "@/lib/calc/decimal";
import { fromCents, toCents } from "@/lib/invoicing/math";
import { todayIso } from "@/lib/invoicing/terms";
import { StripeError, idOf, stripeRequest, type StripeEvent } from "@/server/billing/stripe";
import { connectStatusOf, normalizePaymentLink, onlinePaymentCurrencySupported, resolvePaymentsConfig, type PaymentsConfig } from "./core";

/**
 * Online invoice payments through Stripe Connect (OFF by default, see ./core.ts and
 * docs/PAYMENTS_SETUP.md). The contractor connects their own Stripe account from More → Payments;
 * a client's "Pay now" creates a Checkout Session ON that connected account (Stripe-Account header),
 * so funds settle to the contractor. The signed, idempotent webhook (/api/payments/webhook) records
 * the payment against the invoice. With payments off, an org may save its own external payment link.
 */

let warned = false;
export function paymentsConfig(): PaymentsConfig {
  const cfg = resolvePaymentsConfig(process.env);
  if (!cfg.enabled && cfg.requested && !warned) {
    warned = true;
    console.error(`[payments] INVOICE_PAYMENTS_ENABLED=true but online payments stay OFF: ${cfg.disabledReason}`);
  }
  return cfg;
}

type Org = typeof organizations.$inferSelect;
async function loadOrg(orgId: string, tx: DbOrTx = db): Promise<Org> {
  const [o] = await tx.select().from(organizations).where(eq(organizations.id, orgId)).limit(1);
  if (!o) throw new AppError("not_found", "Organization not found");
  return o;
}

function stripeFailure(e: unknown): never {
  if (e instanceof StripeError) {
    console.error(`[payments] Stripe error ${e.status} ${e.stripeCode ?? ""}: ${e.message}`);
    throw new AppError("invalid", "Stripe couldn't do that right now. Nothing was charged — please try again in a minute.");
  }
  throw e;
}

/** How a client can pay this org's invoices online right now. */
export function onlinePaymentMode(org: Pick<Org, "plan" | "currency" | "paymentLinkUrl" | "stripeConnectAccountId" | "stripeConnectChargesEnabled">, cfg: PaymentsConfig = paymentsConfig()): { kind: "stripe" } | { kind: "link"; url: string } | { kind: "none" } {
  if (cfg.enabled && planFor(org.plan).features.onlinePayments && org.stripeConnectAccountId && org.stripeConnectChargesEnabled && onlinePaymentCurrencySupported(org.currency)) return { kind: "stripe" };
  if (org.paymentLinkUrl) return { kind: "link", url: org.paymentLinkUrl };
  return { kind: "none" };
}

/* ─────────────────── Settings page (More → Payments) ─────────────────── */

export async function paymentsOverview(ctx: OrgContext) {
  assertCan(ctx, "invoices.view");
  const cfg = paymentsConfig();
  const o = await loadOrg(ctx.orgId);
  const canManage = can(ctx, "payments.manage");
  return {
    enabled: cfg.enabled,
    requested: cfg.requested,
    mode: cfg.mode,
    setupIssue: canManage && cfg.requested && !cfg.enabled ? cfg.disabledReason : null,
    planAllows: planFor(ctx.plan).features.onlinePayments,
    currencySupported: onlinePaymentCurrencySupported(o.currency),
    accountType: cfg.accountType,
    connect: o.stripeConnectAccountId
      ? { accountId: o.stripeConnectAccountId, status: o.stripeConnectStatus ?? "pending", chargesEnabled: o.stripeConnectChargesEnabled, detailsSubmitted: o.stripeConnectDetailsSubmitted, updatedAt: o.stripeConnectUpdatedAt }
      : null,
    paymentLinkUrl: o.paymentLinkUrl,
    invoiceDefaultTerms: o.invoiceDefaultTerms,
    invoiceNotes: o.invoiceNotes,
    canManage,
    activeMode: onlinePaymentMode(o, cfg).kind,
  };
}

export async function savePaymentLink(ctx: OrgContext, raw: string | null) {
  assertCan(ctx, "payments.manage");
  const r = normalizePaymentLink(raw);
  if (!r.ok) throw invalid(r.error);
  await db.update(organizations).set({ paymentLinkUrl: r.url, updatedAt: new Date() }).where(eq(organizations.id, ctx.orgId));
  await audit(ctx, "payments.link_update", { type: "organization", id: ctx.orgId }, { url: r.url });
  return r.url;
}

function requireEnabled(ctx: OrgContext): PaymentsConfig {
  const cfg = paymentsConfig();
  if (!cfg.enabled) throw invalid("Online payments aren't switched on yet.");
  if (!planFor(ctx.plan).features.onlinePayments) throw forbidden("Online invoice payments are available on the Pro and Business plans.");
  return cfg;
}

/** Owner/admin: creates the connected account (once) and returns a Stripe onboarding link. */
export async function startConnectOnboarding(ctx: OrgContext): Promise<{ url: string }> {
  assertCan(ctx, "payments.manage");
  const cfg = requireEnabled(ctx);
  let o = await loadOrg(ctx.orgId);
  if (!o.stripeConnectAccountId) {
    const [u] = await db.select({ email: users.email }).from(users).where(eq(users.id, ctx.userId)).limit(1);
    const acct = await stripeRequest<{ id: string }>(
      cfg,
      "POST",
      "/accounts",
      {
        type: cfg.accountType,
        country: cfg.country,
        email: o.email ?? u?.email ?? null,
        business_profile: { name: o.name, url: o.website ?? null },
        ...(cfg.accountType === "express" ? { capabilities: { card_payments: { requested: true }, transfers: { requested: true } } } : {}),
        metadata: { org_id: o.id },
      },
      { idempotencyKey: `connect-account-${o.id}` },
    ).catch(stripeFailure);
    const [won] = await db
      .update(organizations)
      .set({ stripeConnectAccountId: acct.id, stripeConnectStatus: "pending", stripeConnectUpdatedAt: new Date() })
      .where(and(eq(organizations.id, o.id), sql`${organizations.stripeConnectAccountId} is null`))
      .returning({ id: organizations.stripeConnectAccountId });
    if (won) await audit(ctx, "payments.connect_create", { type: "organization", id: o.id }, { accountId: acct.id, type: cfg.accountType, mode: cfg.mode });
    o = await loadOrg(o.id);
  }
  const back = `${cfg.appUrl}/app/more/payments`;
  const link = await stripeRequest<{ url: string }>(cfg, "POST", "/account_links", {
    account: o.stripeConnectAccountId!,
    refresh_url: `${back}?connect=refresh`,
    return_url: `${back}?connect=return`,
    type: "account_onboarding",
  }).catch(stripeFailure);
  await audit(ctx, "payments.connect_onboarding", { type: "organization", id: o.id }, { accountId: o.stripeConnectAccountId });
  return { url: link.url };
}

type StripeAccount = { id: string; charges_enabled?: boolean; details_submitted?: boolean; requirements?: { disabled_reason?: string | null } | null; metadata?: Record<string, string> };

async function applyAccount(tx: DbOrTx, orgId: string, a: StripeAccount) {
  await tx
    .update(organizations)
    .set({ stripeConnectStatus: connectStatusOf(a), stripeConnectChargesEnabled: !!a.charges_enabled, stripeConnectDetailsSubmitted: !!a.details_submitted, stripeConnectUpdatedAt: new Date() })
    .where(and(eq(organizations.id, orgId), eq(organizations.stripeConnectAccountId, a.id)));
}

/** Refreshes the connected account's state from Stripe (after returning from onboarding). */
export async function refreshConnectAccount(ctx: OrgContext) {
  assertCan(ctx, "payments.manage");
  const cfg = requireEnabled(ctx);
  const o = await loadOrg(ctx.orgId);
  if (!o.stripeConnectAccountId) return null;
  const a = await stripeRequest<StripeAccount>(cfg, "GET", `/accounts/${encodeURIComponent(o.stripeConnectAccountId)}`).catch(stripeFailure);
  await applyAccount(db, o.id, a);
  return connectStatusOf(a);
}

/** Unlinks the connected account from this org (the Stripe account itself is untouched). */
export async function disconnectConnectAccount(ctx: OrgContext) {
  assertCan(ctx, "payments.manage");
  const o = await loadOrg(ctx.orgId);
  if (!o.stripeConnectAccountId) return;
  await db
    .update(organizations)
    .set({ stripeConnectAccountId: null, stripeConnectStatus: null, stripeConnectChargesEnabled: false, stripeConnectDetailsSubmitted: false, stripeConnectUpdatedAt: new Date() })
    .where(eq(organizations.id, o.id));
  await audit(ctx, "payments.connect_disconnect", { type: "organization", id: o.id }, { accountId: o.stripeConnectAccountId });
}

export async function saveInvoiceDefaults(ctx: OrgContext, input: { terms: string; notes: string | null }) {
  assertCan(ctx, "org.settings");
  const { PAYMENT_TERMS } = await import("@/lib/invoicing/terms");
  if (!(PAYMENT_TERMS as readonly string[]).includes(input.terms)) throw invalid("Choose payment terms");
  const notes = (input.notes ?? "").trim().slice(0, 2000) || null;
  await db.update(organizations).set({ invoiceDefaultTerms: input.terms, invoiceNotes: notes, updatedAt: new Date() }).where(eq(organizations.id, ctx.orgId));
  await audit(ctx, "organization.invoice_defaults", { type: "organization", id: ctx.orgId }, { terms: input.terms });
}

/* ─────────────────── Public: "Pay now" ─────────────────── */

/**
 * Creates a Checkout Session for the invoice's balance on the contractor's connected account.
 * Called from the public invoice page (token already verified by the caller).
 */
export async function createInvoiceCheckout(invoiceId: string, token: string): Promise<{ url: string }> {
  const cfg = paymentsConfig();
  const [inv] = await db.select().from(invoices).where(eq(invoices.id, invoiceId)).limit(1);
  if (!inv) throw new AppError("not_found", "Invoice not found");
  const org = await loadOrg(inv.orgId);
  if (onlinePaymentMode(org, cfg).kind !== "stripe") throw invalid(`Online payment isn't available for this invoice. Contact ${org.name} to pay.`);
  if (inv.status !== "sent" && inv.status !== "partially_paid") throw invalid(inv.status === "paid" ? "This invoice is already paid." : "This invoice can't be paid online right now.");
  const balance = dec(inv.balanceDue);
  if (!balance.greaterThan(0)) throw invalid("There's nothing left to pay on this invoice.");
  const cents = toCents(money2(balance));
  const back = `${cfg.appUrl}/invoice/${token}`;
  const session = await stripeRequest<{ id: string; url: string }>(
    cfg,
    "POST",
    "/checkout/sessions",
    {
      mode: "payment",
      line_items: [{ quantity: 1, price_data: { currency: inv.currency.toLowerCase(), unit_amount: cents, product_data: { name: `Invoice ${inv.number}`, description: org.name } } }],
      client_reference_id: inv.id,
      metadata: { invoice_id: inv.id, org_id: inv.orgId, invoice_number: inv.number },
      payment_intent_data: { metadata: { invoice_id: inv.id, org_id: inv.orgId, invoice_number: inv.number }, description: `Invoice ${inv.number}` },
      success_url: `${back}?paid=1`,
      cancel_url: `${back}?canceled=1`,
    },
    { stripeAccount: org.stripeConnectAccountId!, idempotencyKey: `inv-checkout-${inv.id}-${cents}-${inv.updatedAt.getTime()}` },
  ).catch(stripeFailure);
  if (!session?.url) throw invalid("Stripe didn't return a payment page. Nothing was charged — please try again.");
  await db.update(invoices).set({ lastCheckoutSessionId: session.id }).where(eq(invoices.id, inv.id));
  await audit({ orgId: inv.orgId, userId: null as unknown as string, ip: null }, "invoice.checkout_start", { type: "invoice", id: inv.id }, { projectId: inv.projectId, number: inv.number, sessionId: session.id, amount: fromCents(cents), mode: cfg.mode });
  return { url: session.url };
}

/* ─────────────────── Webhook ─────────────────── */

export const HANDLED_PAYMENT_EVENTS = ["checkout.session.completed", "checkout.session.async_payment_succeeded", "account.updated"] as const;

export type PaymentEventResult = { duplicate: true } | { duplicate: false; outcome: "applied" | "ignored"; reason?: string };

const sys = (orgId: string) => ({ orgId, userId: null as unknown as string, ip: null });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Applies one verified Connect event exactly once: the event id is stored in the same transaction
 * as its effects (a retry after a crash re-applies cleanly; a duplicate delivery is a no-op), and a
 * Checkout Session can only ever create one payment (unique stripe_checkout_session_id).
 */
export async function processPaymentEvent(event: StripeEvent & { account?: string }): Promise<PaymentEventResult> {
  let paid: { orgId: string; inv: InvoiceRow; payment: { id: string; amount: string } } | null = null;
  const result = await applyPaymentEvent(event, (p) => void (paid = p));
  if (paid) {
    const { orgId, inv, payment } = paid as { orgId: string; inv: InvoiceRow; payment: { id: string; amount: string } };
    const { notifyPaymentReceived } = await import("@/server/services/invoices");
    await notifyPaymentReceived({ orgId }, inv, payment, "online");
    const { afterPaymentChange } = await import("@/server/integrations/hooks");
    await afterPaymentChange(orgId, payment.id);
  }
  return result;
}

type InvoiceRow = typeof invoices.$inferSelect;

async function applyPaymentEvent(event: StripeEvent & { account?: string }, onPaid: (p: { orgId: string; inv: InvoiceRow; payment: { id: string; amount: string } }) => void): Promise<PaymentEventResult> {
  const obj = event.data.object;
  const account = typeof event.account === "string" ? event.account : null;
  return db.transaction(async (tx) => {
    const ins = await tx
      .insert(paymentEvents)
      .values({ id: event.id, type: event.type, account, stripeCreatedAt: new Date(event.created * 1000), outcome: "ignored" })
      .onConflictDoNothing()
      .returning({ id: paymentEvents.id });
    if (!ins.length) return { duplicate: true } as const;
    const done = async (outcome: "applied" | "ignored", orgId: string | null, invoiceId: string | null, reason?: string) => {
      await tx.update(paymentEvents).set({ outcome, orgId, invoiceId }).where(eq(paymentEvents.id, event.id));
      if (reason) console.warn(`[payments] event ${event.id} (${event.type}) ignored: ${reason}`);
      return { duplicate: false, outcome, ...(reason ? { reason } : {}) } as const;
    };

    if (event.type === "account.updated") {
      const a = obj as unknown as StripeAccount;
      const [org] = await tx.select({ id: organizations.id }).from(organizations).where(eq(organizations.stripeConnectAccountId, String(a.id))).limit(1);
      if (!org) return done("ignored", null, null, "unknown account");
      await applyAccount(tx, org.id, a);
      await audit(sys(org.id), "payments.connect_update", { type: "organization", id: org.id }, { accountId: a.id, status: connectStatusOf(a), eventId: event.id }, tx);
      return done("applied", org.id, null);
    }

    if (event.type !== "checkout.session.completed" && event.type !== "checkout.session.async_payment_succeeded") return done("ignored", null, null, "unhandled type");
    if (obj.mode !== "payment") return done("ignored", null, null, "not a payment session");
    if (obj.payment_status !== "paid") return done("ignored", null, null, `payment_status ${String(obj.payment_status)}`);
    const meta = (obj.metadata ?? {}) as Record<string, string>;
    const invoiceId = meta.invoice_id;
    if (!invoiceId || !UUID.test(invoiceId)) return done("ignored", null, null, "no invoice metadata");
    const [inv] = await tx.select().from(invoices).where(eq(invoices.id, invoiceId)).for("update");
    if (!inv) return done("ignored", null, null, "invoice not found");
    const [org] = await tx.select().from(organizations).where(eq(organizations.id, inv.orgId)).limit(1);
    // The session must come from THIS org's connected account (metadata alone is never trusted).
    if (!account || org?.stripeConnectAccountId !== account || (meta.org_id && meta.org_id !== inv.orgId)) return done("ignored", inv.orgId, inv.id, "account / org mismatch");
    const sessionId = String(obj.id);
    const [existing] = await tx.select({ id: invoicePayments.id }).from(invoicePayments).where(eq(invoicePayments.stripeCheckoutSessionId, sessionId)).limit(1);
    if (existing) return done("ignored", inv.orgId, inv.id, "session already recorded");
    if (typeof obj.amount_total !== "number" || String(obj.currency ?? "").toUpperCase() !== inv.currency.toUpperCase()) return done("ignored", inv.orgId, inv.id, "amount / currency mismatch");
    if (inv.status === "void") {
      await audit(sys(inv.orgId), "invoice.payment_on_void", { type: "invoice", id: inv.id }, { projectId: inv.projectId, number: inv.number, sessionId, amount: fromCents(obj.amount_total), eventId: event.id, needsManualReview: true }, tx);
      return done("ignored", inv.orgId, inv.id, "invoice is void — refund in Stripe");
    }
    const amount = fromCents(obj.amount_total);
    const [p] = await tx
      .insert(invoicePayments)
      .values({
        orgId: inv.orgId, invoiceId: inv.id, projectId: inv.projectId, amount, method: "stripe", receivedOn: todayIso(new Date(event.created * 1000)),
        reference: idOf(obj.payment_intent) ?? sessionId, source: "stripe", stripeCheckoutSessionId: sessionId, stripePaymentIntentId: idOf(obj.payment_intent), stripeEventId: event.id,
      })
      .returning();
    const { applyPayments } = await import("@/server/services/invoices");
    const u = await applyPayments({ orgId: inv.orgId }, tx, inv.status === "draft" ? { ...inv, status: "sent" } : inv);
    const overpaid = dec(u.balanceDue).isNegative();
    await audit(sys(inv.orgId), "invoice.payment_online", { type: "invoice", id: inv.id }, {
      projectId: inv.projectId, number: inv.number, paymentId: p.id, amount, sessionId, eventId: event.id, status: u.status, ...(overpaid ? { overpaidBy: money2(dec(u.balanceDue).abs()), needsManualReview: true } : {}),
    }, tx);
    onPaid({ orgId: inv.orgId, inv: u, payment: { id: p.id, amount: p.amount } });
    return done("applied", inv.orgId, inv.id);
  });
}
