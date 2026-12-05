import Link from "next/link";
import { AlertTriangle, ArrowRight, Building2, ChevronRight, FileText, FolderKanban, Mic, Palette, Plus, X } from "lucide-react";
import { Card, CardBody, CardHeader, LinkButton, Section } from "@/components/ui";
import { requireSession } from "@/server/auth/session";
import { listProjects, recentDocuments, reviewQueue } from "@/server/services/projects";
import { brandingGaps } from "@/server/services/organization";
import { usageThisMonth } from "@/server/ai/metering";
import { planFor } from "@/lib/plans";
import { DOCUMENT_KIND_META, type DocumentKind } from "@/lib/contracts/domain";
import { modeLabel, relativeTime } from "@/components/projects/format";
import { UsageMeter } from "@/components/settings/usage-meter";

export const metadata = { title: "Home" };

export default async function HomePage({ searchParams }: { searchParams: Promise<{ welcome?: string }> }) {
  const s = await requireSession();
  const { ctx, org } = s;
  const welcome = (await searchParams).welcome === "1";
  const [recent, review, docs, usage] = await Promise.all([
    listProjects(ctx, { status: "active", limit: 4 }),
    reviewQueue(ctx),
    recentDocuments(ctx, 5),
    usageThisMonth(ctx.orgId),
  ]);
  const plan = planFor(ctx.plan);
  const gaps = brandingGaps(org);
  const showOnboarding = welcome || gaps.length > 0;
  const first = s.user.name.trim().split(/\s+/)[0] || "there";

  return (
    <div className="space-y-8">
      <header>
        <p className="text-[15px] text-muted">{org.name}</p>
        <h1 className="text-2xl font-semibold tracking-tight sm:text-[28px]">{welcome ? `Welcome, ${first}` : `Hello, ${first}`}</h1>
      </header>

      {/* Primary action */}
      <Link href="/app/capture" className="group flex items-center gap-4 rounded-3xl bg-accent p-5 text-white shadow-pop transition active:scale-[0.99] sm:p-6">
        <span className="flex size-14 shrink-0 items-center justify-center rounded-2xl bg-white/15"><Mic className="size-7" strokeWidth={2.4} /></span>
        <span className="min-w-0 flex-1">
          <span className="block text-xl font-semibold">Capture</span>
          <span className="block text-[15px] text-white/85">Walk the job — talk, snap photos, measure.</span>
        </span>
        <ArrowRight className="size-6 shrink-0 transition-transform group-hover:translate-x-0.5" />
      </Link>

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

      {review.total > 0 && (
        <Section title="Needs your review">
          <Card className="border-warning/40">
            <CardBody className="pb-2">
              <p className="flex items-center gap-2 text-[15px] font-medium text-warning">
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
        </Section>
      )}

      <Section title="Continue where you left off" action={<Link href="/app/projects" className="text-sm font-medium text-brand">All projects</Link>}>
        {recent.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-border-strong px-6 py-10 text-center">
            <FolderKanban className="mx-auto mb-2 size-8 text-subtle" />
            <p className="text-[15px] font-medium">No active projects</p>
            <p className="mt-1 text-sm text-muted">Start one for a quick scope, a walkthrough, a condition report or a punch list.</p>
            <LinkButton href="/app/projects/new" className="mt-4" size="lg"><Plus className="size-5" /> New project</LinkButton>
          </div>
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2">
            {recent.map((r) => (
              <li key={r.project.id}>
                <Link href={`/app/projects/${r.project.id}`} className="block h-full rounded-2xl border border-border bg-surface p-4 shadow-card hover:border-border-strong">
                  <div className="flex items-center justify-between gap-2 text-xs text-muted">
                    <span>{modeLabel(r.project.mode)}</span><span>{relativeTime(r.project.updatedAt)}</span>
                  </div>
                  <div className="mt-1 truncate text-[16px] font-semibold">{r.project.name}</div>
                  {(r.propertyAddress || r.propertyName) && (
                    <div className="mt-0.5 flex items-center gap-1.5 truncate text-sm text-muted"><Building2 className="size-3.5 shrink-0" />{r.propertyAddress || r.propertyName}</div>
                  )}
                  <div className="mt-2 text-sm text-muted">{r.itemCount} scope items · {r.photoCount} photos</div>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title="Recent documents" action={<Link href="/app/documents" className="text-sm font-medium text-brand">All</Link>} />
          {docs.length === 0 ? (
            <CardBody className="text-sm text-muted">Documents you generate — scopes of work, condition reports, punch lists — will appear here.</CardBody>
          ) : (
            <ul className="mt-2 divide-y divide-border border-t border-border">
              {docs.map((d) => (
                <li key={d.id}>
                  <Link href={`/app/documents/${d.id}`} className="flex min-h-14 items-center gap-3 px-4 py-2 hover:bg-surface-2/60 sm:px-5">
                    <FileText className="size-5 shrink-0 text-muted" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[15px]">{d.title}</span>
                      <span className="block truncate text-xs text-muted">{d.number} · {DOCUMENT_KIND_META[d.kind as DocumentKind]?.label ?? d.kind} · {d.projectName}</span>
                    </span>
                    <span className="shrink-0 text-xs text-subtle">{relativeTime(d.updatedAt)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card>
          <CardHeader title="Processing this month" action={<Link href="/app/more/plan" className="text-sm font-medium text-brand">Plan</Link>} />
          <CardBody>
            <UsageMeter used={usage.ops} limit={plan.aiOpsMonthly} planName={plan.name} />
          </CardBody>
        </Card>
      </div>
    </div>
  );
}
