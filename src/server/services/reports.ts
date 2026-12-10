import "server-only";
import { eq, sql, type SQL } from "drizzle-orm";
import { db } from "@/server/db";
import { organizations } from "@/server/db/schema";
import { assertCan, can, type OrgContext } from "@/server/context";
import { projectScopeSql } from "@/server/tenancy";
import { audit } from "@/server/audit";
import { invalid, limitReached } from "@/server/errors";
import { planFor } from "@/lib/plans";
import { PROJECT_MODES, PROJECT_MODE_LABELS, ROLE_META, type ProjectMode, type Role } from "@/lib/contracts/domain";
import { D, dec, money2 } from "@/lib/calc/decimal";
import { addDays, dayKey, orgTimeZone, startOfDay } from "@/lib/schedule/time";
import { ESTIMATE_STATUS_META } from "@/lib/invoicing/estimate-status";
import { bucketOf, bucketsFor, formatRange, resolveRange, type ReportRange } from "@/lib/reports/range";
import {
  AGING_BUCKETS, AGING_LABELS, PENDING_CO, agingBucket, average, compareValues, deriveProposal, inRange, jobValue, pipeline, ratioPct, salesTrend, summarizeChangeOrders, summarizeSales,
  type AgingBucket, type CoSummary, type Delta, type Proposal, type ProposalRaw, type SalesSummary,
} from "@/lib/reports/metrics";
import { toCsv } from "./exports";

/**
 * Business reports (/app/reports): sales (estimates & scopes of work), change orders, money
 * (invoices & payments) and crew activity for a date range in the org's time zone.
 *
 * - Every query is raw SQL filtered by `org_id = ctx.orgId` (plus `projectScopeSql`, a no-op for the
 *   office roles that hold `reports.view`), aggregated in Postgres where it can be, and every money
 *   value stays a decimal string (NUMERIC → string → decimal.js). Metric definitions live in
 *   src/lib/reports/metrics.ts (unit-tested).
 * - Access: `reports.view` (office roles) + plan feature `reports` (Pro+). Sales, change orders and
 *   money need `pricing.view`; money also `invoices.view`. Field techs have no reports.
 */

export const REPORT_SECTIONS = ["sales", "change-orders", "money", "crew"] as const;
export type ReportSection = (typeof REPORT_SECTIONS)[number];

export function reportsEnabled(ctx: Pick<OrgContext, "plan">) {
  return planFor(ctx.plan).features.reports;
}

export interface ReportAccess {
  /** Sales + change orders (contract values). */
  pricing: boolean;
  /** Invoices & payments. */
  money: boolean;
}
export function reportAccess(ctx: OrgContext): ReportAccess {
  const pricing = can(ctx, "pricing.view");
  return { pricing, money: pricing && can(ctx, "invoices.view") };
}

export interface ReportMember {
  id: string;
  name: string;
  role: Role | null;
}

export interface ReportScope {
  tz: string;
  today: string;
  range: ReportRange;
  member: ReportMember | null;
  projectType: ProjectMode | null;
  members: ReportMember[];
  currency: string;
  access: ReportAccess;
  /** UTC instants [start, end) of the range and of the previous period. */
  start: Date;
  end: Date;
  prevStart: Date;
  prevEnd: Date;
  rangeLabel: string;
  prevLabel: string;
}

export type ReportQuery = { preset?: string | null; from?: string | null; to?: string | null; member?: string | null; type?: string | null };

const UUID = /^[0-9a-f-]{36}$/i;

/** Validates the filters (unknown member / type are dropped) and resolves the range in the org time zone. */
export async function reportScope(ctx: OrgContext, q: ReportQuery, now: Date = new Date()): Promise<ReportScope> {
  assertCan(ctx, "reports.view");
  if (!reportsEnabled(ctx)) throw limitReached(`Business reports are part of the Pro and Business plans.`);
  const [org] = await db.select({ tz: organizations.timeZone, currency: organizations.currency }).from(organizations).where(eq(organizations.id, ctx.orgId)).limit(1);
  const tz = orgTimeZone(org?.tz);
  const today = dayKey(now, tz);
  const range = resolveRange(q, today);
  const members = await listReportMembers(ctx);
  const member = q.member && UUID.test(q.member) ? (members.find((m) => m.id === q.member) ?? null) : null;
  const projectType = (PROJECT_MODES as readonly string[]).includes(q.type ?? "") ? (q.type as ProjectMode) : null;
  return {
    tz, today, range, member, projectType, members, currency: org?.currency ?? "USD", access: reportAccess(ctx),
    start: startOfDay(range.from, tz), end: startOfDay(addDays(range.to, 1), tz),
    prevStart: startOfDay(range.prevFrom, tz), prevEnd: startOfDay(addDays(range.prevTo, 1), tz),
    rangeLabel: formatRange(range.from, range.to), prevLabel: formatRange(range.prevFrom, range.prevTo),
  };
}

