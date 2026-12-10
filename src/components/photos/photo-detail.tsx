"use client";

import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ChevronLeft, ChevronRight, Columns2, Copy, Download, Image as ImageIcon, Link2, Link2Off, ListChecks, PenLine, Plus, Search, Sparkles, Trash2, TriangleAlert,
} from "lucide-react";
import { PHOTO_PHASES, type PhotoPhase } from "@/lib/contracts/domain";
import { Badge, Button, Card, CardBody, CardHeader, FormError, Input, Select, Textarea, buttonClass } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { Sheet } from "@/components/projects/sheet";
import {
  confirmDescriptionAction, deletePhotoAction, linkScopeItemAction, pairPhotosAction, rejectDescriptionAction, suggestDescriptionAction,
  unlinkScopeItemAction, unpairPhotoAction, updatePhotoAction,
} from "@/app/app/projects/[id]/photos/actions";
import type { ActionResult } from "@/server/action";
import { PHASE_LABELS, PHASE_TONES, formatBytes } from "./photo-labels";
import type { MarkupLegend } from "@/lib/contracts/annotation";

export interface PhotoDetailData {
  projectId: string;
  photo: {
    id: string;
    caption: string | null;
    areaId: string | null;
    phase: PhotoPhase;
    width: number | null;
    height: number | null;
    sizeBytes: number;
    mimeType: string;
    takenAt: string | null;
    capturedAt: string;
    aiDescription: string | null;
    aiDescriptionStatus: "none" | "suggested" | "confirmed" | "rejected";
    urls: { thumb: string; display: string; original: string; annotated: string | null };
    annotationCount: number;
    /** Pin notes + dimension labels of the saved markup. */
    legend: MarkupLegend | null;
  };
  paired: { id: string; phase: PhotoPhase; caption: string | null; display: string; takenAt: string } | null;
  duplicateOf: { id: string; thumb: string } | null;
  areas: { id: string; name: string }[];
  pairCandidates: { id: string; thumb: string; phase: PhotoPhase; areaName: string | null; caption: string | null; areaId: string | null }[];
  linkedScopeItems: { id: string; proposedAction: string; locationLabel: string | null; trade: string }[];
  linkedPunchItems: { id: string; title: string; status: string }[];
  scopeItems: { id: string; proposedAction: string; locationLabel: string | null; isChangeOrder: boolean }[];
  vision: { configured: boolean; reason: string | null };
  canEdit: boolean;
  prevId: string | null;
  nextId: string | null;
  position: { index: number; total: number } | null;
}

function When({ iso }: { iso: string }) {
  return (
    <time dateTime={iso} suppressHydrationWarning>
      {new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
    </time>
  );
}

/** Small helper: run an action, surface errors, refresh on success. */
function useAction() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const run = <T,>(fn: () => Promise<ActionResult<T>>, onOk?: (data: T) => void) =>
    start(async () => {
      setError(null);
      const r = await fn();
      if (r.ok) {
        onOk?.(r.data);
        router.refresh();
      } else setError(r.error);
    });
  return { pending, error, setError, run };
}

