import Link from "next/link";
import { AlertTriangle, BarChart3, Bell, Building2, CalendarDays, Camera, ChevronRight, FileText, Folder, ListChecks, Palette, Plus, Receipt, UsersRound, X } from "lucide-react";
import { todaySchedule } from "@/server/services/schedule";
import { MiniEventList, toCal } from "@/components/schedule/views";
import { fmtDay } from "@/lib/schedule/time";
import { invoiceDashboard } from "@/server/services/invoices";
import { formatMoney } from "@/lib/calc/decimal";
import { fmtIsoDate } from "@/lib/invoicing/terms";
import { Card, CardBody, CardHeader, LinkButton } from "@/components/ui";
import { requireSession } from "@/server/auth/session";
import { can, canEdit } from "@/server/context";
import { homeStats, latestCoverPhoto, listProjects, reviewQueue } from "@/server/services/projects";
import { photoUrls } from "@/server/services/photos";
import { brandingGaps } from "@/server/services/organization";
import { usageThisMonth } from "@/server/ai/metering";
import { planFor } from "@/lib/plans";
import { modeLabel, relativeTime } from "@/components/projects/format";
import { UsageMeter } from "@/components/settings/usage-meter";
import { HomeHeader } from "@/components/home/home-header";
import { HomeRow } from "@/components/home/home-row";
import { Greeting } from "@/components/home/greeting";
import { SyncRow } from "@/components/home/sync-row";

export const metadata = { title: "Home" };

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