/** Current team members (for the crew filter and the crew table). */
async function listReportMembers(ctx: OrgContext): Promise<ReportMember[]> {
  const r = await db.execute<{ id: string; name: string; role: string }>(sql`
    select u.id, u.name, m.role from memberships m join users u on u.id = m.user_id
    where m.org_id = ${ctx.orgId} order by lower(u.name)`);
  return r.rows.map((x) => ({ id: x.id, name: x.name, role: x.role as Role }));
}

const typeCond = (s: ReportScope, col: SQL) => (s.projectType ? sql`${col} = ${s.projectType}` : sql`true`);
const asDate = (v: unknown): Date | null => (v === null || v === undefined ? null : v instanceof Date ? v : new Date(String(v)));
const inList = (ids: string[]) => sql.join(ids.map((i) => sql`${i}`), sql`, `);

/* ═══════════════════════ Sales ═══════════════════════ */

/** Every estimate / Scope of Work with an approved revision, with the facts its status derives from. */
export async function loadProposals(ctx: OrgContext, s: Pick<ReportScope, "projectType" | "member">): Promise<ProposalRaw[]> {
  const o = ctx.orgId;
  const sc = { projectType: s.projectType } as ReportScope;
  const r = await db.execute<Record<string, unknown>>(sql`
    select d.id, d.kind, d.number, d.title, d.project_id, p.name as project_name, d.created_by, d.sent_at,
      d.client_response, d.client_response_at, d.client_response_revision_id, d.client_response_method,
      a.id as approved_id, a.approved_at, a.client_signed_at, a.total, a.valid_days,
      (select min(sr.created_at) from signature_requests sr where sr.org_id = ${o} and sr.document_id = d.id and sr.revision_id = a.id and sr.status <> 'revoked') as first_sig_at,
      ds.created_at as declined_issued_at, ds.declined_at,
      (select min(l.created_at) from share_links l where l.org_id = ${o} and l.revision_id = a.id) as first_share_at
    from documents d
    join projects p on p.id = d.project_id and p.org_id = ${o}
    join lateral (
      select r.id, r.approved_at, r.client_signed_at, pr->>'total' as total,
        case when jsonb_typeof(pr->'validDays') = 'number' then (pr->>'validDays')::int end as valid_days
      from document_revisions r
      left join lateral jsonb_path_query_first(r.snapshot, '$.sections[*].blocks[*] ? (@.type == "pricing").pricing') pr on true
      where r.org_id = ${o} and r.document_id = d.id and r.status = 'approved'
      order by r.revision desc limit 1
    ) a on true
    left join lateral (
      select sr.created_at, sr.declined_at from signature_requests sr
      where sr.org_id = ${o} and sr.document_id = d.id and sr.revision_id = a.id and sr.status = 'declined'
      order by sr.declined_at desc nulls last limit 1
    ) ds on true
    where d.org_id = ${o} and d.kind in ('estimate', 'scope_of_work')
      and ${typeCond(sc, sql`p.mode`)} and ${s.member ? sql`d.created_by = ${s.member.id}` : sql`true`} and ${projectScopeSql(ctx, sql`p.id`)}`);
  return r.rows.map((x) => ({
    id: String(x.id), kind: x.kind as ProposalRaw["kind"], number: String(x.number), title: String(x.title), projectId: String(x.project_id), projectName: String(x.project_name),
    createdBy: (x.created_by as string | null) ?? null, sentAt: asDate(x.sent_at), clientResponse: (x.client_response as string | null) ?? null, clientResponseAt: asDate(x.client_response_at),
    clientResponseRevisionId: (x.client_response_revision_id as string | null) ?? null, clientResponseMethod: (x.client_response_method as string | null) ?? null,
    approvedId: (x.approved_id as string | null) ?? null, approvedAt: asDate(x.approved_at), clientSignedAt: asDate(x.client_signed_at),
    total: x.total === null || x.total === undefined || !/^-?\d+(\.\d+)?$/.test(String(x.total)) ? null : money2(dec(String(x.total))),
    validDays: x.valid_days === null || x.valid_days === undefined ? null : Number(x.valid_days),
    firstSigAt: asDate(x.first_sig_at), declinedSig: x.declined_issued_at ? { issuedAt: asDate(x.declined_issued_at)!, respondedAt: asDate(x.declined_at) } : null,
    firstShareAt: asDate(x.first_share_at),
  }));
}

