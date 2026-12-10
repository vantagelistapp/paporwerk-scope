import Link from "next/link";
import { AlertTriangle, Camera, ChevronRight, FileDiff, Images, Mic, MessageSquareText, Plus, StickyNote } from "lucide-react";
import { EmptyState, LinkButton } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { can, canEdit } from "@/server/context";
import { crewOptions, listProjectCrew } from "@/server/services/project-crew";
import { CrewStrip } from "@/components/projects/crew-strip";
import { setProjectCrewAction } from "./actions";
import { listScopeItems, type ScopeItemRow } from "@/server/services/scope-items";
import { listPhotos, photoCounts, photoUrls } from "@/server/services/photos";
import { listCaptureFeed } from "@/server/services/transcripts";
import { TradeChip, TradeIcon } from "@/components/scope/trade-chip";
import { qtyDisplay } from "@/components/scope/format";
import { ProjectNotesEditor } from "@/components/projects/project-notes";
import { ProjectPhotoAdd } from "@/components/projects/project-photo-add";
import { listChangeOrders } from "@/server/services/change-orders";
import { getContractSummary } from "@/server/services/contract";
import { formatMoney } from "@/lib/calc/decimal";
import { loadProject } from "./_data";
import { getOrgTimeZone, projectEvents } from "@/server/services/schedule";
import { fmtDay, fmtTime, dayKey, relativeDayLabel } from "@/lib/schedule/time";
import { CalendarDays } from "lucide-react";

type Tab = "items" | "photos" | "notes";
const TABS: Tab[] = ["items", "photos", "notes"];

export default async function ProjectPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ tab?: string | string[] }> }) {
  const { id } = await params;
  const sp = await searchParams;
  const tab: Tab = TABS.includes(sp.tab as Tab) ? (sp.tab as Tab) : "items";
  const { ctx, project, areas } = await loadProject(id);
  const editable = canEdit(ctx) && project.status !== "archived";
  const capture = can(ctx, "capture") && project.status !== "archived";
  // Money (contract value, change-order totals) is only loaded for people who may see prices.
  const showMoney = can(ctx, "changeOrders.view") && can(ctx, "pricing.view");
  const base = `/app/projects/${id}`;

  const [items, counts, cos, crew, crewChoices, visits, tz] = await Promise.all([
    listScopeItems(ctx, id),
    photoCounts(ctx, id),
    showMoney ? listChangeOrders(ctx, id) : Promise.resolve(null),
    listProjectCrew(ctx, id),
    can(ctx, "projects.assignCrew") ? crewOptions(ctx, id) : Promise.resolve(null),
    projectEvents(ctx, id, { limit: 20 }),
    getOrgTimeZone(ctx),
  ]);
  const upcoming = visits.filter((v) => v.event.status === "scheduled");
  const contract = cos ? await getContractSummary(ctx, id, cos.map((x) => ({ status: x.changeOrder.status, total: x.total, scheduleImpactDays: x.changeOrder.scheduleImpactDays }))) : null;
  const photoTotal = Object.values(counts).reduce((a, b) => a + b, 0);

  const tabs: { key: Tab; label: string }[] = [
    { key: "items", label: `Items (${items.length})` },
    { key: "photos", label: `Photos (${photoTotal})` },
    { key: "notes", label: "Notes" },
  ];

  return (
    <div className="mx-auto max-w-3xl">
      {contract && cos ? <ContractStrip href={`${base}/change-orders`} contract={contract} coCount={cos.length} /> : null}
      <CrewStrip
        crew={crew.map((c) => ({ userId: c.userId, name: c.name }))}
        options={crewChoices?.map((c) => ({ userId: c.userId, name: c.name, email: c.email, role: c.role, assigned: c.assigned })) ?? null}
        save={setProjectCrewAction.bind(null, id)}
      />
      <ScheduleStrip href={`${base}/schedule`} next={upcoming[0] ? { title: upcoming[0].event.title, startsAt: upcoming[0].event.startsAt, allDay: upcoming[0].event.allDay } : null} count={upcoming.length} tz={tz} canSchedule={can(ctx, "schedule.edit")} />
      <nav aria-label="Project views" className="mb-4 grid grid-cols-3 gap-1 rounded-xl border border-border bg-surface p-1">
        {tabs.map((t) => (
          <Link
            key={t.key}
            href={t.key === "items" ? base : `${base}?tab=${t.key}`}
            scroll={false}
            replace
            aria-current={tab === t.key ? "page" : undefined}
            className={cn(
              "flex h-10 items-center justify-center rounded-lg text-sm font-medium transition-colors",
              tab === t.key ? "bg-brand bg-cta font-semibold text-brand-fg shadow-glow" : "text-muted hover:text-text",
            )}
          >
            {t.label}
          </Link>
        ))}
      </nav>

      {tab === "items" && <ItemsTab base={base} items={items} areaOrder={areas.map((a) => a.id)} editable={editable} capture={capture} />}
      {tab === "photos" && <PhotosTab base={base} projectId={id} editable={capture} />}
      {tab === "notes" && <NotesTab base={base} projectId={id} notes={project.notes ?? ""} editable={capture} />}
    </div>
  );
}

