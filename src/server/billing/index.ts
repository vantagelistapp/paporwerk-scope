import "server-only";
import { z } from "zod";
import { and, eq, inArray, isNotNull, ne, sql } from "drizzle-orm";
import { db, type DbOrTx } from "@/server/db";
import { billingEvents, organizations, users } from "@/server/db/schema";
import { assertRole, type OrgContext } from "@/server/context";
import { audit } from "@/server/audit";
import { AppError, invalid } from "@/server/errors";
import { PLANS, type PlanId } from "@/lib/plans";
import {
  LIVE_SUBSCRIPTION_STATUSES,
  PAID_PLAN_IDS,
  entitledPlan,
  graceEndsAt,
  planForPrice,
  resolveBillingConfig,
  type BillingConfig,
  type BillingInterval,
  type PaidPlanId,
} from "./core";
import { StripeError, idOf, invoiceSubscriptionId, stripeRequest, subscriptionPeriodEnd, subscriptionPriceId, type StripeEvent, type StripeSubscription } from "./stripe";

let warnedLive = false;
/** Current billing config, read from process.env on every call (cheap; lets ops flip flags). */
export function billingConfig(): BillingConfig {
  const cfg = resolveBillingConfig(process.env);
  if (!cfg.enabled && cfg.requested && cfg.mode === "live" && !warnedLive) {
    warnedLive = true;
    console.error(`[billing] REFUSING TO START BILLING: ${cfg.disabledReason}`);
  } else if (!cfg.enabled && cfg.requested && !warnedLive) {
    warnedLive = true;
    console.error(`[billing] BILLING_ENABLED=true but billing stays OFF: ${cfg.disabledReason}`);
  }
  return cfg;
}

type Org = typeof organizations.$inferSelect;
async function loadOrg(orgId: string, tx: DbOrTx = db): Promise<Org> {
  const [o] = await tx.select().from(organizations).where(eq(organizations.id, orgId)).limit(1);
  if (!o) throw new AppError("not_found", "Organization not found");
  return o;
}

const isLiveStatus = (status: string | null | undefined) => (LIVE_SUBSCRIPTION_STATUSES as readonly string[]).includes(status ?? "");
const hasLiveSubscription = (o: Pick<Org, "stripeSubscriptionId" | "subscriptionStatus">) => !!o.stripeSubscriptionId && isLiveStatus(o.subscriptionStatus);

/** Comped by the operator (scripts/set-plan.ts): checkout is blocked until the operator clears it. */
export const isComplimentary = (o: Pick<Org, "planSource" | "plan">) => o.planSource === "operator" && o.plan !== "free";

/** Free trials are offered once per org: only while it has never had a subscription. */
export const trialEligible = (o: Pick<Org, "firstSubscribedAt" | "stripeSubscriptionId">) => !o.firstSubscribedAt && !o.stripeSubscriptionId;

/* ─────────────────────────── Read model for the Plan page ─────────────────────────── */

export async function billingOverview(ctx: OrgContext) {
  const cfg = billingConfig();
  const o = await loadOrg(ctx.orgId);
  const canManage = ctx.role === "owner" || ctx.role === "admin";
  const purchasable = PAID_PLAN_IDS.filter((p) => !!cfg.prices[p]?.month || !!cfg.prices[p]?.year).map((p) => ({
    plan: p,
    monthly: !!cfg.prices[p]?.month,
    annual: !!cfg.prices[p]?.year,
  }));
  const grace = o.pastDueSince ? graceEndsAt(o.pastDueSince, cfg.graceDays) : null;
  return {
    enabled: cfg.enabled,
    requested: cfg.requested,
    mode: cfg.mode,
    /** Operator detail, shown to owners/admins only when BILLING_ENABLED=true but config is incomplete. */
    setupIssue: canManage && cfg.requested && !cfg.enabled ? cfg.disabledReason : null,
    trialDays: trialEligible(o) ? cfg.trialDays : 0,
    complimentary: isComplimentary(o),
    canManage,
    plan: ctx.plan,
    planSource: o.planSource,
    subscriptionPlan: o.subscriptionPlan as PlanId | null,
    status: o.subscriptionStatus,
    interval: o.subscriptionInterval as BillingInterval | null,
    currentPeriodEnd: o.currentPeriodEnd,
    cancelAtPeriodEnd: o.cancelAtPeriodEnd,
    pastDueSince: o.pastDueSince,
    graceEndsAt: grace,
    hasCustomer: !!o.stripeCustomerId,
    hasLiveSubscription: hasLiveSubscription(o),
    purchasable,
  };
}