export function PhotoDetailView({ data }: { data: PhotoDetailData }) {
  const { projectId, photo } = data;
  const base = `/app/projects/${projectId}/photos`;
  const [showAnnotated, setShowAnnotated] = useState(!!photo.urls.annotated);
  const [compare, setCompare] = useState(false);
  const displayed = showAnnotated && photo.urls.annotated ? photo.urls.annotated : photo.urls.display;

  const pairLeft = data.paired && (data.paired.phase === "before" || (photo.phase !== "before" && data.paired.takenAt < (photo.takenAt ?? photo.capturedAt)));

  return (
    <div>
      <div className="mb-3 flex items-center justify-between gap-2">
        <Link href={base} className="-ml-1 inline-flex h-11 items-center gap-1 rounded-lg pr-2 text-sm text-muted hover:text-text">
          <ChevronLeft className="size-4" /> All photos
        </Link>
        <div className="flex items-center gap-1">
          {data.position ? <span className="mr-1 text-sm text-muted">{data.position.index} of {data.position.total}</span> : null}
          <NavArrow href={data.prevId ? `${base}/${data.prevId}` : null} label="Previous photo"><ChevronLeft className="size-5" /></NavArrow>
          <NavArrow href={data.nextId ? `${base}/${data.nextId}` : null} label="Next photo"><ChevronRight className="size-5" /></NavArrow>
        </div>
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_380px] lg:items-start">
        {/* Viewer */}
        <div className="space-y-3 lg:sticky lg:top-16">
          {compare && data.paired ? (
            <div className="grid gap-2 sm:grid-cols-2">
              {(pairLeft
                ? [
                    { src: data.paired.display, phase: data.paired.phase, label: "Paired photo", id: data.paired.id },
                    { src: photo.urls.display, phase: photo.phase, label: "This photo", id: photo.id },
                  ]
                : [
                    { src: photo.urls.display, phase: photo.phase, label: "This photo", id: photo.id },
                    { src: data.paired.display, phase: data.paired.phase, label: "Paired photo", id: data.paired.id },
                  ]
              ).map((s) => (
                <figure key={s.id} className="overflow-hidden rounded-2xl border border-border bg-surface-2">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={s.src} alt={`${PHASE_LABELS[s.phase]} photo`} className="max-h-[70dvh] w-full object-contain" />
                  <figcaption className="flex items-center justify-between gap-2 border-t border-border bg-surface px-3 py-2 text-sm">
                    <Badge tone={PHASE_TONES[s.phase]}>{PHASE_LABELS[s.phase]}</Badge>
                    <span className="text-muted">{s.label}</span>
                  </figcaption>
                </figure>
              ))}
            </div>
          ) : (
            <figure className="overflow-hidden rounded-2xl border border-border bg-surface-2">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={displayed} alt={photo.caption ?? "Project photo"} className="max-h-[75dvh] w-full object-contain" />
              <figcaption className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-surface px-3 py-2 text-sm">
                {showAnnotated && photo.urls.annotated ? (
                  <span className="inline-flex items-center gap-1.5 font-medium text-accent"><PenLine className="size-4" /> Marked-up copy</span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 font-medium text-text"><ImageIcon className="size-4" /> Original photo</span>
                )}
                {photo.urls.annotated ? (
                  <div className="flex rounded-lg border border-border bg-surface-2 p-0.5" role="radiogroup" aria-label="Show">
                    {[
                      { v: false, l: "Original" },
                      { v: true, l: "Markup" },
                    ].map((o) => (
                      <button key={o.l} type="button" role="radio" aria-checked={showAnnotated === o.v} onClick={() => setShowAnnotated(o.v)} className={cn("h-9 rounded-md px-3 text-sm", showAnnotated === o.v ? "bg-surface font-medium shadow-card" : "text-muted")}>
                        {o.l}
                      </button>
                    ))}
                  </div>
                ) : null}
              </figcaption>
              {showAnnotated && photo.urls.annotated && photo.legend && (photo.legend.pins.length || photo.legend.dimensions.length) ? (
                <div className="border-t border-border bg-surface px-3 py-2 text-sm" data-testid="photo-markup-legend">
                  <ul className="space-y-1">
                    {photo.legend.pins.map((p) => (
                      <li key={p.n} className="flex gap-2">
                        <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-text text-[11px] font-bold text-surface">{p.n}</span>
                        <span className="min-w-0">{p.note}</span>
                      </li>
                    ))}
                    {photo.legend.dimensions.length ? (
                      <li className="text-muted">
                        Dimensions: <span className="font-medium text-text tabular-nums">{photo.legend.dimensions.join(", ")}</span>
                      </li>
                    ) : null}
                  </ul>
                </div>
              ) : null}
            </figure>
          )}

          <div className="flex flex-wrap gap-2">
            {data.canEdit ? (
              <Link href={`${base}/${photo.id}/annotate`} className={buttonClass("secondary", "md")}>
                <PenLine className="size-4" /> {photo.annotationCount ? "Edit markup" : "Mark up"}
              </Link>
            ) : null}
            {data.paired ? (
              <Button variant={compare ? "primary" : "secondary"} onClick={() => setCompare((c) => !c)}>
                <Columns2 className="size-4" /> {compare ? "Single view" : "Compare before/after"}
              </Button>
            ) : null}
            <a href={photo.urls.original} className={buttonClass("ghost", "md")} download>
              <Download className="size-4" /> Download original
            </a>
          </div>
        </div>

        {/* Side panel */}
        <div className="space-y-4">
          <DetailsCard data={data} />
          {data.canEdit ? <CaptionCard data={data} /> : photo.caption ? (
            <Card><CardBody><p className="text-sm whitespace-pre-wrap">{photo.caption}</p></CardBody></Card>
          ) : null}
          <AiDescriptionCard data={data} />
          <PairingCard data={data} />
          <ScopeLinksCard data={data} />
          {data.canEdit ? <DeleteCard data={data} /> : null}
        </div>
      </div>
    </div>
  );
}

