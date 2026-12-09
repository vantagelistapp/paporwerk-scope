import "server-only";
import { and, eq, gte, sql } from "drizzle-orm";
import { db } from "@/server/db";
import { aiUsage, organizations } from "@/server/db/schema";
import { env } from "@/server/env";
import { planFor } from "@/lib/plans";
import type { OrgContext } from "@/server/context";
import { limitReached } from "@/server/errors";

function monthStart(d = new Date()) {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
}

export async function usageThisMonth(orgId: string) {
  const since = monthStart();
  const [r] = await db
    .select({
      ops: sql<number>`count(*) filter (where ${aiUsage.status} = 'ok')`.mapWith(Number),
      micros: sql<number>`coalesce(sum(${aiUsage.costMicros}) filter (where ${aiUsage.status} = 'ok'), 0)`.mapWith(Number),
    })
    .from(aiUsage)
    .where(and(eq(aiUsage.orgId, orgId), gte(aiUsage.createdAt, since)));
  return { ops: r?.ops ?? 0, micros: r?.micros ?? 0 };
}

export async function globalSpendThisMonth() {
  const [r] = await db
    .select({ micros: sql<number>`coalesce(sum(${aiUsage.costMicros}), 0)`.mapWith(Number) })
    .from(aiUsage)
    .where(and(gte(aiUsage.createdAt, monthStart()), eq(aiUsage.status, "ok")));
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
export async function orgSpendCap(ctx: Pick<OrgContext, "orgId" | "plan">): Promise<{ orgCap: number; planCap: number; globalCap: number }> {
  const plan = planFor(ctx.plan);
  const [org] = await db.select({ lim: organizations.aiMonthlyLimitMicros }).from(organizations).where(eq(organizations.id, ctx.orgId));
  return { orgCap: Math.min(org?.lim ?? plan.aiSpendMicrosMonthly, plan.aiSpendMicrosMonthly), planCap: plan.aiSpendMicrosMonthly, globalCap: env().AI_GLOBAL_MONTHLY_LIMIT_MICROS };
}

/**
 * Enforces hard limits BEFORE invoking a provider:
 *  1. Plan operation quota (applies to free rules engine too — "AI processing" runs).
 *  2. Paid providers: org monthly spend ceiling (org override or plan) AND global ceiling
 *     AI_GLOBAL_MONTHLY_LIMIT_MICROS (default 0 → paid AI effectively disabled).
 * Records usage (ok / blocked / failed).
 */
export async function metered<T>(ctx: OrgContext, spec: MeterSpec<T>, fn: () => Promise<T>): Promise<T> {
  const plan = planFor(ctx.plan);
  const used = await usageThisMonth(ctx.orgId);
  const record = (status: "ok" | "blocked" | "failed", cost: number) =>
    db.insert(aiUsage).values({
      orgId: ctx.orgId, userId: ctx.userId, provider: spec.provider.id, operation: spec.operation,
      units: spec.units ?? "1", costMicros: cost, status,
    });

  if (used.ops >= plan.aiOpsMonthly) {
    await record("blocked", 0);
    throw limitReached(`Monthly processing limit reached (${plan.aiOpsMonthly} runs on the ${plan.name} plan).`);
  }
  if (spec.provider.paid) {
    const { orgCap: orgLimit, globalCap: globalLimit } = await orgSpendCap(ctx);
    if (used.micros + spec.estimateMicros > orgLimit || (await globalSpendThisMonth()) + spec.estimateMicros > globalLimit) {
      await record("blocked", 0);
      throw limitReached("AI spending limit reached for this month. Deterministic processing is still available.");
    }
  }
  try {
    const out = await fn();
    const actual = spec.provider.paid ? spec.actualMicros?.(out) : 0;
    await record("ok", spec.provider.paid ? (typeof actual === "number" && actual >= 0 ? actual : spec.estimateMicros) : 0);
    return out;
  } catch (e) {
    await record("failed", 0);
    throw e;
  }
}