/* ─────────────────────────── Checkout & portal ─────────────────────────── */

function requireEnabled(): BillingConfig {
  const cfg = billingConfig();
  if (!cfg.enabled) throw invalid("Billing isn't switched on yet, so plans can't be purchased here.");
  return cfg;
}

const CheckoutInput = z.object({
  plan: z.enum(PAID_PLAN_IDS as [PaidPlanId, ...PaidPlanId[]], { message: "Choose a plan" }),
  interval: z.enum(["month", "year"]).default("month"),
});

function stripeFailure(e: unknown): never {
  if (e instanceof StripeError) {
    console.error(`[billing] Stripe error ${e.status} ${e.stripeCode ?? ""}: ${e.message}`);
    throw new AppError("invalid", "Stripe couldn't start that right now. Nothing was charged — please try again in a minute.");
  }
  throw e;
}

async function ensureCustomer(ctx: OrgContext, cfg: BillingConfig, o: Org): Promise<string> {
  if (o.stripeCustomerId) return o.stripeCustomerId;
  const [u] = await db.select({ email: users.email, name: users.name }).from(users).where(eq(users.id, ctx.userId)).limit(1);
  const customer = await stripeRequest<{ id: string }>(
    cfg,
    "POST",
    "/customers",
    { name: o.name, email: o.email ?? u?.email ?? null, metadata: { org_id: o.id } },
    { idempotencyKey: `org-customer-${o.id}-${o.updatedAt.getTime()}` },
  ).catch(stripeFailure);
  // First writer wins if two admins race; the loser reuses the stored customer.
  const [won] = await db
    .update(organizations)
    .set({ stripeCustomerId: customer.id })
    .where(and(eq(organizations.id, o.id), sql`${organizations.stripeCustomerId} is null`))
    .returning({ id: organizations.stripeCustomerId });
  if (won?.id) {
    await audit(ctx, "billing.customer_create", { type: "organization", id: o.id }, { customerId: customer.id });
    return won.id;
  }
  return (await loadOrg(o.id)).stripeCustomerId!;
}