function NavArrow({ href, label, children }: { href: string | null; label: string; children: React.ReactNode }) {
  if (!href) return <span aria-hidden className="flex size-11 items-center justify-center rounded-xl text-subtle opacity-40">{children}</span>;
  return (
    <Link href={href} aria-label={label} className="flex size-11 items-center justify-center rounded-xl text-muted hover:bg-surface-2 hover:text-text">
      {children}
    </Link>
  );
}

function DetailsCard({ data }: { data: PhotoDetailData }) {
  const p = data.photo;
  return (
    <Card>
      <CardBody className="space-y-3">
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
          <dt className="text-muted">Taken</dt>
          <dd>{p.takenAt ? <When iso={p.takenAt} /> : <span className="text-subtle">Not recorded by camera</span>}</dd>
          <dt className="text-muted">Uploaded</dt>
          <dd><When iso={p.capturedAt} /></dd>
          <dt className="text-muted">Size</dt>
          <dd>
            {p.width && p.height ? `${p.width} × ${p.height} px · ` : ""}
            {formatBytes(p.sizeBytes)} · {p.mimeType.replace("image/", "").toUpperCase()}
          </dd>
        </dl>
        {data.duplicateOf ? (
          <Link href={`/app/projects/${data.projectId}/photos/${data.duplicateOf.id}`} className="flex items-center gap-3 rounded-xl bg-warning-soft p-2 text-sm text-warning">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={data.duplicateOf.thumb} alt="" className="size-11 rounded-lg object-cover" />
            <span className="flex-1"><Copy className="mr-1 inline size-4" />Looks like a near-duplicate of another photo. Review and delete one if it isn&apos;t needed.</span>
          </Link>
        ) : null}
      </CardBody>
    </Card>
  );
}

function CaptionCard({ data }: { data: PhotoDetailData }) {
  const p = data.photo;
  const [caption, setCaption] = useState(p.caption ?? "");
  const [saved, setSaved] = useState(false);
  const { pending, error, run } = useAction();
  const dirty = caption.trim() !== (p.caption ?? "");
  const save = (input: Parameters<typeof updatePhotoAction>[2]) => run(() => updatePhotoAction(data.projectId, p.id, input), () => setSaved(true));
  return (
    <Card>
      <CardHeader title="Caption & placement" description="Your words — used as the photo caption in reports." />
      <CardBody className="space-y-3">
        <Textarea
          aria-label="Caption"
          value={caption}
          maxLength={2000}
          placeholder="e.g. Water staining on ceiling above tub, approx. 2 ft wide"
          onChange={(e) => {
            setCaption(e.target.value);
            setSaved(false);
          }}
        />
        <div className="flex items-center gap-3">
          <Button onClick={() => save({ caption })} disabled={!dirty || pending}>{pending ? "Saving…" : "Save caption"}</Button>
          {saved && !dirty ? <span className="text-sm text-success" role="status">Saved</span> : null}
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="ph-area" className="mb-1.5 block text-sm font-medium">Area</label>
            <Select id="ph-area" defaultValue={p.areaId ?? ""} disabled={pending} onChange={(e) => save({ areaId: e.target.value || null })}>
              <option value="">No area</option>
              {data.areas.map((a) => (
                <option key={a.id} value={a.id}>{a.name}</option>
              ))}
            </Select>
          </div>
          <div>
            <label htmlFor="ph-phase" className="mb-1.5 block text-sm font-medium">Phase</label>
            <Select id="ph-phase" defaultValue={p.phase} disabled={pending} onChange={(e) => save({ phase: e.target.value })}>
              {PHOTO_PHASES.map((ph) => (
                <option key={ph} value={ph}>{PHASE_LABELS[ph]}</option>
              ))}
            </Select>
          </div>
        </div>
        <FormError message={error} />
      </CardBody>
    </Card>
  );
}