/** Contract value (active baseline, else latest accepted estimate) + approved change orders, per project. */
async function contractValues(ctx: OrgContext, projectIds: string[], proposals: Proposal[]) {
  const out = new Map<string, { contract: string | null; coNet: string }>();
  if (!projectIds.length) return out;
  const r = await db.execute<{ id: string; baseline: string | null; co_net: string }>(sql`
    select p.id, b.total as baseline,
      coalesce((select sum(co.approved_total) from change_orders co where co.org_id = ${ctx.orgId} and co.project_id = p.id and co.status = 'approved'), 0)::text as co_net
    from projects p
    left join contract_baselines b on b.org_id = ${ctx.orgId} and b.project_id = p.id and b.status = 'active'
    where p.org_id = ${ctx.orgId} and p.id in (${inList(projectIds)})`);
  for (const row of r.rows) {
    const est = proposals
      .filter((p) => p.projectId === row.id && p.kind === "estimate" && p.status === "accepted" && p.total !== null)
      .sort((a, b) => (b.respondedAt?.getTime() ?? 0) - (a.respondedAt?.getTime() ?? 0))[0];
    out.set(row.id, { contract: row.baseline !== null ? money2(dec(row.baseline)) : (est?.total ?? null), coNet: money2(dec(row.co_net)) });
  }
  return out;
}

export interface SalesReport {
  summary: SalesSummary;
  prev: SalesSummary;
  pipeline: { count: number; value: string };
  avgJobValue: string | null;
  prevAvgJobValue: string | null;
  jobsWon: number;
  jobsWithoutPrice: number;
  trend: { bucket: string; sent: number; accepted: number }[];
  rows: (Proposal & { preparedBy: string | null })[];
  deltas: { sent: Delta | null; winRate: Delta | null; avgJobValue: Delta | null };
}

async function jobStats(ctx: OrgContext, cohort: Proposal[], all: Proposal[]) {
  const won = [...new Set(cohort.filter((p) => p.status === "accepted").map((p) => p.projectId))];
  const values = await contractValues(ctx, won, all);
  const priced = won.map((id) => values.get(id)).map((v) => (v ? jobValue(v.contract, v.coNet) : null)).filter((v): v is string => v !== null);
  return { avg: average(priced), won: won.length, withoutPrice: won.length - priced.length };
}

export async function salesReport(ctx: OrgContext, s: ReportScope, now: Date = new Date()): Promise<SalesReport | null> {
  if (!s.access.pricing) return null;
  const all = (await loadProposals(ctx, s)).map((r) => deriveProposal(r, now));
  const cohort = all.filter((p) => inRange(p, s.range.from, s.range.to, s.tz)).sort((a, b) => (b.issuedAt?.getTime() ?? 0) - (a.issuedAt?.getTime() ?? 0));
  const prevCohort = all.filter((p) => inRange(p, s.range.prevFrom, s.range.prevTo, s.tz));
  const summary = summarizeSales(cohort);
  const prev = summarizeSales(prevCohort);
  const [cur, before] = await Promise.all([jobStats(ctx, cohort, all), jobStats(ctx, prevCohort, all)]);
  const names = new Map(s.members.map((m) => [m.id, m.name]));
  return {
    summary, prev, pipeline: pipeline(all),
    avgJobValue: cur.avg, prevAvgJobValue: before.avg, jobsWon: cur.won, jobsWithoutPrice: cur.withoutPrice,
    trend: salesTrend(cohort, bucketsFor(s.range), s.range.granularity, s.tz),
    rows: cohort.map((p) => ({ ...p, preparedBy: p.createdBy ? (names.get(p.createdBy) ?? null) : null })),
    deltas: {
      sent: compareValues(summary.sent, prev.sent),
      winRate: compareValues(summary.winRateDecided, prev.winRateDecided, "pts"),
      avgJobValue: compareValues(cur.avg, before.avg),
    },
  };
}

/* ═══════════════════════ Change orders ═══════════════════════ */

export interface CoRow {
  id: string;
  number: number;
  title: string;
  status: string;
  projectId: string;
  projectName: string;
  /** Approved: approval date; declined: decline date; pending: sent date. */
  eventAt: Date;
  total: string | null;
}
export interface ChangeOrderReport {
  summary: CoSummary;
  prevNet: string;
  netDelta: Delta | null;
  /** net ÷ original contract value of the projects with approved COs in the range. */
  pctOfContract: string | null;
  contractBase: string;
  projectsWithoutContract: number;
  topProjects: { projectId: string; name: string; count: number; net: string; contract: string | null; pct: string | null }[];
  rows: CoRow[];
}