/** Owner/admin: creates a Stripe Checkout Session (subscription) and returns its URL. */
export async function createCheckoutSession(ctx: OrgContext, input: z.input<typeof CheckoutInput>): Promise<{ url: string; id: string }> {
  assertRole(ctx, "admin");
  const cfg = requireEnabled();
  const d = CheckoutInput.parse(input);
  const price = cfg.prices[d.plan]?.[d.interval];
  if (!price) throw invalid(`${PLANS[d.plan].name} isn't available${d.interval === "year" ? " with annual billing" : ""} yet.`);
  const o = await loadOrg(ctx.orgId);
  if (isComplimentary(o)) throw new AppError("conflict", "Your plan is complimentary, so there's nothing to buy. Contact support if you'd like to switch to a paid plan.");
  if (hasLiveSubscription(o)) throw new AppError("conflict", "You already have a subscription. Use “Manage billing” to change or cancel it.");
  const hadCustomer = !!o.stripeCustomerId;
  const customer = await ensureCustomer(ctx, cfg, o);
  // Stripe is the source of truth: a subscription may exist that our webhooks haven't recorded yet.
  if (hadCustomer) {
    const existing = await stripeRequest<{ data?: { id: string; status: string }[] }>(cfg, "GET", "/subscriptions", { customer, status: "all", limit: 20 }).catch(stripeFailure);
    if ((existing.data ?? []).some((x) => isLiveStatus(x.status)))
      throw new AppError("conflict", "You already have a subscription (it may still be syncing). Use “Manage billing” to change or cancel it.");
  }
  // Only one open checkout per org: expire the previous session so it can't also complete.
  if (o.lastCheckoutSessionId) await expireCheckoutSession(cfg, o.lastCheckoutSessionId);
  const back = `${cfg.appUrl}/app/more/plan`;
  const session = await stripeRequest<{ id: string; url: string }>(cfg, "POST", "/checkout/sessions", {
    mode: "subscription",
    customer,
    client_reference_id: o.id,
    line_items: [{ price, quantity: 1 }],
    success_url: `${back}?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${back}?checkout=canceled`,
    allow_promotion_codes: true,
    automatic_tax: { enabled: false },
    metadata: { org_id: o.id, plan: d.plan },
    subscription_data: { metadata: { org_id: o.id, plan: d.plan }, trial_period_days: cfg.trialDays > 0 && trialEligible(o) ? cfg.trialDays : null },
  }).catch(stripeFailure);
  if (!session?.url) throw new AppError("invalid", "Stripe didn't return a checkout link. Nothing was charged — please try again.");
  await db.update(organizations).set({ lastCheckoutSessionId: session.id }).where(eq(organizations.id, o.id));
  await audit(ctx, "billing.checkout_start", { type: "organization", id: o.id }, { plan: d.plan, interval: d.interval, sessionId: session.id, mode: cfg.mode });
  return { url: session.url, id: session.id };
}

/** Expires a still-open Checkout Session (already completed/expired ones are left alone). */
async function expireCheckoutSession(cfg: BillingConfig, sessionId: string) {
  const prev = await stripeRequest<{ id: string; status?: string | null }>(cfg, "GET", `/checkout/sessions/${encodeURIComponent(sessionId)}`).catch((e) => {
    if (e instanceof StripeError && e.status === 404) return null;
    return stripeFailure(e);
  });
  if (prev?.status === "complete")
    throw new AppError("conflict", "Your previous checkout just completed. Give it a minute to sync, then refresh this page.");
  if (prev?.status === "open") await stripeRequest(cfg, "POST", `/checkout/sessions/${encodeURIComponent(sessionId)}/expire`).catch(stripeFailure);
}

/** Owner/admin: Stripe Customer Portal (change plan, cancel, card, invoices). */
export async function createPortalSession(ctx: OrgContext): Promise<{ url: string }> {
  assertRole(ctx, "admin");
  const cfg = requireEnabled();
  const o = await loadOrg(ctx.orgId);
  if (!o.stripeCustomerId) throw invalid("There's no billing account yet. Choose a plan first.");
  const s = await stripeRequest<{ url: string }>(cfg, "POST", "/billing_portal/sessions", { customer: o.stripeCustomerId, return_url: `${cfg.appUrl}/app/more/plan` }).catch(stripeFailure);
  await audit(ctx, "billing.portal_open", { type: "organization", id: o.id });
  return { url: s.url };
}

/* ─────────────────────────── Webhook processing ─────────────────────────── */

export const HANDLED_EVENTS = [
  "checkout.session.completed",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "invoice.paid",
  "invoice.payment_failed",
] as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Resolves the org an event belongs to. The Stripe customer id is authoritative; metadata
 * org_id is used only when the customer isn't linked yet, and a conflict between the two is refused.
 */
async function resolveOrg(tx: DbOrTx, customerId: string | null, metaOrgId: string | null): Promise<Org | null> {
  const byCustomer = customerId ? (await tx.select().from(organizations).where(eq(organizations.stripeCustomerId, customerId)).limit(1))[0] : undefined;
  if (byCustomer) {
    if (metaOrgId && metaOrgId !== byCustomer.id) {
      console.error(`[billing] event org mismatch: customer ${customerId} belongs to ${byCustomer.id}, metadata says ${metaOrgId}; ignoring`);
      return null;
    }
    return byCustomer;
  }
  if (!metaOrgId || !UUID.test(metaOrgId)) return null;
  const [o] = await tx.select().from(organizations).where(eq(organizations.id, metaOrgId)).limit(1);
  if (!o) return null;
  // Never re-point an org that already has a different customer.
  if (customerId && o.stripeCustomerId && o.stripeCustomerId !== customerId) return null;
  return o;
}