function AiDescriptionCard({ data }: { data: PhotoDetailData }) {
  const p = data.photo;
  const { pending, error, run } = useAction();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(p.aiDescription ?? "");
  const [copy, setCopy] = useState(!p.caption);

  if (!data.vision.configured) {
    return (
      <Card>
        <CardHeader title={<span className="inline-flex items-center gap-2"><Sparkles className="size-4 text-subtle" /> AI description</span>} />
        <CardBody>
          <p className="text-sm text-muted">{data.vision.reason ?? "AI photo descriptions are not configured."}</p>
          {p.aiDescriptionStatus === "confirmed" && p.aiDescription ? (
            <p className="mt-3 rounded-xl bg-surface-2 p-3 text-sm">
              <Badge tone="success" className="mb-1">Confirmed by user</Badge>
              <br />
              {p.aiDescription}
            </p>
          ) : null}
        </CardBody>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader
        title={<span className="inline-flex items-center gap-2"><Sparkles className="size-4 text-accent" /> AI description</span>}
        description="Describes visible conditions only. Never used in documents until you confirm it."
      />
      <CardBody className="space-y-3">
        {p.aiDescriptionStatus === "suggested" && p.aiDescription ? (
          <div className="rounded-xl border border-dashed border-accent/50 bg-accent-soft/40 p-3">
            <p className="mb-1.5 inline-flex items-center gap-1.5 text-xs font-semibold tracking-wide text-accent uppercase">
              <TriangleAlert className="size-3.5" /> AI suggestion — not verified
            </p>
            {editing ? (
              <Textarea aria-label="Edit AI suggestion" value={text} onChange={(e) => setText(e.target.value)} maxLength={2000} />
            ) : (
              <p className="text-sm leading-relaxed whitespace-pre-wrap">{p.aiDescription}</p>
            )}
          </div>
        ) : null}
        {p.aiDescriptionStatus === "confirmed" && p.aiDescription ? (
          <div className="rounded-xl bg-surface-2 p-3 text-sm">
            <Badge tone="success" className="mb-1.5">Confirmed by you</Badge>
            <p className="leading-relaxed whitespace-pre-wrap">{p.aiDescription}</p>
          </div>
        ) : null}
        {p.aiDescriptionStatus === "rejected" ? <p className="text-sm text-muted">The last suggestion was rejected.</p> : null}

        {data.canEdit ? (
          p.aiDescriptionStatus === "suggested" ? (
            <div className="space-y-2">
              <label className="flex min-h-11 items-center gap-2 text-sm">
                <input type="checkbox" className="size-5 accent-[var(--brand)]" checked={copy} onChange={(e) => setCopy(e.target.checked)} />
                Also use as the photo caption
              </label>
              <div className="flex flex-wrap gap-2">
                {editing ? (
                  <Button disabled={pending || !text.trim()} onClick={() => run(() => confirmDescriptionAction(data.projectId, p.id, text, copy), () => setEditing(false))}>Save & confirm</Button>
                ) : (
                  <>
                    <Button disabled={pending} onClick={() => run(() => confirmDescriptionAction(data.projectId, p.id, null, copy))}>Confirm</Button>
                    <Button variant="secondary" disabled={pending} onClick={() => { setText(p.aiDescription ?? ""); setEditing(true); }}>Edit & confirm</Button>
                  </>
                )}
                <Button variant="ghost" disabled={pending} onClick={() => run(() => rejectDescriptionAction(data.projectId, p.id), () => setEditing(false))}>Reject</Button>
              </div>
            </div>
          ) : (
            <Button variant="secondary" disabled={pending} onClick={() => run(() => suggestDescriptionAction(data.projectId, p.id), (d) => setText(d.description))}>
              <Sparkles className="size-4" /> {pending ? "Looking at the photo…" : p.aiDescriptionStatus === "none" ? "Suggest a description" : "Suggest again"}
            </Button>
          )
        ) : null}
        <FormError message={error} />
      </CardBody>
    </Card>
  );
}

function PairingCard({ data }: { data: PhotoDetailData }) {
  const p = data.photo;
  const [open, setOpen] = useState(false);
  const { pending, error, run } = useAction();
  const wantPhase: PhotoPhase | null = p.phase === "before" ? "after" : p.phase === "after" ? "before" : null;
  const candidates = useMemo(() => {
    const score = (c: PhotoDetailData["pairCandidates"][number]) => (c.areaId && c.areaId === p.areaId ? 0 : 2) + (wantPhase && c.phase === wantPhase ? 0 : 1);
    return [...data.pairCandidates].sort((a, b) => score(a) - score(b));
  }, [data.pairCandidates, p.areaId, wantPhase]);

  if (!data.paired && !data.canEdit) return null;
  return (
    <Card>
      <CardHeader title="Before / after" description={data.paired ? "Paired photos appear side by side in Before & After reports." : "Pair this photo with its before or after shot."} />
      <CardBody className="space-y-3">
        {data.paired ? (
          <Link href={`/app/projects/${data.projectId}/photos/${data.paired.id}`} className="flex items-center gap-3 rounded-xl border border-border p-2 hover:bg-surface-2">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={data.paired.display} alt="" className="size-14 rounded-lg object-cover" />
            <div className="min-w-0 flex-1">
              <Badge tone={PHASE_TONES[data.paired.phase]}>{PHASE_LABELS[data.paired.phase]}</Badge>
              <p className="mt-1 truncate text-sm text-muted">{data.paired.caption ?? "No caption"}</p>
            </div>
          </Link>
        ) : null}
        {data.canEdit ? (
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => setOpen(true)} disabled={!data.pairCandidates.length}>
              <Link2 className="size-4" /> {data.paired ? "Change pair" : "Choose pair"}
            </Button>
            {data.paired ? (
              <Button variant="ghost" disabled={pending} onClick={() => run(() => unpairPhotoAction(data.projectId, p.id))}>
                <Link2Off className="size-4" /> Unpair
              </Button>
            ) : null}
          </div>
        ) : null}
        {!data.pairCandidates.length && data.canEdit ? <p className="text-sm text-muted">Add another photo to this project to pair it.</p> : null}
        <FormError message={error} />
      </CardBody>
      <Sheet open={open} onClose={() => setOpen(false)} title={wantPhase ? `Choose the ${wantPhase} photo` : "Choose the paired photo"}>
        <p className="mb-3 text-sm text-muted">Photos from the same area are listed first. If neither photo has a phase yet, the earlier one becomes “Before”.</p>
        <ul className="grid grid-cols-3 gap-2 pb-2">
          {candidates.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                disabled={pending}
                onClick={() => run(() => pairPhotosAction(data.projectId, p.id, c.id), () => setOpen(false))}
                className="relative block w-full overflow-hidden rounded-xl border border-border text-left hover:border-brand"
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={c.thumb} alt={c.caption ?? ""} className="aspect-square w-full object-cover" loading="lazy" />
                <span className="absolute top-1 left-1"><Badge tone={PHASE_TONES[c.phase]}>{PHASE_LABELS[c.phase]}</Badge></span>
                <span className="block truncate px-1.5 py-1 text-xs text-muted">{c.areaName ?? "No area"}</span>
              </button>
            </li>
          ))}
        </ul>
      </Sheet>
    </Card>
  );
}

