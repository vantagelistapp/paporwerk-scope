import "server-only";
import { and, eq, gte, sql } from "drizzle-orm";
import { db, type DbOrTx } from "@/server/db";
import { aiUsage, organizations } from "@/server/db/schema";
import { env } from "@/server/env";
import { planFor } from "@/lib/plans";
import type { OrgContext } from "@/server/context";
import { limitReached } from "@/server/errors";
import { PaidCallError } from "@/server/ai/paid-error";

export { PaidCallError } from "@/server/ai/paid-error";

function monthStart(d = new Date()) {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
}

/**
 * Spend sums count every row's cost: "ok" (actual), "failed" (billed failures — truncated, refused,
 * unparseable replies carry their real cost) and "reserved" (paid calls in flight, at their estimate;
 * a reservation left by a crashed process keeps counting — conservative). "blocked" rows cost 0.
 * Operations count "ok" and in-flight "reserved" runs.
 */
export async function usageThisMonth(orgId: string, tx: DbOrTx = db) {
  const since = monthStart();
  const [r] = await tx
    .select({
      ops: sql<number>`count(*) filter (where ${aiUsage.status} in ('ok', 'reserved'))`.mapWith(Number),
      micros: sql<number>`coalesce(sum(${aiUsage.costMicros}), 0)`.mapWith(Number),
    })
    .from(aiUsage)
    .where(and(eq(aiUsage.orgId, orgId), gte(aiUsage.createdAt, since)));
  return { ops: r?.ops ?? 0, micros: r?.micros ?? 0 };
}

export async function globalSpendThisMonth(tx: DbOrTx = db) {
  const [r] = await tx
    .select({ micros: sql<number>`coalesce(sum(${aiUsage.costMicros}), 0)`.mapWith(Number) })
    .from(aiUsage)
    .where(gte(aiUsage.createdAt, monthStart()));
  return r?.micros ?? 0;
}

export interface MeterSpec<T = unknown> {
  provider: { id: string; paid: boolean };
  operation: "transcribe" | "extract" | "describe_photo" | "draft";
  estimateMicros: number;
  units?: string;
  /** Actual cost from the provider's usage report; the estimate is recorded when this returns null. */
  actualMicros?: (out: T) => number | null | undefined;
}

/**
 * Effective paid-AI spend ceiling for an org this month (micro-USD): the org's own cap, never above
 * the plan's cap. The global ceiling (AI_GLOBAL_MONTHLY_LIMIT_MICROS) is enforced separately.
 */
export async function orgSpendCap(ctx: Pick<OrgContext, "orgId" | "plan">, tx: DbOrTx = db): Promise<{ orgCap: number; planCap: number; globalCap: number }> {
  const plan = planFor(ctx.plan);
  const [org] = await tx.select({ lim: organizations.aiMonthlyLimitMicros }).from(organizations).where(eq(organizations.id, ctx.orgId));
  return { orgCap: Math.min(org?.lim ?? plan.aiSpendMicrosMonthly, plan.aiSpendMicrosMonthly), planCap: plan.aiSpendMicrosMonthly, globalCap: env().AI_GLOBAL_MONTHLY_LIMIT_MICROS };
}

export type PaidAiBlock = "installation_off" | "org_off" | "no_allowance" | "cap_reached";
export interface PaidAiGate {
  allowed: boolean;
  /** Why paid AI can't run (null when allowed). */
  block: PaidAiBlock | null;
  /** User-facing explanation (null when allowed). */
  reason: string | null;
  orgCap: number;
  planCap: number;
  globalCap: number;
  spentMicros: number;
  globalSpentMicros: number;
}

/**
 * THE gate for every paid provider call (drafting, extraction, photo descriptions, transcription):
 *  1. installation kill switch AI_DRAFTING_ENABLED and AI_GLOBAL_MONTHLY_LIMIT_MICROS > 0,
 *  2. the org's opt-in (Settings → AI; owner/admin),
 *  3. the org's monthly cap (org override, never above the plan) and the global cap — with
 *     `estimateMicros`, the call must also fit under both.
 * metered() calls it under a lock before reserving spend, so a paid call can't bypass it.
 */
