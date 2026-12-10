/**
 * Business reports: metric definitions (pure, isomorphic, decimal-only money). The server loads raw
 * rows with SQL (src/server/services/reports.ts); everything that DEFINES a number lives here so it
 * is unit-tested with fixed fixtures and the "How this is calculated" text can't drift from the code.
 */
import { D, dec, money2 } from "@/lib/calc/decimal";
import { deriveEstimateStatus, type EstimateStatus } from "@/lib/invoicing/estimate-status";
import { daysBetween, dayKey } from "@/lib/schedule/time";
import { bucketOf, type Granularity } from "./range";

/* ───────────── percentages & comparisons ───────────── */

/** n ÷ d as a percentage with one decimal ("42.9"), or null when d is 0. */
export function ratioPct(n: number | string, d: number | string): string | null {
  const den = dec(d);
  if (den.isZero()) return null;
  return dec(n).div(den).times(100).toDecimalPlaces(1, D.ROUND_HALF_UP).toFixed(1);
}

export interface Delta {
  /** "+12%", "−3.5 pts", "New" */
  text: string;
  direction: "up" | "down" | "flat";
}
/**
 * Change against the previous period. kind "pct": relative change of an amount or count; kind "pts":
 * difference of two percentages in percentage points. Null when there is nothing to compare (or
 * both periods are zero).
 */
export function compareValues(cur: string | number | null, prev: string | number | null, kind: "pct" | "pts" = "pct"): Delta | null {
  if (cur === null || prev === null) return null;
  const c = dec(cur);
  const p = dec(prev);
  const fmt = (v: InstanceType<typeof D>, unit: string) => {
    const dir = v.isZero() ? "flat" : v.isPositive() ? "up" : "down";
    return { text: `${dir === "up" ? "+" : dir === "down" ? "−" : "±"}${v.abs().toString()}${unit}`, direction: dir } as Delta;
  };
  if (kind === "pts") return fmt(c.minus(p).toDecimalPlaces(1, D.ROUND_HALF_UP), " pts");
  if (p.isZero()) return c.isZero() ? null : { text: "New", direction: "up" };
  return fmt(c.minus(p).div(p.abs()).times(100).toDecimalPlaces(0, D.ROUND_HALF_UP), "%");
}

/* ───────────── sales: estimates & scopes of work ───────────── */

/** Raw facts about one estimate / Scope of Work document (one SQL row). */
export interface ProposalRaw {
  id: string;
  kind: "estimate" | "scope_of_work";
  number: string;
  title: string;
  projectId: string;
  projectName: string;
  createdBy: string | null;
  sentAt: Date | null;
  clientResponse: string | null;
  clientResponseAt: Date | null;
  clientResponseRevisionId: string | null;
  clientResponseMethod: string | null;
  /** Latest approved revision (null: never approved → draft, not a proposal yet). */
  approvedId: string | null;
  approvedAt: Date | null;
  clientSignedAt: Date | null;
  /** Total of the approved revision's pricing block (decimal string) or null when unpriced. */
  total: string | null;
  validDays: number | null;
  /** First non-revoked signature request on the approved revision. */
  firstSigAt: Date | null;
  /** A declined signature request on the approved revision. */
  declinedSig: { issuedAt: Date; respondedAt: Date | null } | null;
  firstShareAt: Date | null;
}

export type ProposalStatus = Exclude<EstimateStatus, "draft"> | "draft";

export interface Proposal {
  id: string;
  kind: ProposalRaw["kind"];
  number: string;
  title: string;
  projectId: string;
  projectName: string;
  createdBy: string | null;
  status: ProposalStatus;
  issuedAt: Date | null;
  respondedAt: Date | null;
  total: string | null;
}

/**
 * Status of one proposal, with exactly the app's estimate rules (src/lib/invoicing/estimate-status.ts):
 * the latest approved revision decides; an answer recorded for an older revision doesn't count
 * (declined Rev 1 then accepted Rev 2 → accepted). Scopes of Work have no recorded-answer flow and
 * don't expire: they are accepted by client e-signature, declined by a declined signature request.
 */
export function deriveProposal(r: ProposalRaw, now: Date): Proposal {
  const base = { id: r.id, kind: r.kind, number: r.number, title: r.title, projectId: r.projectId, projectName: r.projectName, createdBy: r.createdBy, total: r.total };
  if (!r.approvedId) return { ...base, status: "draft", issuedAt: null, respondedAt: null };
  const estimate = r.kind === "estimate";
  const sigs = [
    ...(r.firstSigAt ? [{ status: "pending", issuedAt: r.firstSigAt, respondedAt: null }] : []),
    ...(r.declinedSig ? [{ status: "declined", issuedAt: r.declinedSig.issuedAt, respondedAt: r.declinedSig.respondedAt }] : []),
  ];
  const v = deriveEstimateStatus({
    approved: { id: r.approvedId, approvedAt: r.approvedAt, clientSignedAt: r.clientSignedAt, validDays: estimate ? r.validDays : null },
    sentAt: estimate ? r.sentAt : null,
    response: estimate && (r.clientResponse === "accepted" || r.clientResponse === "declined") ? { kind: r.clientResponse, at: r.clientResponseAt, revisionId: r.clientResponseRevisionId, method: r.clientResponseMethod } : null,
    signatures: sigs,
    shareLinksCreatedAt: r.firstShareAt ? [r.firstShareAt] : [],
    now,
  });
  return { ...base, status: v.status, issuedAt: v.issuedAt, respondedAt: v.respondedAt };
}