/* ─────────── Schedule ─────────── */

function ScheduleStrip({ href, next, count, tz, canSchedule }: { href: string; next: { title: string; startsAt: Date; allDay: boolean } | null; count: number; tz: string; canSchedule: boolean }) {
  if (!next && !canSchedule) return null;
  const today = dayKey(new Date(), tz);
  const day = next ? dayKey(next.startsAt, tz) : null;
  const when = next && day ? `${relativeDayLabel(day, today) === fmtDay(day, { weekday: "long", month: "short", day: "numeric" }) ? fmtDay(day) : relativeDayLabel(day, today)}${next.allDay ? "" : ` · ${fmtTime(next.startsAt, tz)}`}` : null;
  return (
    <Link href={href} data-testid="project-schedule-strip" className="mb-3 flex min-h-14 items-center gap-3 rounded-2xl border border-border bg-surface px-3.5 py-2 shadow-card hover:border-border-strong">
      <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand"><CalendarDays className="size-5" /></span>
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-semibold">{next ? `Next: ${when}` : "Schedule"}</span>
        <span className="block truncate text-[13px] text-muted">{next ? `${next.title}${count > 1 ? ` · ${count - 1} more coming up` : ""}` : "No visits scheduled — schedule one"}</span>
      </span>
      <ChevronRight className="size-5 shrink-0 text-muted" />
    </Link>
  );
}

/* ─────────── Contract ─────────── */

function ContractStrip({ href, contract, coCount }: { href: string; contract: Awaited<ReturnType<typeof getContractSummary>>; coCount: number }) {
  const s = contract.summary;
  const has = !!contract.baseline;
  const sub = [
    coCount ? `${coCount} change order${coCount === 1 ? "" : "s"}` : "No change orders",
    s.pendingCount ? `${s.pendingCount} pending` : null,
  ].filter(Boolean).join(" · ");
  return (
    <Link href={href} className="mb-3 flex min-h-14 items-center gap-3 rounded-2xl border border-border bg-surface px-3.5 py-2 shadow-card hover:border-border-strong">
      <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand"><FileDiff className="size-5" /></span>
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-semibold">{has ? "Contract" : "Change orders"}</span>
        <span className="block truncate text-[13px] text-muted">{sub}</span>
      </span>
      {has ? (
        <span className="text-right">
          <span className="block text-[11px] text-muted">Revised</span>
          <span className="tabular block text-[15px] font-semibold">{formatMoney(s.revised, contract.currency)}</span>
        </span>
      ) : null}
      <ChevronRight className="size-5 shrink-0 text-muted" />
    </Link>
  );
}

/* ─────────── Items ─────────── */