const sysCtx = (orgId: string) => ({ orgId, userId: null as unknown as string, ip: null });

async function writePlan(tx: DbOrTx, o: Org, patch: Partial<Org>, cfg: BillingConfig, now: Date, why: string, eventId: string) {
  const merged = { ...o, ...patch };
  const plan = entitledPlan(merged, cfg.graceDays, now);
  await tx
    .update(organizations)
    .set({ ...patch, plan, updatedAt: new Date() })
    .where(eq(organizations.id, o.id));
  if (plan !== o.plan) await audit(sysCtx(o.id), "organization.plan_change", { type: "organization", id: o.id }, { from: o.plan, to: plan, via: "stripe", reason: why, eventId }, tx);
  return plan;
}

async function applySubscription(tx: DbOrTx, cfg: BillingConfig, o: Org, sub: StripeSubscription, eventAt: Date, eventId: string, deleted = false) {
  // A late event about an older, replaced subscription must not clobber the current one.
  if (o.stripeSubscriptionId && o.stripeSubscriptionId !== sub.id && hasLiveSubscription(o)) return "ignored";
  if (o.stripeSubscriptionId === sub.id && o.subscriptionSyncedAt && eventAt < o.subscriptionSyncedAt) return "ignored";
  const mapped = planForPrice(cfg, subscriptionPriceId(sub));
  if (!mapped) console.error(`[billing] subscription ${sub.id} uses unknown price ${subscriptionPriceId(sub)}; keeping plan unchanged`);
  const status = deleted ? "canceled" : sub.status;
  const delinquent = status === "past_due" || status === "unpaid";
  const patch: Partial<Org> = {
    planSource: "subscription",
    stripeSubscriptionId: sub.id,
    stripeCustomerId: o.stripeCustomerId ?? idOf(sub.customer),
    subscriptionPlan: mapped?.plan ?? o.subscriptionPlan,
    subscriptionInterval: mapped?.interval ?? o.subscriptionInterval,
    subscriptionStatus: status,
    currentPeriodEnd: subscriptionPeriodEnd(sub) ?? o.currentPeriodEnd,
    cancelAtPeriodEnd: !deleted && !!sub.cancel_at_period_end,
    pastDueSince: delinquent ? (o.pastDueSince ?? eventAt) : null,
    subscriptionSyncedAt: eventAt,
    firstSubscribedAt: o.firstSubscribedAt ?? eventAt,
  };
  if (!mapped && !o.subscriptionPlan && (status === "active" || status === "trialing")) {
    // Unknown price and nothing to fall back on: record status but don't grant anything.
    patch.planSource = o.planSource;
  }
  await writePlan(tx, o, patch, cfg, eventAt, `subscription.${status}`, eventId);
  return "applied";
}

export type ProcessResult = { duplicate: true } | { duplicate: false; outcome: "applied" | "ignored"; orgId: string | null };

/**
 * Applies one verified Stripe event exactly once. The event id is recorded in the same
 * transaction as its effects, so a crash mid-way lets Stripe's retry re-apply it cleanly.
 * `fetchSubscription` lets checkout.session.completed sync immediately (fetched BEFORE the tx).
 */
