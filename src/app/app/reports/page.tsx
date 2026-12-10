import Link from "next/link";
import { BarChart3, Camera, FileSignature, FilePlus2, Receipt } from "lucide-react";
import { PlanFeatureCard } from "@/components/billing/plan-feature-card";
import { ScreenBar } from "@/components/documents/screen-bar";
import { ColumnChart, type ChartPoint } from "@/components/reports/column-chart";
import { ReportShell } from "@/components/reports/report-shell";
import { BarList, HowCalculated, KpiTile, ReportSection, SectionEmpty, StatGrid } from "@/components/reports/parts";
import { CrewTable } from "@/components/reports/crew-table";
import { requirePermission } from "@/server/auth/session";
import { PROJECT_TYPE_OPTIONS, captures, getReports, reportsEnabled } from "@/server/services/reports";
import { D, dec, formatMoney } from "@/lib/calc/decimal";
import { planFor } from "@/lib/plans";
import { bucketLabel, bucketTitle } from "@/lib/reports/range";
import { reportQuery } from "@/lib/reports/query";

export const metadata = { title: "Business reports" };

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

export default async function ReportsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { ctx } = await requirePermission("reports.view");
  if (!reportsEnabled(ctx)) {
    return (
      <div className="mx-auto max-w-3xl">
        <ScreenBar title="Business reports" back="/app/more" backLabel="Back to More" />
        <ReportsUpgradeCard planName={planFor(ctx.plan).name} />
      </div>
    );
  }
  const sp = await searchParams;
  const str = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string).slice(0, 64) : null);
  const { scope, sales, changeOrders: co, money, crew } = await getReports(ctx, { preset: str("preset"), from: str("from"), to: str("to"), member: str("member"), type: str("type") });
  const { range, currency } = scope;
  const filters = { preset: range.preset, from: range.from, to: range.to, member: scope.member?.id ?? "", type: scope.projectType ?? "" };
  const q = reportQuery(filters);
  const csv = (section: string) => `/api/reports/${section}${q ? `?${q}` : ""}`;
  const m = (v: string) => formatMoney(v, currency);
  /** Tiles: whole dollars from $1,000 up. */
  const mTile = (v: string) => (dec(v).abs().greaterThanOrEqualTo(1000) ? formatMoney(dec(v).toDecimalPlaces(0, D.ROUND_HALF_UP), currency).replace(/\.00$/, "") : m(v));
  const symbol = formatMoney("0", currency).replace(/0\.00$/, "");
  const spansYears = range.from.slice(0, 4) !== range.to.slice(0, 4);
  const point = (bucket: string, values: number[], display: string[]): ChartPoint => ({ key: bucket, label: bucketLabel(bucket, range.granularity, spansYears), title: bucketTitle(bucket, range.granularity), values, display });
  const per = range.granularity === "week" ? "week" : "month";
  const crewCaptures = captures(crew.totals);
  const decided = sales ? sales.summary.accepted + sales.summary.declined + sales.summary.expired : 0;

  return (
    <div className="mx-auto max-w-5xl">
      <ScreenBar title="Business reports" back="/app/more" backLabel="Back to More" />
      <ReportShell filters={filters} today={scope.today} members={scope.members} types={PROJECT_TYPE_OPTIONS} showMember>
        <p className="mb-3 text-sm text-muted" data-testid="report-range">
          <span className="font-medium text-text">{scope.rangeLabel}</span> · compared with {scope.prevLabel}
          {scope.member ? <> · {scope.member.name}</> : null}
          {scope.projectType ? <> · {PROJECT_TYPE_OPTIONS.find((t) => t.value === scope.projectType)?.label}</> : null}
        </p>

        <div className="mb-6 grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-2.5 lg:grid-cols-3" data-testid="report-kpis">
          {sales ? (
            <>
              <KpiTile label="Win rate" value={sales.summary.winRateDecided !== null ? `${sales.summary.winRateDecided}%` : "—"} delta={sales.deltas.winRate} sub={decided ? `${sales.summary.accepted} of ${decided} decided` : "Nothing decided yet"} prevLabel={scope.prevLabel} testId="kpi-win-rate" />
              <KpiTile label="Average job value" value={sales.avgJobValue !== null ? mTile(sales.avgJobValue) : "—"} delta={sales.deltas.avgJobValue} sub={plural(sales.jobsWon, "job") + " won"} prevLabel={scope.prevLabel} testId="kpi-avg-job" />
              <KpiTile label="Proposals sent" value={sales.summary.sent.toLocaleString("en-US")} delta={sales.deltas.sent} sub={mTile(sales.summary.sentValue)} prevLabel={scope.prevLabel} />
            </>
          ) : null}
          {co ? <KpiTile label="Change orders (net)" value={mTile(co.summary.net)} delta={co.netDelta} sub={`${co.summary.approvedCount} approved`} prevLabel={scope.prevLabel} testId="kpi-co-net" /> : null}
          {money ? <KpiTile label="Collected" value={mTile(money.collected)} delta={money.deltas.collected} sub={`${mTile(money.invoiced)} invoiced`} prevLabel={scope.prevLabel} testId="kpi-collected" /> : null}
          <KpiTile label="Field captures" value={crewCaptures.toLocaleString("en-US")} delta={crew.capturesDelta} sub={`${crew.totals.visitsCompleted} of ${crew.totals.visitsScheduled} visits done`} prevLabel={scope.prevLabel} testId="kpi-captures" />
        </div>

        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          {sales ? (
            <ReportSection id="sales" title="Sales" description={`Estimates and scopes of work sent ${scope.rangeLabel}`} csvHref={csv("sales")} testId="report-sales">
              {sales.summary.sent === 0 ? (
                <SectionEmpty icon={<FilePlus2 />} title="No proposals sent in this period">
                  An estimate or scope of work counts once it&apos;s approved and sent: <em>Mark as sent</em>, a share link or a signature request.
                  {sales.pipeline.count ? <> Open right now: {plural(sales.pipeline.count, "proposal")} worth {m(sales.pipeline.value)}.</> : null}{" "}
                  <Link href="/app/projects" className="font-medium text-brand">Go to projects</Link>
                </SectionEmpty>
              ) : (
                <>
                  <StatGrid
                    items={[
                      { label: "Sent", value: sales.summary.sent.toLocaleString("en-US"), hint: m(sales.summary.sentValue) },
                      { label: "Accepted", value: sales.summary.accepted.toLocaleString("en-US"), hint: m(sales.summary.acceptedValue), tone: sales.summary.accepted ? "success" : undefined },
                      { label: "Declined · expired", value: `${sales.summary.declined} · ${sales.summary.expired}` },
                      { label: "Waiting for answer", value: sales.summary.pending.toLocaleString("en-US") },
                      { label: "Win rate (of decided)", value: sales.summary.winRateDecided !== null ? `${sales.summary.winRateDecided}%` : "—" },
                      { label: "Win rate (of sent)", value: sales.summary.winRateSent !== null ? `${sales.summary.winRateSent}%` : "—" },
                      { label: "Average job value", value: sales.avgJobValue !== null ? m(sales.avgJobValue) : "—", hint: sales.jobsWithoutPrice ? `${sales.jobsWithoutPrice} unpriced left out` : undefined },
                      { label: "Open pipeline (now)", value: m(sales.pipeline.value), hint: plural(sales.pipeline.count, "open proposal") },
                    ]}
                  />
                  <ColumnChart
                    title={`Proposals sent and won per ${per}`}
                    description="Proposals by the date they were sent; won means accepted today"
                    series={[{ name: "Sent", color: "chart-1" }, { name: "Won", color: "chart-2" }]}
                    points={sales.trend.map((t) => point(t.bucket, [t.sent, t.accepted], [String(t.sent), String(t.accepted)]))}
                    testId="chart-sales"
                  />
                </>
              )}
              <HowCalculated>
                <p><strong className="font-medium text-text">Sent</strong>: estimates and scopes of work first sent to the client in this period (approved, then marked as sent, shared by link or sent for signature). Each document counts once, with its status today; a newer approved revision needs a new answer, so a declined first revision that the client later accepts counts as one win.</p>
                <p><strong className="font-medium text-text">Win rate (of decided)</strong> = accepted ÷ (accepted + declined + expired). Estimates that passed their validity date without an answer count as lost. <strong className="font-medium text-text">Win rate (of sent)</strong> = accepted ÷ everything sent, including proposals still waiting.</p>
                <p><strong className="font-medium text-text">Average job value</strong>: for each project won in this period, its contract (the approved or signed Scope of Work, otherwise the accepted estimate) plus every approved change order, credits subtracted. Jobs without a price are left out.</p>
                <p><strong className="font-medium text-text">Open pipeline</strong>: everything sent and still waiting for an answer today, whatever the date range. Scopes of work are accepted by e-signature and don&apos;t expire. If you send both an estimate and a scope of work for one job, both count.</p>
              </HowCalculated>
            </ReportSection>
          ) : null}

          {co ? (
            <ReportSection id="change-orders" title="Change orders" description={`Approved, declined or sent ${scope.rangeLabel}`} csvHref={csv("change-orders")} testId="report-change-orders">
              {co.rows.length === 0 ? (
                <SectionEmpty icon={<FileSignature />} title="No change orders in this period">
                  Change orders show here once they&apos;re sent, approved or declined. Create them from a project&apos;s Change orders tab.
                </SectionEmpty>
              ) : (
                <>
                  <StatGrid
                    items={[
                      { label: "Net change", value: m(co.summary.net), tone: dec(co.summary.net).isNegative() ? "warning" : undefined },
                      { label: "Added work", value: m(co.summary.adds) },
                      { label: "Credits", value: m(co.summary.credits) },
                      { label: "Of original contract", value: co.pctOfContract !== null ? `${dec(co.pctOfContract).isPositive() && !dec(co.pctOfContract).isZero() ? "+" : ""}${co.pctOfContract}%` : "—", hint: co.projectsWithoutContract ? `${co.projectsWithoutContract} without a contract` : undefined },
                      { label: "Approved", value: co.summary.approvedCount.toLocaleString("en-US") },
                      { label: "Pending", value: co.summary.pendingCount.toLocaleString("en-US"), hint: m(co.summary.pendingValue) },
                      { label: "Declined", value: co.summary.declinedCount.toLocaleString("en-US"), hint: m(co.summary.declinedValue) },
                    ]}
                  />
                  {co.topProjects.length ? (
                    <BarList
                      title="Top projects by approved change orders"
                      testId="chart-co-projects"
                      rows={co.topProjects.map((p) => ({
                        key: p.projectId,
                        label: <Link href={`/app/projects/${p.projectId}/change-orders`} className="hover:underline">{p.name}</Link>,
                        value: m(p.net),
                        amount: Number(p.net),
                        note: p.pct !== null ? `${p.pct}%` : undefined,
                      }))}
                    />
                  ) : null}
                </>
              )}
              <HowCalculated>
                <p><strong className="font-medium text-text">Approved</strong> change orders count on their approval date with the price locked at approval. A change order with a negative total is a credit; <strong className="font-medium text-text">net change</strong> = added work + credits.</p>
                <p><strong className="font-medium text-text">Of original contract</strong> = net change ÷ the original contract value (approved or signed Scope of Work, otherwise the accepted estimate) of the projects with approved change orders in this period. The percentage after each project is the same for that project alone.</p>
                <p><strong className="font-medium text-text">Pending</strong> = sent or client-reviewed (by sent date), <strong className="font-medium text-text">declined</strong> by decline date; their values are today&apos;s price. Drafts and voided change orders aren&apos;t counted.</p>
              </HowCalculated>
            </ReportSection>
          ) : null}

          {money ? (
            <ReportSection id="money" title="Money" description="Invoices and payments" csvHref={csv("money")} testId="report-money" className="lg:col-span-2">
              {money.otherCurrencies.length ? (
                <p className="mb-3 rounded-xl border border-border bg-surface-2 px-3.5 py-2.5 text-sm text-muted" data-testid="money-other-currency">
                  Amounts are in {currency}. Not included: {money.otherCurrencies.map((c) => `${plural(c.count, "invoice")} in ${c.currency}`).join(", ")}.
                </p>
              ) : null}
              {money.invoicedCount === 0 && money.collectedCount === 0 && money.openCount === 0 ? (
                <SectionEmpty icon={<Receipt />} title="No invoices or payments in this period">
                  Invoice a deposit, progress or final balance from a project&apos;s Estimates &amp; invoices tab and record payments as they come in.{" "}
                  <Link href="/app/invoices" className="font-medium text-brand">Invoices</Link>
                </SectionEmpty>
              ) : (
                <>
                  <StatGrid
                    wide
                    items={[
                      { label: "Invoiced", value: m(money.invoiced), hint: plural(money.invoicedCount, "invoice") },
                      { label: "Collected", value: m(money.collected), hint: plural(money.collectedCount, "payment"), tone: dec(money.collected).isZero() ? undefined : "success" },
                      { label: "Outstanding (now)", value: m(money.outstanding), hint: `${money.openCount} open` },
                      { label: "Overdue (now)", value: m(money.overdue), hint: `${money.overdueCount} overdue`, tone: money.overdueCount ? "danger" : undefined },
                    ]}
                  />
                  <div className="grid grid-cols-[minmax(0,1fr)] gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:gap-8">
                  <ColumnChart
                    title={`Invoiced and collected per ${per}`}
                    description="Invoices by issue date and payments by date received"
                    series={[{ name: "Invoiced", color: "chart-1" }, { name: "Collected", color: "chart-2" }]}
                    points={money.trend.map((t) => point(t.bucket, [Number(t.invoiced), Number(t.collected)], [m(t.invoiced), m(t.collected)]))}
                    money
                    currencySymbol={symbol}
                    testId="chart-money"
                  />
                  {money.openCount ? (
                    <BarList
                      title="Receivables by age (today)"
                      testId="chart-aging"
                      rows={money.aging.map((a) => ({ key: a.bucket, label: a.label, value: m(a.amount), amount: Number(a.amount), note: a.count ? `${a.count}` : undefined }))}
                    />
                  ) : null}
                  </div>
                </>
              )}
              <HowCalculated>
                <p><strong className="font-medium text-text">Invoiced</strong>: totals of invoices issued in this period (drafts and void invoices left out). <strong className="font-medium text-text">Collected</strong>: payments recorded with a received date in this period (removed payments left out).</p>
                <p><strong className="font-medium text-text">Outstanding</strong> and <strong className="font-medium text-text">overdue</strong> are today&apos;s open balances, whatever the date range. Aging counts days past the due date in your company&apos;s time zone: not due yet, 1–30, 31–60, 61–90 and over 90 days.</p>
                <p>All amounts are in {currency}; invoices in another currency are never added in.</p>
              </HowCalculated>
            </ReportSection>
          ) : null}

          <ReportSection id="crew" title="Crew activity" description={scope.member ? scope.member.name : "Everyone on the team"} csvHref={csv("crew")} testId="report-crew" className="lg:col-span-2">
            {crewCaptures === 0 && crew.totals.visitsScheduled === 0 && crew.totals.punchClosed === 0 ? (
              <SectionEmpty icon={<Camera />} title="No field activity in this period">
                Photos, voice notes, typed notes and measurements show here by the person who captured them, with scheduled visits and closed punch items.
              </SectionEmpty>
            ) : (
              <>
                <ColumnChart
                  title={`Field captures per ${per}`}
                  description="Photos, voice notes, typed notes and measurements"
                  series={[{ name: "Captures", color: "chart-1" }]}
                  points={crew.trend.map((t) => {
                    const n = t.photos + t.voiceNotes + t.notes + t.measurements;
                    return point(t.bucket, [n], [n.toLocaleString("en-US")]);
                  })}
                  testId="chart-crew"
                />
                <CrewTable rows={crew.rows} totals={crew.totals} />
              </>
            )}
            <HowCalculated>
              <p>Captures count by who took them and when: photos (capture time), voice notes, typed notes and measurements. <strong className="font-medium text-text">Visits</strong> are schedule events the person is assigned to that start in this period (cancelled ones left out); hours add up timed visits, all-day visits are counted separately. <strong className="font-medium text-text">Punch closed</strong>: punch items the person marked done (or verified straight away).</p>
            </HowCalculated>
          </ReportSection>
        </div>
      </ReportShell>
    </div>
  );
}

function ReportsUpgradeCard({ planName }: { planName: string }) {
  return (
    <PlanFeatureCard
      testId="reports-upgrade"
      icon={<BarChart3 />}
      feature="Business reports"
      title="Business reports are part of Pro and Business"
      body={
        <>
          Your {planName} plan doesn&apos;t include them. With Pro you see your win rate, average job value, change-order totals, money in and out, receivables by age and
          what your crew captured, for any period, with CSV exports. Your data is already being collected, so reports are complete from day one.
        </>
      }
    />
  );
}