function ItemsTab({ base, items, areaOrder, editable, capture }: { base: string; items: ScopeItemRow[]; areaOrder: string[]; editable: boolean; capture: boolean }) {
  const review = items.filter((r) => r.item.needsReview).length;
  // Group by area (project area order), unassigned last. Headers only when there is more than one group.
  const groups = new Map<string, { label: string; rows: ScopeItemRow[] }>();
  const sorted = [...items].sort((a, b) => {
    const ai = a.item.areaId ? areaOrder.indexOf(a.item.areaId) : Number.MAX_SAFE_INTEGER;
    const bi = b.item.areaId ? areaOrder.indexOf(b.item.areaId) : Number.MAX_SAFE_INTEGER;
    return ai - bi;
  });
  for (const r of sorted) {
    const key = r.item.areaId ?? "none";
    const g = groups.get(key) ?? { label: r.areaName ?? "No area", rows: [] };
    g.rows.push(r);
    groups.set(key, g);
  }
  const showHeaders = groups.size > 1;

  return (
    <div>
      {review > 0 && (
        <Link href={`${base}/scope?review=1`} className="mb-3 flex min-h-11 items-center gap-2 rounded-xl border border-warning/40 bg-warning-soft/50 px-3.5 text-sm text-warning">
          <AlertTriangle className="size-4 shrink-0" />
          <span className="flex-1">{review} item{review === 1 ? " needs" : "s need"} your review</span>
          <ChevronRight className="size-4" />
        </Link>
      )}

      {items.length === 0 ? (
        <EmptyState
          icon={<MessageSquareText />}
          title="No scope items yet"
          body={capture ? "Walk the job and speak what you see, or add an item by hand." : "Scope items for this project will appear here."}
          action={capture ? <LinkButton href={`${base}/capture`} size="lg"><Mic className="size-5" /> Start capturing</LinkButton> : undefined}
        />
      ) : (
        <div className="space-y-5">
          {[...groups.entries()].map(([key, g]) => (
            <section key={key}>
              {showHeaders && <h2 className="mb-2 px-1 text-xs font-semibold tracking-wide text-muted uppercase">{g.label}</h2>}
              <ul className="space-y-2.5">
                {g.rows.map((r) => <li key={r.item.id}><ItemCard base={base} row={r} /></li>)}
              </ul>
            </section>
          ))}
        </div>
      )}

      {editable && (
        <div className="sticky bottom-[var(--nav-offset)] z-20 mt-5 lg:bottom-6">
          <LinkButton href={`${base}/scope/new`} size="lg" className="w-full rounded-2xl">
            <Plus className="size-5" strokeWidth={2.5} /> Add Item
          </LinkButton>
        </div>
      )}
    </div>
  );
}

function ItemCard({ base, row }: { base: string; row: ScopeItemRow }) {
  const i = row.item;
  const thumb = row.photos[0]?.thumbUrl;
  const qty = qtyDisplay(i.quantity, i.unit, i.quantityStatus);
  const detail = i.locationLabel && i.locationLabel.toLowerCase() !== (row.areaName ?? "").toLowerCase() ? i.locationLabel : null;
  const location = [row.areaName, detail].filter(Boolean).join(" · ");
  const meta = [qty, location].filter(Boolean);
  return (
    <Link href={`${base}/scope/${i.id}`} className="flex items-center gap-3 rounded-2xl border border-border bg-surface p-2.5 pr-3 shadow-card transition-colors hover:border-border-strong">
      <div className="relative flex size-[76px] shrink-0 items-center justify-center overflow-hidden rounded-xl bg-surface-2">
        {thumb ? (
          // eslint-disable-next-line @next/next/no-img-element -- signed URLs
          <img src={thumb} alt="" className="size-full object-cover" loading="lazy" />
        ) : (
          <TradeIcon trade={i.trade} className="size-7 text-subtle" />
        )}
      </div>
      <div className="min-w-0 flex-1">
        <TradeChip trade={i.trade} />
        <p className="mt-1 line-clamp-2 text-[15px] leading-snug font-semibold text-text">{i.proposedAction}</p>
        {meta.length > 0 ? (
          <p className="mt-0.5 truncate text-[13px] text-muted">{meta.join(" • ")}</p>
        ) : (
          <p className="mt-0.5 text-[13px] text-subtle">No quantity yet</p>
        )}
      </div>
      {i.needsReview && <span className="size-2.5 shrink-0 rounded-full bg-warning" role="img" aria-label="Needs review" title="Needs review" />}
      <ChevronRight className="size-5 shrink-0 text-muted" />
    </Link>
  );
}

/* ─────────── Photos ─────────── */