export async function processStripeEvent(event: StripeEvent, opts: { cfg?: BillingConfig; now?: Date } = {}): Promise<ProcessResult> {
  const cfg = opts.cfg ?? billingConfig();
  const now = opts.now ?? new Date();
  const eventAt = new Date(event.created * 1000);
  const obj = event.data.object;

  let prefetched: StripeSubscription | null = null;
  const isCheckout = event.type === "checkout.session.completed" && obj.mode === "subscription" && !!idOf(obj.subscription);
  const isSubEvent = event.type.startsWith("customer.subscription.") && typeof obj.id === "string";
  if (isCheckout || isSubEvent) {
    const [seen] = await db.select({ id: billingEvents.id }).from(billingEvents).where(eq(billingEvents.id, event.id)).limit(1);
    if (seen) return { duplicate: true };
  }
  if (isCheckout) {
    prefetched = await stripeRequest<StripeSubscription>(cfg, "GET", `/subscriptions/${encodeURIComponent(idOf(obj.subscription)!)}`).catch((e) => {
      console.error(`[billing] could not fetch subscription after checkout (will sync from subscription events): ${(e as Error).message}`);
      return null;
    });
  } else if (isSubEvent) {
    // Events can arrive out of order or late: apply the subscription's CURRENT state from Stripe, not
    // the event's snapshot. A transient fetch failure throws (→ 500) so Stripe retries the event.
    prefetched = await stripeRequest<StripeSubscription>(cfg, "GET", `/subscriptions/${encodeURIComponent(String(obj.id))}`).catch((e) => {
      if (e instanceof StripeError && e.status === 404) {
        console.warn(`[billing] subscription ${String(obj.id)} not found in Stripe; using the ${event.type} payload`);
        return null;
      }
      throw e;
    });
  }

  let duplicateToCancel: { orgId: string; subscriptionId: string; keptSubscriptionId: string | null } | null = null;
  const result = await db.transaction(async (tx) => {
    const ins = await tx
      .insert(billingEvents)
      .values({ id: event.id, type: event.type, stripeCreatedAt: eventAt, outcome: "applied" })
      .onConflictDoNothing()
      .returning({ id: billingEvents.id });
    if (!ins.length) return { duplicate: true } as const;

    let org: Org | null = null;
    let outcome: "applied" | "ignored" = "ignored";
    const meta = (obj.metadata ?? {}) as Record<string, string>;

    switch (event.type) {
      case "checkout.session.completed": {
        if (obj.mode !== "subscription") break;
        const ref = typeof obj.client_reference_id === "string" ? obj.client_reference_id : (meta.org_id ?? null);
        org = await resolveOrg(tx, idOf(obj.customer), ref);
        if (!org) break;
        // Lock the row so concurrent subscription events serialize behind us.
        await tx.execute(sql`select id from organizations where id = ${org.id} for update`);
        org = await loadOrg(org.id, tx);
        const newSubId = idOf(obj.subscription);
        if (newSubId && org.stripeSubscriptionId && org.stripeSubscriptionId !== newSubId && hasLiveSubscription(org)) {
          // A second checkout completed while the org already pays for a subscription: never re-point.
          // Cancel the newer one (after commit) or flag it for manual review.
          console.error(`[billing] org ${org.id} completed a second checkout (${newSubId}) while ${org.stripeSubscriptionId} is ${org.subscriptionStatus}; cancelling the newer subscription`);
          await audit(sysCtx(org.id), "billing.duplicate_subscription", { type: "organization", id: org.id }, { keptSubscriptionId: org.stripeSubscriptionId, duplicateSubscriptionId: newSubId, sessionId: obj.id, eventId: event.id }, tx);
          if (!prefetched || isLiveStatus(prefetched.status)) duplicateToCancel = { orgId: org.id, subscriptionId: newSubId, keptSubscriptionId: org.stripeSubscriptionId };
          outcome = "ignored";
          break;
        }
        const customerId = idOf(obj.customer);
        await tx
          .update(organizations)
          .set({ stripeCustomerId: org.stripeCustomerId ?? customerId, stripeSubscriptionId: idOf(obj.subscription) ?? org.stripeSubscriptionId, updatedAt: new Date() })
          .where(eq(organizations.id, org.id));
        org = await loadOrg(org.id, tx);
        if (prefetched) await applySubscription(tx, cfg, org, prefetched, eventAt, event.id);
        await audit(sysCtx(org.id), "billing.checkout_complete", { type: "organization", id: org.id }, { sessionId: obj.id, eventId: event.id }, tx);
        outcome = "applied";
        break;
      }
      case "customer.subscription.created":
      case "customer.subscription.updated":
      case "customer.subscription.deleted": {
        const sub = prefetched ?? (obj as unknown as StripeSubscription);
        org = await resolveOrg(tx, idOf(sub.customer), sub.metadata?.org_id ?? null);
        if (!org) break;
        await tx.execute(sql`select id from organizations where id = ${org.id} for update`);
        org = await loadOrg(org.id, tx);
        outcome = await applySubscription(tx, cfg, org, sub, eventAt, event.id, event.type === "customer.subscription.deleted");
        break;
      }
      case "invoice.paid":
      case "invoice.payment_failed": {
        org = await resolveOrg(tx, idOf(obj.customer), null);
        if (!org) break;
        await tx.execute(sql`select id from organizations where id = ${org.id} for update`);
        org = await loadOrg(org.id, tx);
        const subId = invoiceSubscriptionId(obj);
        if (!subId || subId !== org.stripeSubscriptionId) break;
        if (event.type === "invoice.paid") {
          const recovering = org.subscriptionStatus === "past_due" || org.subscriptionStatus === "unpaid";
          await writePlan(tx, org, { pastDueSince: null, ...(recovering ? { subscriptionStatus: "active" } : {}) }, cfg, now, "invoice.paid", event.id);
          await audit(sysCtx(org.id), "billing.invoice_paid", { type: "organization", id: org.id }, { invoiceId: obj.id, eventId: event.id }, tx);
        } else {
          const toPastDue = org.subscriptionStatus === "active" || org.subscriptionStatus === "trialing";
          await writePlan(tx, org, { pastDueSince: org.pastDueSince ?? eventAt, ...(toPastDue ? { subscriptionStatus: "past_due" } : {}) }, cfg, now, "invoice.payment_failed", event.id);
          await audit(sysCtx(org.id), "billing.payment_failed", { type: "organization", id: org.id }, { invoiceId: obj.id, eventId: event.id, attempt: obj.attempt_count ?? null }, tx);
        }
        outcome = "applied";
        break;
      }
      default:
        break;
    }
    await tx.update(billingEvents).set({ orgId: org?.id ?? null, outcome }).where(eq(billingEvents.id, event.id));
    return { duplicate: false, outcome, orgId: org?.id ?? null } as const;
  });
  if (duplicateToCancel) await cancelDuplicateSubscription(cfg, duplicateToCancel, event.id);
  return result;
}