export async function changeOrderReport(ctx: OrgContext, s: ReportScope, now: Date = new Date()): Promise<ChangeOrderReport | null> {
  if (!s.access.pricing) return null;
  const o = ctx.orgId;
  const ev = sql`case when co.status = 'approved' then co.approved_at when co.status = 'declined' then coalesce(co.declined_at, co.updated_at) else coalesce(co.sent_at, co.created_at) end`;
  const r = await db.execute<{ id: string; number: number; title: string; status: string; project_id: string; project_name: string; approved_total: string | null; event_at: Date | string }>(sql`
    select co.id, co.number, co.title, co.status, co.project_id, p.name as project_name, co.approved_total, ${ev} as event_at
    from change_orders co
    join projects p on p.id = co.project_id and p.org_id = ${o}
    where co.org_id = ${o} and co.status in ('approved', 'declined', 'issued', 'acknowledged')
      and ${ev} >= ${s.prevStart} and ${ev} < ${s.end}
      and ${typeCond(s, sql`p.mode`)} and ${projectScopeSql(ctx, sql`p.id`)}
    order by event_at desc`);
  const all = r.rows.map((x) => ({ ...x, eventAt: asDate(x.event_at)! }));
  const cur = all.filter((x) => x.eventAt >= s.start);
  const prev = all.filter((x) => x.eventAt < s.prevEnd && x.eventAt >= s.prevStart);

  // Pending / declined change orders aren't locked: price them with the app's own engine (per project).
  const unlockedProjects = [...new Set(cur.filter((x) => x.status !== "approved").map((x) => x.project_id))];
  const live = new Map<string, string>();
  if (unlockedProjects.length) {
    const { listChangeOrders } = await import("./change-orders");
    for (let i = 0; i < unlockedProjects.length; i += 8) {
      const chunk = await Promise.all(unlockedProjects.slice(i, i + 8).map((pid) => listChangeOrders(ctx, pid)));
      for (const list of chunk) for (const c of list) live.set(c.changeOrder.id, c.total);
    }
  }
  const total = (x: (typeof all)[number]) => (x.status === "approved" ? (x.approved_total !== null ? money2(dec(x.approved_total)) : "0.00") : (live.get(x.id) ?? null));
  const rows: CoRow[] = cur.map((x) => ({ id: x.id, number: Number(x.number), title: x.title, status: x.status, projectId: x.project_id, projectName: x.project_name, eventAt: x.eventAt, total: total(x) }));
  const summary = summarizeChangeOrders(rows.map((x) => ({ status: x.status, total: x.total ?? "0" })));
  const prevSummary = summarizeChangeOrders(prev.map((x) => ({ status: x.status, total: x.status === "approved" ? (x.approved_total ?? "0") : "0" })));

  // % of original contract: approved COs in the range against the contracts of the same projects.
  const approved = rows.filter((x) => x.status === "approved");
  const byProject = new Map<string, { name: string; count: number; net: InstanceType<typeof D> }>();
  for (const x of approved) {
    const e = byProject.get(x.projectId) ?? { name: x.projectName, count: 0, net: new D(0) };
    e.count++;
    e.net = e.net.plus(dec(x.total));
    byProject.set(x.projectId, e);
  }
  const ids = [...byProject.keys()];
  const proposals = ids.length ? (await loadProposals(ctx, { projectType: null, member: null })).filter((p) => ids.includes(p.projectId)).map((p) => deriveProposal(p, now)) : [];
  const contracts = await contractValues(ctx, ids, proposals);
  let base = new D(0);
  let netWithContract = new D(0);
  let without = 0;
  const top = ids.map((id) => {
    const e = byProject.get(id)!;
    const c = contracts.get(id)?.contract ?? null;
    if (c !== null && !dec(c).isZero()) {
      base = base.plus(dec(c));
      netWithContract = netWithContract.plus(e.net);
    } else without++;
    return { projectId: id, name: e.name, count: e.count, net: money2(e.net), contract: c, pct: c !== null ? ratioPct(e.net.toString(), c) : null };
  });
  top.sort((a, b) => dec(b.net).abs().comparedTo(dec(a.net).abs()) || a.name.localeCompare(b.name));
  return {
    summary, prevNet: prevSummary.net, netDelta: compareValues(summary.net, prevSummary.net),
    pctOfContract: ratioPct(netWithContract.toString(), base.toString()), contractBase: money2(base), projectsWithoutContract: without,
    topProjects: top.slice(0, 5), rows,
  };
}

/* ═══════════════════════ Money ═══════════════════════ */