async function PhotosTab({ base, projectId, editable }: { base: string; projectId: string; editable: boolean }) {
  const { ctx } = await loadProject(projectId);
  const rows = await listPhotos(ctx, projectId);
  return (
    <div className="space-y-4">
      {editable && <ProjectPhotoAdd projectId={projectId} />}
      {rows.length === 0 ? (
        <EmptyState icon={<Camera />} title="No photos yet" body={editable ? "Take photos as you walk the property. They're kept at full quality and ready for reports." : "Photos taken on this project will appear here."} />
      ) : (
        <>
          <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4">
            {rows.map((p) => (
              <li key={p.id}>
                <Link href={`${base}/photos/${p.id}`} className="group relative block overflow-hidden rounded-xl border border-border bg-surface-2">
                  {/* eslint-disable-next-line @next/next/no-img-element -- signed URLs */}
                  <img src={photoUrls(p).thumb} alt={p.caption ?? "Project photo"} className="aspect-square w-full object-cover transition-transform group-hover:scale-[1.03]" loading="lazy" />
                  {p.areaName && (
                    <span className="absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-black/70 to-transparent px-2 pt-4 pb-1 text-[11px] font-medium text-white">{p.areaName}</span>
                  )}
                </Link>
              </li>
            ))}
          </ul>
          <Link href={`${base}/photos`} className="flex min-h-12 items-center gap-3 rounded-2xl border border-border bg-surface px-4 text-[15px] hover:border-border-strong">
            <Images className="size-5 text-muted" />
            <span className="flex-1">Filter, group and organize photos</span>
            <ChevronRight className="size-4 text-muted" />
          </Link>
        </>
      )}
    </div>
  );
}

/* ─────────── Notes ─────────── */

const fmtWhen = (d: Date) => d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

async function NotesTab({ base, projectId, notes, editable }: { base: string; projectId: string; notes: string; editable: boolean }) {
  const { ctx } = await loadProject(projectId);
  const feed = (await listCaptureFeed(ctx, projectId, { limit: 60 })).filter((e) => e.transcript && e.transcript.text.trim());
  return (
    <div className="space-y-6">
      <ProjectNotesEditor projectId={projectId} initial={notes} canEdit={editable} />

      <section>
        <div className="mb-2 flex items-center justify-between px-1">
          <h2 className="text-xs font-semibold tracking-wide text-muted uppercase">Capture notes</h2>
          {editable && <Link href={`${base}/capture`} className="text-sm font-medium text-brand">Add note</Link>}
        </div>
        {feed.length === 0 ? (
          <EmptyState icon={<StickyNote />} title="No capture notes yet" body="Voice notes and typed notes from site visits appear here, newest first." />
        ) : (
          <ul className="space-y-2.5">
            {feed.map((e) => (
              <li key={e.key} className="rounded-2xl border border-border bg-surface p-4 shadow-card">
                <div className="mb-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
                  {e.kind === "voice" ? <Mic className="size-3.5" /> : <MessageSquareText className="size-3.5" />}
                  <time dateTime={e.at.toISOString()}>{fmtWhen(e.at)}</time>
                  {e.areaName && <><span aria-hidden>•</span><span>{e.areaName}</span></>}
                  {e.transcript?.edited && <><span aria-hidden>•</span><span>edited</span></>}
                  {e.observationCount > 0 && <><span aria-hidden>•</span><span>{e.observationCount} observation{e.observationCount === 1 ? "" : "s"}</span></>}
                </div>
                <p className="text-[15px] leading-relaxed whitespace-pre-line text-text">{e.transcript!.text}</p>
                {e.items.length > 0 && (
                  <ul className="mt-3 space-y-1.5">
                    {e.items.map((it) => (
                      <li key={it.id}>
                        <Link href={`${base}/scope/${it.id}`} className="flex min-h-10 items-center gap-2 rounded-xl bg-surface-2 px-3 text-sm hover:bg-surface-3">
                          <TradeChip trade={it.trade} />
                          <span className="min-w-0 flex-1 truncate">{it.proposedAction}</span>
                          {it.needsReview && <span className="size-2 shrink-0 rounded-full bg-warning" aria-label="Needs review" />}
                          <ChevronRight className="size-4 shrink-0 text-muted" />
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