/**
 * Cancels a duplicate subscription immediately (network, outside any transaction). If Stripe refuses,
 * the org is flagged for manual review in the audit log — the event itself is already recorded.
 */
async function cancelDuplicateSubscription(cfg: BillingConfig, d: { orgId: string; subscriptionId: string; keptSubscriptionId: string | null }, eventId: string) {
  try {
    await stripeRequest(cfg, "DELETE", `/subscriptions/${encodeURIComponent(d.subscriptionId)}`, {}, { idempotencyKey: `cancel-duplicate-${d.subscriptionId}` });
    await audit(sysCtx(d.orgId), "billing.duplicate_subscription_canceled", { type: "organization", id: d.orgId }, { ...d, eventId, note: "Any first invoice on the duplicate may need a refund in Stripe." });
  } catch (e) {
    console.error(`[billing] MANUAL REVIEW NEEDED: could not cancel duplicate subscription ${d.subscriptionId} for org ${d.orgId}: ${(e as Error).message}`);
    await audit(sysCtx(d.orgId), "billing.duplicate_subscription_review", { type: "organization", id: d.orgId }, { ...d, eventId, needsManualReview: true, error: (e as Error).message.slice(0, 300) });
  }
}

/* ─────────────────────────── Grace-period enforcement ─────────────────────────── */