export async function paidAiAllowed(ctx: Pick<OrgContext, "orgId" | "plan">, opts: { estimateMicros?: number; tx?: DbOrTx } = {}): Promise<PaidAiGate> {
  const tx = opts.tx ?? db;
  const est = Math.max(0, opts.estimateMicros ?? 0);
  const [caps, used, globalSpent, [org]] = await Promise.all([
    orgSpendCap(ctx, tx),
    usageThisMonth(ctx.orgId, tx),
    globalSpendThisMonth(tx),
    tx.select({ on: organizations.aiDraftingEnabled }).from(organizations).where(eq(organizations.id, ctx.orgId)),
  ]);
  const base = { ...caps, spentMicros: used.micros, globalSpentMicros: globalSpent };
  const no = (block: PaidAiBlock, reason: string): PaidAiGate => ({ ...base, allowed: false, block, reason });
  if (!env().AI_DRAFTING_ENABLED || caps.globalCap <= 0) return no("installation_off", "Paid AI is turned off for this installation.");
  if (!org?.on) return no("org_off", "AI is turned off for your organization. An owner or admin can turn it on in Settings.");
  if (caps.orgCap <= 0) return no("no_allowance", "Your plan has no AI spending allowance.");
  const over = (spent: number, cap: number) => spent >= cap || spent + est > cap;
  if (over(used.micros, caps.orgCap) || over(globalSpent, caps.globalCap)) return no("cap_reached", "AI spending limit reached for this month. Deterministic processing is still available.");
  return { ...base, allowed: true, block: null, reason: null };
}

/** Advisory-lock key serializing paid-spend reservations (org + global caps are checked under it). */
const SPEND_LOCK_KEY = 0x5c09e_a1;

/**
 * Enforces hard limits BEFORE invoking a provider:
 *  1. Plan operation quota (applies to free rules engine too — "AI processing" runs).
 *  2. Paid providers: paidAiAllowed() (kill switch, org opt-in, org + global caps incl. this
 *     call's estimate), checked and RESERVED atomically: under a transaction-scoped advisory lock
 *     a "reserved" usage row at the estimate is inserted, so concurrent runs see each other's
 *     in-flight spend and can't overshoot a cap. After the call the row is settled to the actual
 *     cost ("ok"), or to the billed cost of a failed call ("failed"; PaidCallError.costMicros).
 * Records usage (ok / blocked / failed).
 */
export async function metered<T>(ctx: OrgContext, spec: MeterSpec<T>, fn: () => Promise<T>): Promise<T> {
  const plan = planFor(ctx.plan);
  const row = (status: "ok" | "blocked" | "failed" | "reserved", cost: number) => ({
    orgId: ctx.orgId, userId: ctx.userId, provider: spec.provider.id, operation: spec.operation, units: spec.units ?? "1", costMicros: Math.max(0, Math.ceil(cost)), status,
  });
  const opsLimit = () => limitReached(`Monthly processing limit reached (${plan.aiOpsMonthly} runs on the ${plan.name} plan).`);

  if (!spec.provider.paid) {
    const used = await usageThisMonth(ctx.orgId);
    if (used.ops >= plan.aiOpsMonthly) {
      await db.insert(aiUsage).values(row("blocked", 0));
      throw opsLimit();
    }
    try {
      const out = await fn();
      await db.insert(aiUsage).values(row("ok", 0));
      return out;
    } catch (e) {
      await db.insert(aiUsage).values(row("failed", 0));
      throw e;
    }
  }

  const estimate = Math.max(0, Math.ceil(spec.estimateMicros));
  const reserved = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${SPEND_LOCK_KEY})`);
    const used = await usageThisMonth(ctx.orgId, tx);
    if (used.ops >= plan.aiOpsMonthly) {
      await tx.insert(aiUsage).values(row("blocked", 0));
      return { error: opsLimit() };
    }
    const gate = await paidAiAllowed(ctx, { estimateMicros: estimate, tx });
    if (!gate.allowed) {
      await tx.insert(aiUsage).values(row("blocked", 0));
      return { error: limitReached(gate.reason ?? "Paid AI is not available.") };
    }
    const [r] = await tx.insert(aiUsage).values(row("reserved", estimate)).returning({ id: aiUsage.id });
    return { id: r.id };
  });
  if ("error" in reserved) throw reserved.error;
  const settle = (status: "ok" | "failed", cost: number) =>
    db.update(aiUsage).set({ status, costMicros: Math.max(0, Math.ceil(cost)) }).where(and(eq(aiUsage.id, reserved.id), eq(aiUsage.orgId, ctx.orgId)));
  let out: T;
  try {
    out = await fn();
  } catch (e) {
    // Billed failures (truncated / refused / unparseable reply) are charged at their real cost.
    await settle("failed", e instanceof PaidCallError ? e.costMicros : 0);
    throw e;
  }
  const actual = spec.actualMicros?.(out);
  await settle("ok", typeof actual === "number" && actual >= 0 ? actual : estimate);
  return out;
}