export interface OpenInvoice {
  id: string;
  number: string;
  projectName: string;
  dueDate: string;
  total: string;
  balanceDue: string;
  daysOverdue: number;
  bucket: AgingBucket;
}
export interface MoneyReport {
  invoiced: string;
  invoicedCount: number;
  collected: string;
  collectedCount: number;
  prevInvoiced: string;
  prevCollected: string;
  deltas: { invoiced: Delta | null; collected: Delta | null };
  outstanding: string;
  openCount: number;
  overdue: string;
  overdueCount: number;
  aging: { bucket: AgingBucket; label: string; amount: string; count: number }[];
  trend: { bucket: string; invoiced: string; collected: string }[];
  open: OpenInvoice[];
  issued: { id: string; number: string; projectName: string; issueDate: string; dueDate: string; status: string; total: string; amountPaid: string; balanceDue: string }[];
  /** Everything above is in the organization's currency; invoices in other currencies are only counted here. */
  otherCurrencies: { currency: string; count: number }[];
}

export async function moneyReport(ctx: OrgContext, s: ReportScope): Promise<MoneyReport | null> {
  if (!s.access.money) return null;
  const o = ctx.orgId;
  const { from, to, prevFrom, prevTo } = s.range;
  const cur = s.currency;
  const [issuedR, paidR, openR, otherR] = await Promise.all([
    db.execute<{ id: string; number: string; project_name: string; issue_date: string; due_date: string; status: string; total: string; amount_paid: string; balance_due: string }>(sql`
      select i.id, i.number, p.name as project_name, i.issue_date::text as issue_date, i.due_date::text as due_date, i.status, i.total::text as total, i.amount_paid::text as amount_paid, i.balance_due::text as balance_due
      from invoices i join projects p on p.id = i.project_id and p.org_id = ${o}
      where i.org_id = ${o} and i.currency = ${cur} and i.status not in ('draft', 'void') and i.issue_date >= ${prevFrom} and i.issue_date <= ${to}
        and ${typeCond(s, sql`p.mode`)} and ${projectScopeSql(ctx, sql`p.id`)}
      order by i.issue_date desc, i.number desc`),
    db.execute<{ day: string; amount: string; n: string }>(sql`
      select ip.received_on::text as day, sum(ip.amount)::text as amount, count(*)::text as n
      from invoice_payments ip join projects p on p.id = ip.project_id and p.org_id = ${o}
        join invoices i on i.id = ip.invoice_id and i.org_id = ${o} and i.currency = ${cur}
      where ip.org_id = ${o} and ip.status = 'recorded' and ip.received_on >= ${prevFrom} and ip.received_on <= ${to}
        and ${typeCond(s, sql`p.mode`)} and ${projectScopeSql(ctx, sql`p.id`)}
      group by ip.received_on`),
    db.execute<{ id: string; number: string; project_name: string; due_date: string; total: string; balance_due: string }>(sql`
      select i.id, i.number, p.name as project_name, i.due_date::text as due_date, i.total::text as total, i.balance_due::text as balance_due
      from invoices i join projects p on p.id = i.project_id and p.org_id = ${o}
      where i.org_id = ${o} and i.currency = ${cur} and i.status in ('sent', 'partially_paid')
        and ${typeCond(s, sql`p.mode`)} and ${projectScopeSql(ctx, sql`p.id`)}
      order by i.due_date asc`),
    db.execute<{ currency: string; n: string }>(sql`
      select i.currency, count(*)::text as n
      from invoices i join projects p on p.id = i.project_id and p.org_id = ${o}
      where i.org_id = ${o} and i.currency <> ${cur} and i.status not in ('draft', 'void')
        and (i.status in ('sent', 'partially_paid') or (i.issue_date >= ${from} and i.issue_date <= ${to}))
        and ${typeCond(s, sql`p.mode`)} and ${projectScopeSql(ctx, sql`p.id`)}
      group by i.currency order by i.currency`),
  ]);
  const inCur = (d: string) => d >= from && d <= to;
  const inPrev = (d: string) => d >= prevFrom && d <= prevTo;
  const sum = (xs: string[]) => money2(xs.reduce((a, v) => a.plus(dec(v)), new D(0)));
  const issuedCur = issuedR.rows.filter((x) => inCur(x.issue_date));
  const payCur = paidR.rows.filter((x) => inCur(x.day));
  const invoiced = sum(issuedCur.map((x) => x.total));
  const collected = sum(payCur.map((x) => x.amount));
  const prevInvoiced = sum(issuedR.rows.filter((x) => inPrev(x.issue_date)).map((x) => x.total));
  const prevCollected = sum(paidR.rows.filter((x) => inPrev(x.day)).map((x) => x.amount));

  const buckets = bucketsFor(s.range);
  const trend = new Map(buckets.map((b) => [b, { inv: new D(0), col: new D(0) }]));
  for (const x of issuedCur) {
    const t = trend.get(bucketOf(x.issue_date, s.range.granularity));
    if (t) t.inv = t.inv.plus(dec(x.total));
  }
  for (const x of payCur) {
    const t = trend.get(bucketOf(x.day, s.range.granularity));
    if (t) t.col = t.col.plus(dec(x.amount));
  }

  const open: OpenInvoice[] = openR.rows.map((x) => {
    const bucket = agingBucket(x.due_date, s.today);
    return {
      id: x.id, number: x.number, projectName: x.project_name, dueDate: x.due_date, total: money2(dec(x.total)), balanceDue: money2(dec(x.balance_due)), bucket,
      daysOverdue: bucket === "current" ? 0 : Math.round((Date.parse(`${s.today}T00:00:00Z`) - Date.parse(`${x.due_date}T00:00:00Z`)) / 864e5),
    };
  });
  const overdue = open.filter((x) => x.bucket !== "current");
  return {
    invoiced, invoicedCount: issuedCur.length, collected, collectedCount: payCur.reduce((a, x) => a + Number(x.n), 0), prevInvoiced, prevCollected,
    deltas: { invoiced: compareValues(invoiced, prevInvoiced), collected: compareValues(collected, prevCollected) },
    outstanding: sum(open.map((x) => x.balanceDue)), openCount: open.length, overdue: sum(overdue.map((x) => x.balanceDue)), overdueCount: overdue.length,
    aging: AGING_BUCKETS.map((b) => {
      const xs = open.filter((x) => x.bucket === b);
      return { bucket: b, label: AGING_LABELS[b], amount: sum(xs.map((x) => x.balanceDue)), count: xs.length };
    }),
    trend: buckets.map((b) => ({ bucket: b, invoiced: money2(trend.get(b)!.inv), collected: money2(trend.get(b)!.col) })),
    open,
    issued: issuedCur.map((x) => ({ id: x.id, number: x.number, projectName: x.project_name, issueDate: x.issue_date, dueDate: x.due_date, status: x.status, total: money2(dec(x.total)), amountPaid: money2(dec(x.amount_paid)), balanceDue: money2(dec(x.balance_due)) })),
    otherCurrencies: otherR.rows.map((x) => ({ currency: x.currency, count: Number(x.n) })),
  };
}