/**
 * Downgrades orgs whose past-due grace period has ended (plan → free; data untouched).
 * Runs lazily on session load (see auth/session.ts) and from the worker loop; idempotent.
 */
export async function enforceBillingGrace(orgId?: string, now = new Date()): Promise<number> {
  const cfg = billingConfig();
  const cutoff = new Date(now.getTime() - cfg.graceDays * 864e5);
  const rows = await db
    .select()
    .from(organizations)
    .where(
      and(
        eq(organizations.planSource, "subscription"),
        inArray(organizations.subscriptionStatus, ["past_due", "unpaid"]),
        isNotNull(organizations.pastDueSince),
        sql`${organizations.pastDueSince} <= ${cutoff}`,
        ne(organizations.plan, "free"),
        orgId ? eq(organizations.id, orgId) : undefined,
      ),
    )
    .limit(500);
  for (const o of rows) {
    await db.transaction(async (tx) => {
      const [u] = await tx
        .update(organizations)
        .set({ plan: "free", updatedAt: new Date() })
        .where(and(eq(organizations.id, o.id), ne(organizations.plan, "free")))
        .returning({ id: organizations.id });
      if (u) await audit(sysCtx(o.id), "organization.plan_change", { type: "organization", id: o.id }, { from: o.plan, to: "free", via: "billing_grace_expired", pastDueSince: o.pastDueSince }, tx);
    });
  }
  return rows.length;
}

/** Plan to enforce for a freshly loaded org row (grace-aware). */
export function effectivePlanFor(o: Pick<Org, "plan" | "planSource" | "subscriptionPlan" | "subscriptionStatus" | "pastDueSince">, now = new Date()): PlanId {
  if (o.planSource !== "subscription") return entitledPlan(o, 0, now);
  return entitledPlan(o, billingConfig().graceDays, now);
}

/* ─────────────────────────── Account / company deletion ─────────────────────────── */

export type SubscriptionCancelResult =
  | { status: "none" } // no subscription that could still charge
  | { status: "canceled"; subscriptionId: string }
  | { status: "already_canceled"; subscriptionId: string } // Stripe no longer knows it
  | { status: "billing_off"; subscriptionId: string }; // a subscription is recorded but billing is switched off: manual review

/**
 * Cancels the org's Stripe subscription immediately, before the organization is deleted (account
 * deletion). No-op when there is nothing that could still charge. With billing switched off nothing
 * can be called: the result says so and the caller records it for manual review. Throws (and the
 * deletion is stopped, nothing deleted) when Stripe refuses, so a deleted company is never billed again.
 */
export async function cancelSubscriptionForDeletion(orgId: string): Promise<SubscriptionCancelResult> {
  const o = await loadOrg(orgId);
  if (!hasLiveSubscription(o)) return { status: "none" };
  const subscriptionId = o.stripeSubscriptionId!;
  const cfg = billingConfig();
  if (!cfg.enabled) {
    console.error(`[billing] MANUAL REVIEW NEEDED: org ${orgId} is being deleted with subscription ${subscriptionId} (${o.subscriptionStatus}) while billing is off; cancel it in Stripe.`);
    return { status: "billing_off", subscriptionId };
  }
  try {
    await stripeRequest(cfg, "DELETE", `/subscriptions/${encodeURIComponent(subscriptionId)}`, {}, { idempotencyKey: `account-deletion-${subscriptionId}` });
    return { status: "canceled", subscriptionId };
  } catch (e) {
    if (e instanceof StripeError && (e.status === 404 || e.stripeCode === "resource_missing")) return { status: "already_canceled", subscriptionId };
    if (e instanceof StripeError) {
      console.error(`[billing] could not cancel ${subscriptionId} for deletion of org ${orgId}: ${e.status} ${e.stripeCode ?? ""} ${e.message}`);
      throw new AppError("invalid", "We couldn't cancel your subscription with Stripe just now, so nothing was deleted. Please try again in a few minutes.");
    }
    throw e;
  }
}