export interface SalesSummary {
  sent: number;
  accepted: number;
  declined: number;
  expired: number;
  /** Sent, no answer yet, still valid. */
  pending: number;
  /** accepted ÷ (accepted + declined + expired) */
  winRateDecided: string | null;
  /** accepted ÷ sent */
  winRateSent: string | null;
  sentValue: string;
  acceptedValue: string;
  /** Proposals sent in the range without a price (counted, but no value). */
  unpriced: number;
}

/** Proposals SENT in [from, to] (org-local days), with their status today. */
export function inRange(p: Proposal, from: string, to: string, tz: string): boolean {
  if (!p.issuedAt) return false;
  const d = dayKey(p.issuedAt, tz);
  return d >= from && d <= to;
}

export function summarizeSales(cohort: Proposal[]): SalesSummary {
  const n = (s: ProposalStatus) => cohort.filter((p) => p.status === s).length;
  const accepted = n("accepted");
  const declined = n("declined");
  const expired = n("expired");
  const sum = (xs: Proposal[]) => money2(xs.reduce((a, p) => a.plus(dec(p.total)), new D(0)));
  return {
    sent: cohort.length,
    accepted,
    declined,
    expired,
    pending: n("sent"),
    winRateDecided: ratioPct(accepted, accepted + declined + expired),
    winRateSent: ratioPct(accepted, cohort.length),
    sentValue: sum(cohort),
    acceptedValue: sum(cohort.filter((p) => p.status === "accepted")),
    unpriced: cohort.filter((p) => p.total === null).length,
  };
}

/** Open proposals right now (sent, unanswered, not expired) — the pipeline. */
export function pipeline(all: Proposal[]): { count: number; value: string } {
  const open = all.filter((p) => p.status === "sent");
  return { count: open.length, value: money2(open.reduce((a, p) => a.plus(dec(p.total)), new D(0))) };
}

/** Sent / accepted counts per bucket (by the day each proposal was sent). */
export function salesTrend(cohort: Proposal[], buckets: string[], g: Granularity, tz: string) {
  const map = new Map(buckets.map((b) => [b, { bucket: b, sent: 0, accepted: 0 }]));
  for (const p of cohort) {
    const row = p.issuedAt ? map.get(bucketOf(dayKey(p.issuedAt, tz), g)) : undefined;
    if (!row) continue;
    row.sent++;
    if (p.status === "accepted") row.accepted++;
  }
  return [...map.values()];
}

/**
 * A job's value: its contract (the active Scope of Work baseline, else the most recently accepted
 * estimate) plus every approved change order (locked totals; credits are negative).
 */
export function jobValue(contract: string | null, approvedChangeOrders: string): string | null {
  if (contract === null) return null;
  return money2(dec(contract).plus(dec(approvedChangeOrders)));
}
export function average(values: string[]): string | null {
  if (!values.length) return null;
  return money2(values.reduce((a, v) => a.plus(dec(v)), new D(0)).div(values.length));
}

/* ───────────── change orders ───────────── */

export interface CoFact {
  status: string;
  /** Locked total for approved COs, current computed total otherwise (decimal string, credits negative). */
  total: string;
}
export interface CoSummary {
  approvedCount: number;
  pendingCount: number;
  declinedCount: number;
  /** Σ approved change orders with a positive total. */
  adds: string;
  /** Σ approved change orders with a negative total (≤ 0). */
  credits: string;
  /** adds + credits */
  net: string;
  pendingValue: string;
  declinedValue: string;
}
export const PENDING_CO = ["issued", "acknowledged"];

export function summarizeChangeOrders(cos: CoFact[]): CoSummary {
  const sum = (xs: CoFact[]) => xs.reduce((a, c) => a.plus(dec(c.total)), new D(0));
  const approved = cos.filter((c) => c.status === "approved");
  const adds = sum(approved.filter((c) => dec(c.total).isPositive() && !dec(c.total).isZero()));
  const credits = sum(approved.filter((c) => dec(c.total).isNegative()));
  return {
    approvedCount: approved.length,
    pendingCount: cos.filter((c) => PENDING_CO.includes(c.status)).length,
    declinedCount: cos.filter((c) => c.status === "declined").length,
    adds: money2(adds),
    credits: money2(credits),
    net: money2(adds.plus(credits)),
    pendingValue: money2(sum(cos.filter((c) => PENDING_CO.includes(c.status)))),
    declinedValue: money2(sum(cos.filter((c) => c.status === "declined"))),
  };
}

/* ───────────── receivables ───────────── */

export const AGING_BUCKETS = ["current", "1_30", "31_60", "61_90", "90_plus"] as const;
export type AgingBucket = (typeof AGING_BUCKETS)[number];
export const AGING_LABELS: Record<AgingBucket, string> = { current: "Not due yet", "1_30": "1–30 days", "31_60": "31–60 days", "61_90": "61–90 days", "90_plus": "Over 90 days" };

/** Days past due on `today` (org-local): due today or later → current; 1–30; 31–60; 61–90; 91+. */
export function agingBucket(dueDate: string, today: string): AgingBucket {
  const late = daysBetween(dueDate, today);
  if (late <= 0) return "current";
  if (late <= 30) return "1_30";
  if (late <= 60) return "31_60";
  if (late <= 90) return "61_90";
  return "90_plus";
}