/* ═══════════════════════ Crew activity ═══════════════════════ */

export const CAPTURE_KINDS = ["photos", "voiceNotes", "notes", "measurements"] as const;
export type CaptureKind = (typeof CAPTURE_KINDS)[number];

export interface CrewRow {
  userId: string;
  name: string;
  role: Role | null;
  /** false: no longer on the team (their captures still count). */
  current: boolean;
  photos: number;
  voiceNotes: number;
  notes: number;
  measurements: number;
  visitsScheduled: number;
  visitsCompleted: number;
  /** Scheduled hours of timed (not all-day) visits, one decimal. */
  hours: string;
  allDayVisits: number;
  punchClosed: number;
}
export interface CrewReport {
  rows: CrewRow[];
  totals: Omit<CrewRow, "userId" | "name" | "role" | "current">;
  prevCaptures: number;
  capturesDelta: Delta | null;
  trend: { bucket: string; photos: number; voiceNotes: number; notes: number; measurements: number }[];
}

export const captures = (r: Pick<CrewRow, CaptureKind>) => r.photos + r.voiceNotes + r.notes + r.measurements;

export async function crewReport(ctx: OrgContext, s: ReportScope): Promise<CrewReport> {
  const o = ctx.orgId;
  const tz = s.tz;
  const who = (col: SQL) => (s.member ? sql`${col} = ${s.member.id}` : sql`${col} is not null`);
  const proj = (col: SQL) => sql`${col} in (select p.id from projects p where p.org_id = ${o} and ${typeCond(s, sql`p.mode`)} and ${projectScopeSql(ctx, sql`p.id`)})`;
  const projFilter = (col: SQL) => (s.projectType ? proj(col) : projectScopeSql(ctx, col));
  const capture = (table: SQL, at: SQL, kind: string, extra: SQL = sql`true`) => sql`
    select created_by as user_id, ${kind}::text as kind, (${at} at time zone ${tz})::date::text as day, count(*)::int as n
    from ${table} where org_id = ${o} and ${at} >= ${s.prevStart} and ${at} < ${s.end} and ${who(sql`created_by`)} and ${extra} and ${projFilter(sql`project_id`)}
    group by 1, 3`;
  const [capR, evR, punchR] = await Promise.all([
    db.execute<{ user_id: string; kind: CaptureKind; day: string; n: number }>(sql`
      ${capture(sql`photos`, sql`captured_at`, "photos")}
      union all ${capture(sql`recordings`, sql`recorded_at`, "voiceNotes")}
      union all ${capture(sql`transcripts`, sql`created_at`, "notes", sql`recording_id is null`)}
      union all ${capture(sql`measurements`, sql`created_at`, "measurements")}`),
    db.execute<{ user_id: string; scheduled: number; completed: number; secs: string; all_day: number }>(sql`
      select a.user_id, count(*) filter (where e.status <> 'cancelled')::int as scheduled, count(*) filter (where e.status = 'completed')::int as completed,
        coalesce(sum(extract(epoch from (e.ends_at - e.starts_at))) filter (where e.status <> 'cancelled' and not e.all_day), 0)::text as secs,
        count(*) filter (where e.status <> 'cancelled' and e.all_day)::int as all_day
      from schedule_event_assignees a join schedule_events e on e.id = a.event_id and e.org_id = ${o}
      where a.org_id = ${o} and e.starts_at >= ${s.start} and e.starts_at < ${s.end} and ${who(sql`a.user_id`)}
        and ${s.projectType ? proj(sql`e.project_id`) : sql`true`}
      group by a.user_id`),
    db.execute<{ user_id: string; n: number }>(sql`
      select ae.user_id, count(distinct ae.entity_id)::int as n
      from audit_events ae
      where ae.org_id = ${o} and ae.created_at >= ${s.start} and ae.created_at < ${s.end} and ${who(sql`ae.user_id`)}
        and (ae.action = 'punch_item.done' or (ae.action = 'punch_item.verified' and coalesce(ae.metadata->>'from', '') <> 'done'))
        and ${s.projectType ? proj(sql`ae.project_id`) : sql`true`}
      group by ae.user_id`),
  ]);

  const memberById = new Map(s.members.map((m) => [m.id, m]));
  const empty = (userId: string): CrewRow => {
    const m = memberById.get(userId);
    return { userId, name: m?.name ?? "Former team member", role: m?.role ?? null, current: !!m, photos: 0, voiceNotes: 0, notes: 0, measurements: 0, visitsScheduled: 0, visitsCompleted: 0, hours: "0.0", allDayVisits: 0, punchClosed: 0 };
  };
  const rows = new Map<string, CrewRow>();
  const row = (id: string) => rows.get(id) ?? rows.set(id, empty(id)).get(id)!;
  for (const m of s.member ? [s.member] : s.members) row(m.id);

  const buckets = bucketsFor(s.range);
  const trend = new Map(buckets.map((b) => [b, { bucket: b, photos: 0, voiceNotes: 0, notes: 0, measurements: 0 }]));
  let prevCaptures = 0;
  for (const x of capR.rows) {
    const n = Number(x.n);
    if (x.day < s.range.from) {
      if (x.day >= s.range.prevFrom && x.day <= s.range.prevTo) prevCaptures += n;
      continue;
    }
    row(x.user_id)[x.kind] += n;
    const t = trend.get(bucketOf(x.day, s.range.granularity));
    if (t) t[x.kind] += n;
  }
  for (const x of evR.rows) {
    const r = row(x.user_id);
    r.visitsScheduled = Number(x.scheduled);
    r.visitsCompleted = Number(x.completed);
    r.hours = dec(x.secs).div(3600).toDecimalPlaces(1, D.ROUND_HALF_UP).toFixed(1);
    r.allDayVisits = Number(x.all_day);
  }
  for (const x of punchR.rows) row(x.user_id).punchClosed = Number(x.n);

  const list = [...rows.values()]
    // people who left show only when they did something in the range
    .filter((r) => r.current || r.photos + r.voiceNotes + r.notes + r.measurements + r.visitsScheduled + r.punchClosed > 0)
    .sort((a, b) => captures(b) - captures(a) || b.visitsScheduled - a.visitsScheduled || a.name.localeCompare(b.name));
  const totals = list.reduce(
    (t, r) => ({
      photos: t.photos + r.photos, voiceNotes: t.voiceNotes + r.voiceNotes, notes: t.notes + r.notes, measurements: t.measurements + r.measurements,
      visitsScheduled: t.visitsScheduled + r.visitsScheduled, visitsCompleted: t.visitsCompleted + r.visitsCompleted, hours: dec(t.hours).plus(dec(r.hours)).toFixed(1),
      allDayVisits: t.allDayVisits + r.allDayVisits, punchClosed: t.punchClosed + r.punchClosed,
    }),
    { photos: 0, voiceNotes: 0, notes: 0, measurements: 0, visitsScheduled: 0, visitsCompleted: 0, hours: "0.0", allDayVisits: 0, punchClosed: 0 },
  );
  const cur = totals.photos + totals.voiceNotes + totals.notes + totals.measurements;
  return { rows: list, totals, prevCaptures, capturesDelta: compareValues(cur, prevCaptures), trend: buckets.map((b) => trend.get(b)!) };
}