function ScopeLinksCard({ data }: { data: PhotoDetailData }) {
  const p = data.photo;
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const { pending, error, run } = useAction();
  const linked = new Set(data.linkedScopeItems.map((s) => s.id));
  const options = data.scopeItems.filter((s) => !linked.has(s.id) && (!q || `${s.proposedAction} ${s.locationLabel ?? ""}`.toLowerCase().includes(q.toLowerCase())));
  return (
    <Card>
      <CardHeader title="Linked scope items" description="Photos linked here appear as evidence for those items." />
      <CardBody className="space-y-2">
        {data.linkedScopeItems.length ? (
          <ul className="divide-y divide-border rounded-xl border border-border">
            {data.linkedScopeItems.map((s) => (
              <li key={s.id} className="flex items-center gap-2 py-1 pr-1 pl-3">
                <div className="min-w-0 flex-1 py-1.5">
                  <p className="text-sm">{s.proposedAction}</p>
                  {s.locationLabel ? <p className="text-xs text-muted">{s.locationLabel}</p> : null}
                </div>
                {data.canEdit ? (
                  <button type="button" disabled={pending} onClick={() => run(() => unlinkScopeItemAction(data.projectId, p.id, s.id))} className="flex size-11 items-center justify-center rounded-lg text-muted hover:bg-surface-2 hover:text-danger" aria-label={`Unlink ${s.proposedAction}`}>
                    <Link2Off className="size-4" />
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">Not linked to any scope item.</p>
        )}
        {data.linkedPunchItems.length ? (
          <div className="pt-2">
            <p className="mb-1 text-xs font-semibold tracking-wide text-muted uppercase">Punch items</p>
            <ul className="space-y-1">
              {data.linkedPunchItems.map((pi) => (
                <li key={pi.id} className="flex items-center gap-2 text-sm"><ListChecks className="size-4 text-muted" /> {pi.title}</li>
              ))}
            </ul>
          </div>
        ) : null}
        {data.canEdit ? (
          <Button variant="secondary" onClick={() => setOpen(true)}>
            <Plus className="size-4" /> Link scope item
          </Button>
        ) : null}
        <FormError message={error} />
      </CardBody>
      <Sheet open={open} onClose={() => setOpen(false)} title="Link to scope item">
        {data.scopeItems.length ? (
          <>
            <div className="relative mb-3">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle" />
              <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search scope items" className="pl-9" aria-label="Search scope items" />
            </div>
            <ul className="divide-y divide-border pb-2">
              {options.map((s) => (
                <li key={s.id}>
                  <button type="button" disabled={pending} onClick={() => run(() => linkScopeItemAction(data.projectId, p.id, s.id), () => setOpen(false))} className="flex min-h-12 w-full items-center gap-3 py-2 text-left hover:bg-surface-2">
                    <div className="min-w-0 flex-1">
                      <p className="text-sm">{s.proposedAction}</p>
                      <p className="text-xs text-muted">{[s.locationLabel, s.isChangeOrder ? "Change order" : null].filter(Boolean).join(" · ") || "No location"}</p>
                    </div>
                    <Link2 className="size-4 text-muted" />
                  </button>
                </li>
              ))}
              {!options.length ? <li className="py-4 text-center text-sm text-muted">No matching scope items.</li> : null}
            </ul>
          </>
        ) : (
          <p className="pb-4 text-sm text-muted">This project has no scope items yet. Capture observations or add items on the Scope tab first.</p>
        )}
      </Sheet>
    </Card>
  );
}

function DeleteCard({ data }: { data: PhotoDetailData }) {
  const [open, setOpen] = useState(false);
  const { pending, error, run } = useAction();
  return (
    <>
      <Button variant="ghost" className="w-full text-danger" onClick={() => setOpen(true)}>
        <Trash2 className="size-4" /> Delete photo
      </Button>
      <Sheet open={open} onClose={() => setOpen(false)} title="Delete this photo?">
        <p className="text-sm text-muted">The original file, its annotations and its links to scope items will be permanently removed. This can’t be undone.</p>
        <FormError message={error} />
        <div className="mt-4 flex gap-2 pb-2">
          <Button variant="danger" disabled={pending} onClick={() => run(() => deletePhotoAction(data.projectId, data.photo.id))}>
            {pending ? "Deleting…" : "Delete permanently"}
          </Button>
          <Button variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
        </div>
      </Sheet>
    </>
  );
}