export default async function HomePage({ searchParams }: { searchParams: Promise<{ welcome?: string }> }) {
  const s = await requireSession();
  const { ctx, org } = s;
  const welcome = (await searchParams).welcome === "1";
  const [stats, review, cover, recent, usage, invoices, today] = await Promise.all([
    homeStats(ctx),
    reviewQueue(ctx),
    latestCoverPhoto(ctx),
    listProjects(ctx, { status: "active", limit: 4 }),
    usageThisMonth(ctx.orgId),
    invoiceDashboard(ctx),
    todaySchedule(ctx),
  ]);
  const todayEvents = today.events.map(toCal);
  const todayOpen = todayEvents.filter((e) => e.status === "scheduled").length;
  const plan = planFor(ctx.plan);
  const gaps = brandingGaps(org);
  const office = can(ctx, "org.view"); // false for field techs: no reports, clients, company or plan rows
  const showOnboarding = office && (welcome || gaps.length > 0);
  const first = s.user.name.trim().split(/\s+/)[0] || "there";
  const coverUrl = cover ? photoUrls(cover.photo).display : null;
  const editable = canEdit(ctx);

  const reviewHref = review.projects.length === 1 ? `/app/projects/${review.projects[0].projectId}/scope` : "#needs-review";
  const clientsMeta = [stats.customers && plural(stats.customers, "client"), stats.properties && plural(stats.properties, "site")].filter(Boolean).join(" · ") || undefined;

  return (
    <div className="lg:grid lg:grid-cols-[minmax(0,28rem)_minmax(0,1fr)] lg:gap-10">
      <div className="space-y-5">
        <HomeHeader />

        <header>
          {welcome ? (
            <h1 className="text-[28px] font-bold leading-tight tracking-tight">Welcome, {first}.</h1>
          ) : (
            <Greeting className="text-[28px] font-bold leading-tight tracking-tight" />
          )}
          <p className="mt-0.5 text-[16px] text-muted">Ready to document some work?</p>
        </header>

        {/* Hero: the user's own latest cover photo, or the brand framing photo. */}
        <div className="relative overflow-hidden rounded-2xl border border-border bg-surface shadow-card">
          {coverUrl ? (
            <div className="relative h-40 sm:h-48">
              {/* eslint-disable-next-line @next/next/no-img-element -- signed private media URL */}
              <img src={coverUrl} alt={`Cover photo of ${cover!.projectName}`} className="absolute inset-0 size-full object-cover" />
              <div className="absolute inset-0 bg-gradient-to-t from-bg/90 via-bg/10 to-transparent" />
            </div>
          ) : (
            <div className="relative h-40 sm:h-48" aria-hidden>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/photos/framing-sunset.jpg" alt="" className="absolute inset-0 size-full object-cover object-[60%_45%]" />
              <div className="absolute inset-0 bg-gradient-to-t from-bg/90 via-bg/10 to-transparent" />
            </div>
          )}
          <div className="relative -mt-16 p-3">
            {editable ? (
              <Link href="/app/projects/new?mode=walkthrough" className="flex h-14 w-full items-center gap-3 rounded-xl bg-brand bg-cta px-4 text-brand-fg shadow-glow transition hover:brightness-110 active:scale-[0.99]">
                <Camera className="size-6" strokeWidth={2.2} />
                <span className="flex-1 text-[18px] font-semibold">New Site Walk</span>
                <ChevronRight className="size-6" />
              </Link>
            ) : can(ctx, "capture") ? (
              <Link href="/app/capture" className="flex h-14 w-full items-center gap-3 rounded-xl bg-brand bg-cta px-4 text-brand-fg shadow-glow transition hover:brightness-110 active:scale-[0.99]">
                <Camera className="size-6" strokeWidth={2.2} />
                <span className="flex-1 text-[18px] font-semibold">Capture on site</span>
                <ChevronRight className="size-6" />
              </Link>
            ) : (
              <p className="rounded-xl border border-border bg-surface/90 px-4 py-3 text-sm text-muted">You have view-only access. Ask an admin for member access to start site walks.</p>
            )}
          </div>
        </div>

        <nav aria-label="Workspace" className="space-y-2.5">
          <HomeRow href="/app/projects" icon={<Folder />} label="Projects" meta={`${stats.activeProjects.toLocaleString("en-US")} active`} />
          {stats.needsReview > 0 ? (
            <HomeRow href={reviewHref} icon={<ListChecks />} label="Scope Items" meta={`${stats.needsReview.toLocaleString("en-US")} need review`} metaClassName="font-medium text-warning" />
          ) : (
            <HomeRow href="/app/projects" icon={<ListChecks />} label="Scope Items" meta={plural(stats.scopeItems, "item")} />
          )}
          <HomeRow href="/app/schedule" icon={<CalendarDays />} label="Schedule" meta={todayEvents.length ? `${todayEvents.length} today` : undefined} />
          {office && <HomeRow href="/app/documents" icon={<FileText />} label="Reports" meta={plural(stats.reports, "report")} />}
          {invoices && <HomeRow href="/app/invoices" icon={<Receipt />} label="Invoices" meta={invoices.openCount ? `${formatMoney(invoices.outstanding, invoices.currency)} open` : invoices.draftCount ? plural(invoices.draftCount, "draft") : undefined} metaClassName={invoices.overdueCount ? "font-medium text-danger" : undefined} />}
          {office && <HomeRow href="/app/properties" icon={<UsersRound />} label="Clients & Sites" meta={clientsMeta} />}
          {can(ctx, "reports.view") && <HomeRow href="/app/reports" icon={<BarChart3 />} label="Business reports" meta={plan.features.reports ? "Win rate · cash · crew" : "Pro"} />}
          <SyncRow />
        </nav>
      </div>

      <div className="mt-8 space-y-5 lg:mt-0">
        {showOnboarding && (
          <Card className="border-brand/30">
            <CardBody className="flex gap-4">
              <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand"><Palette className="size-5" /></span>
              <div className="min-w-0 flex-1">
                <h2 className="font-semibold">{welcome ? "Set up your company profile" : "Finish your company profile"}</h2>
                <p className="mt-0.5 text-sm text-muted">
                  Your logo, contact details and address appear on every report you send.
                  {gaps.length > 0 && <> Still missing: {gaps.join(", ")}.</>}
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <LinkButton href="/app/more/company" size="md">Set up company</LinkButton>
                  {welcome && <LinkButton href="/app/projects/new" variant="secondary"><Plus className="size-4" /> Start first project</LinkButton>}
                </div>
              </div>
              {welcome && gaps.length === 0 && (
                <Link href="/app" aria-label="Dismiss" className="-mt-2 -mr-2 flex size-11 shrink-0 items-center justify-center rounded-xl text-muted hover:bg-surface-2"><X className="size-5" /></Link>
              )}
            </CardBody>
          </Card>
        )}

        <Card data-testid="home-today">
          <CardHeader
            title={today.mine ? "Your day" : "Today"}
            description={`${fmtDay(today.today, { weekday: "long", month: "long", day: "numeric" })}${todayEvents.length ? ` · ${todayOpen} to go` : ""}`}
            action={<Link href="/app/schedule" className="inline-flex min-h-9 items-center text-sm font-medium text-brand">Schedule</Link>}
          />
          {todayEvents.length ? (
            <div className="mt-2 border-t border-border"><MiniEventList events={todayEvents.slice(0, 6)} tz={today.tz} /></div>
          ) : (
            <CardBody className="pt-2 text-sm text-muted">Nothing scheduled today.{can(ctx, "schedule.edit") ? <> <Link href="/app/schedule" className="font-medium text-brand">Schedule a visit</Link></> : null}</CardBody>
          )}
          {todayEvents.length > 6 && <Link href="/app/schedule" className="block border-t border-border px-4 py-3 text-sm font-medium text-brand sm:px-5">{todayEvents.length - 6} more today</Link>}
        </Card>

        {review.total > 0 && (
          <Card id="needs-review" className="scroll-mt-4 border-warning/40">
            <CardBody className="pb-2">
              <p className="flex items-center gap-2 text-[15px] font-semibold text-warning">
                <AlertTriangle className="size-5" /> {review.total} scope {review.total === 1 ? "item needs" : "items need"} review
              </p>
              <p className="mt-0.5 text-sm text-muted">Missing or approximate quantities and anything the system wasn&apos;t sure about.</p>
            </CardBody>
            <ul className="divide-y divide-border border-t border-border">
              {review.projects.slice(0, 5).map((p) => (
                <li key={p.projectId}>
                  <Link href={`/app/projects/${p.projectId}/scope`} className="flex min-h-14 items-center gap-3 px-4 py-2 hover:bg-surface-2/60 sm:px-5">
                    <span className="min-w-0 flex-1 truncate text-[15px]">{p.name}</span>
                    <span className="rounded-full bg-warning-soft px-2.5 py-0.5 text-sm font-semibold text-warning tabular">{p.count}</span>
                    <ChevronRight className="size-5 text-subtle" />
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
        )}

        {invoices && invoices.openCount > 0 && (
          <Card data-testid="home-invoices">
            <CardHeader title="Outstanding invoices" action={<Link href="/app/invoices?filter=open" className="inline-flex min-h-9 items-center text-sm font-medium text-brand">All</Link>} />
            <CardBody className="pt-3">
              <div className="flex items-end justify-between gap-3">
                <div>
                  <p className="tabular text-2xl font-bold tracking-tight">{formatMoney(invoices.outstanding, invoices.currency)}</p>
                  <p className="text-sm text-muted">{plural(invoices.openCount, "open invoice")}</p>
                </div>
                {invoices.overdueCount > 0 ? (
                  <Link href="/app/invoices?filter=overdue" className="rounded-xl bg-danger-soft px-3 py-2 text-right text-danger">
                    <span className="block tabular text-[15px] font-semibold">{formatMoney(invoices.overdue, invoices.currency)}</span>
                    <span className="block text-xs">{invoices.overdueCount} overdue</span>
                  </Link>
                ) : <span className="text-sm text-success">Nothing overdue</span>}
              </div>
            </CardBody>
            {invoices.oldestOverdue.length > 0 && (
              <ul className="divide-y divide-border border-t border-border">
                {invoices.oldestOverdue.map((r) => (
                  <li key={r.invoice.id}>
                    <Link href={`/app/invoices/${r.invoice.id}`} className="flex min-h-14 items-center gap-3 px-4 py-2 hover:bg-surface-2/60 sm:px-5">
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[15px] font-medium">{r.invoice.number} · {r.projectName}</span>
                        <span className="block truncate text-xs text-danger">Due {fmtIsoDate(r.invoice.dueDate)}</span>
                      </span>
                      <span className="tabular text-sm font-semibold">{formatMoney(r.invoice.balanceDue, r.invoice.currency)}</span>
                      <ChevronRight className="size-5 text-subtle" />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        )}

        {recent.length > 0 && (
          <Card>
            <CardHeader title="Continue where you left off" action={<Link href="/app/projects" className="inline-flex min-h-9 items-center text-sm font-medium text-brand">All</Link>} />
            <ul className="mt-2 divide-y divide-border border-t border-border">
              {recent.map((r) => (
                <li key={r.project.id}>
                  <Link href={`/app/projects/${r.project.id}`} className="flex min-h-14 items-center gap-3 px-4 py-2.5 hover:bg-surface-2/60 sm:px-5">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[15px] font-medium">{r.project.name}</span>
                      <span className="flex items-center gap-1.5 truncate text-xs text-muted">
                        {(r.propertyAddress || r.propertyName) && <><Building2 className="size-3.5 shrink-0" />{r.propertyAddress || r.propertyName} · </>}
                        {modeLabel(r.project.mode)} · {r.itemCount} items
                      </span>
                    </span>
                    <span className="shrink-0 text-xs text-subtle">{relativeTime(r.project.updatedAt)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
        )}

        {office && <Card>
          <CardHeader title="Processing this month" action={<Link href="/app/more/plan" className="inline-flex min-h-9 items-center text-sm font-medium text-brand">Plan</Link>} />
          <CardBody>
            <UsageMeter used={usage.ops} limit={plan.aiOpsMonthly} planName={plan.name} />
          </CardBody>
        </Card>}

        <Link href="/app/activity" className="hidden min-h-11 items-center gap-2 text-sm font-medium text-muted hover:text-text lg:inline-flex">
          <Bell className="size-4" /> Recent activity across projects
        </Link>
      </div>
    </div>
  );
}