/* ═══════════════════════ All sections + CSV ═══════════════════════ */

export async function getReports(ctx: OrgContext, q: ReportQuery, now: Date = new Date()) {
  const scope = await reportScope(ctx, q, now);
  const [sales, changeOrders, money, crew] = await Promise.all([salesReport(ctx, scope, now), changeOrderReport(ctx, scope, now), moneyReport(ctx, scope), crewReport(ctx, scope)]);
  return { scope, sales, changeOrders, money, crew };
}

const STATUS_LABEL: Record<string, string> = { ...Object.fromEntries(Object.entries(ESTIMATE_STATUS_META).map(([k, v]) => [k, v.label])), sent: "Pending" };
const CO_STATUS: Record<string, string> = { approved: "Approved", declined: "Declined", issued: "Pending (sent)", acknowledged: "Pending (client reviewed)" };
const isoDay = (d: Date | null, tz: string) => (d ? dayKey(d, tz) : "");

/** CSV of one section for the same filters (spreadsheet-safe cells via exports.csvCell). Audited. */
export async function reportCsv(ctx: OrgContext, section: string, q: ReportQuery, now: Date = new Date()): Promise<{ csv: string; filename: string }> {
  if (!(REPORT_SECTIONS as readonly string[]).includes(section)) throw invalid("Unknown report section");
  const s = await reportScope(ctx, q, now);
  const tz = s.tz;
  const name = (x: string) => `${x}-${s.range.from}_to_${s.range.to}.csv`;
  let out: { csv: string; filename: string } | null = null;
  switch (section as ReportSection) {
    case "sales": {
      const r = await salesReport(ctx, s, now);
      if (!r) break;
      out = {
        filename: name("sales"),
        csv: toCsv(
          ["Number", "Type", "Title", "Project", "Prepared by", "Sent", "Status", "Answered", "Total"],
          r.rows.map((p) => [p.number, p.kind === "estimate" ? "Estimate" : "Scope of Work", p.title, p.projectName, p.preparedBy ?? "", isoDay(p.issuedAt, tz), STATUS_LABEL[p.status] ?? p.status, isoDay(p.respondedAt, tz), p.total ?? ""]),
        ),
      };
      break;
    }
    case "change-orders": {
      const r = await changeOrderReport(ctx, s, now);
      if (!r) break;
      out = {
        filename: name("change-orders"),
        csv: toCsv(["Change order", "Title", "Project", "Status", "Date", "Total"], r.rows.map((c) => [`CO-${String(c.number).padStart(3, "0")}`, c.title, c.projectName, CO_STATUS[c.status] ?? c.status, isoDay(c.eventAt, tz), c.total ?? ""])),
      };
      break;
    }
    case "money": {
      const r = await moneyReport(ctx, s);
      if (!r) break;
      const issued = new Set(r.issued.map((i) => i.id));
      const openById = new Map(r.open.map((i) => [i.id, i]));
      const rows = [
        ...r.issued.map((i) => {
          const op = openById.get(i.id);
          return [i.number, i.projectName, i.issueDate, i.dueDate, i.status, i.total, i.amountPaid, i.balanceDue, op ? AGING_LABELS[op.bucket] : "", "Yes"];
        }),
        ...r.open.filter((i) => !issued.has(i.id)).map((i) => [i.number, i.projectName, "", i.dueDate, "open", i.total, money2(dec(i.total).minus(dec(i.balanceDue))), i.balanceDue, AGING_LABELS[i.bucket], "No"]),
      ];
      out = { filename: name("invoices"), csv: toCsv(["Invoice", "Project", "Issue date", "Due date", "Status", "Total", "Paid", "Balance due", "Aging", "Issued in range"], rows) };
      break;
    }
    case "crew": {
      const r = await crewReport(ctx, s);
      out = {
        filename: name("crew-activity"),
        csv: toCsv(
          ["Team member", "Role", "Photos", "Voice notes", "Notes", "Measurements", "Visits scheduled", "Visits completed", "Scheduled hours", "All-day visits", "Punch items closed"],
          r.rows.map((c) => [c.name, c.role ? ROLE_META[c.role]?.label ?? c.role : "Former member", c.photos, c.voiceNotes, c.notes, c.measurements, c.visitsScheduled, c.visitsCompleted, c.hours, c.allDayVisits, c.punchClosed]),
        ),
      };
      break;
    }
  }
  if (!out) throw invalid("This report section needs access to prices.");
  await audit(ctx, "report.export", { type: "report", id: section }, { from: s.range.from, to: s.range.to, member: s.member?.id ?? null, projectType: s.projectType });
  return { csv: `﻿${out.csv}`, filename: out.filename };
}

export const PROJECT_TYPE_OPTIONS = PROJECT_MODES.map((m) => ({ value: m, label: PROJECT_MODE_LABELS[m] }));
export { PENDING_CO };
