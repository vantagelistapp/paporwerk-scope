"use client";

import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Check, CheckSquare, Copy, Link2, PenLine, Sparkles, X } from "lucide-react";
import { PHOTO_PHASES, type PhotoPhase } from "@/lib/contracts/domain";
import { Badge, Button, Select } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { bulkUpdatePhotosAction } from "@/app/app/projects/[id]/photos/actions";
import { PHASE_LABELS, PHASE_TONES } from "./photo-labels";

export interface GalleryPhoto {
  id: string;
  thumb: string;
  caption: string | null;
  areaId: string | null;
  areaName: string | null;
  phase: PhotoPhase;
  duplicateOfId: string | null;
  paired: boolean;
  annotated: boolean;
  aiStatus: string;
  when: string;
  dateLabel: string;
}

interface Props {
  projectId: string;
  photos: GalleryPhoto[];
  areas: { id: string; name: string }[];
  filters: { area: string; phase: string; group: "area" | "date" };
  totalCount: number;
  canEdit: boolean;
}

export function PhotoGallery({ projectId, photos, areas, filters, totalCount, canEdit }: Props) {
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkArea, setBulkArea] = useState<string>("__keep");
  const [bulkPhase, setBulkPhase] = useState<string>("__keep");
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  const setFilter = (key: string, value: string) => {
    const q = new URLSearchParams(search.toString());
    if (value) q.set(key, value);
    else q.delete(key);
    router.replace(`${pathname}${q.toString() ? `?${q}` : ""}`, { scroll: false });
  };

  const groups = useMemo(() => {
    const out: { key: string; label: string; photos: GalleryPhoto[] }[] = [];
    if (filters.group === "date") {
      const sorted = [...photos].sort((a, b) => b.when.localeCompare(a.when));
      for (const p of sorted) {
        const last = out[out.length - 1];
        if (last && last.label === p.dateLabel) last.photos.push(p);
        else out.push({ key: p.dateLabel, label: p.dateLabel, photos: [p] });
      }
      return out;
    }
    for (const a of areas) {
      const ps = photos.filter((p) => p.areaId === a.id);
      if (ps.length) out.push({ key: a.id, label: a.name, photos: ps });
    }
    const none = photos.filter((p) => !p.areaId || !areas.some((a) => a.id === p.areaId));
    if (none.length) out.push({ key: "none", label: "No area", photos: none });
    return out;
  }, [photos, areas, filters.group]);

  const toggle = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const applyBulk = () => {
    const input: { areaId?: string | null; phase?: string } = {};
    if (bulkArea !== "__keep") input.areaId = bulkArea || null;
    if (bulkPhase !== "__keep") input.phase = bulkPhase;
    if (!Object.keys(input).length) {
      setMessage({ tone: "error", text: "Choose an area or phase to apply." });
      return;
    }
    start(async () => {
      const r = await bulkUpdatePhotosAction(projectId, [...selected], input);
      if (r.ok) {
        setMessage({ tone: "ok", text: `Updated ${r.data} photo${r.data === 1 ? "" : "s"}.` });
        setSelected(new Set());
        setSelecting(false);
        setBulkArea("__keep");
        setBulkPhase("__keep");
        router.refresh();
      } else setMessage({ tone: "error", text: r.error });
    });
  };

  return (
    <div>
      {/* Filters */}
      <div className="mb-4 flex flex-wrap items-end gap-2">
        <div className="min-w-40 flex-1 sm:max-w-56 sm:flex-none">
          <label htmlFor="f-area" className="sr-only">Filter by area</label>
          <Select id="f-area" value={filters.area} onChange={(e) => setFilter("area", e.target.value)} className="h-11">
            <option value="">All areas</option>
            {areas.map((a) => (
              <option key={a.id} value={a.id}>{a.name}</option>
            ))}
            <option value="none">No area</option>
          </Select>
        </div>
        <div className="min-w-32 flex-1 sm:max-w-44 sm:flex-none">
          <label htmlFor="f-phase" className="sr-only">Filter by phase</label>
          <Select id="f-phase" value={filters.phase} onChange={(e) => setFilter("phase", e.target.value)} className="h-11">
            <option value="">All phases</option>
            {PHOTO_PHASES.map((p) => (
              <option key={p} value={p}>{PHASE_LABELS[p]}</option>
            ))}
          </Select>
        </div>
        <div className="flex rounded-xl border border-border bg-surface-2 p-1" role="radiogroup" aria-label="Group photos by">
          {(["area", "date"] as const).map((g) => (
            <button
              key={g}
              type="button"
              role="radio"
              aria-checked={filters.group === g}
              onClick={() => setFilter("group", g === "area" ? "" : g)}
              className={cn("h-9 rounded-lg px-3 text-sm font-medium", filters.group === g ? "bg-surface text-text shadow-card" : "text-muted hover:text-text")}
            >
              By {g}
            </button>
          ))}
        </div>
        <div className="ml-auto flex items-center gap-2">
          <span className="text-sm text-muted">
            {photos.length === totalCount ? `${totalCount} photo${totalCount === 1 ? "" : "s"}` : `${photos.length} of ${totalCount}`}
          </span>
          {canEdit && photos.length ? (
            <Button
              variant={selecting ? "primary" : "secondary"}
              size="md"
              onClick={() => {
                setSelecting((s) => !s);
                setSelected(new Set());
                setMessage(null);
              }}
            >
              {selecting ? <X className="size-4" /> : <CheckSquare className="size-4" />}
              {selecting ? "Done" : "Select"}
            </Button>
          ) : null}
        </div>
      </div>

      {message ? (
        <p role="status" className={cn("mb-3 rounded-xl px-3 py-2 text-sm", message.tone === "ok" ? "bg-success-soft text-success" : "bg-danger-soft text-danger")}>
          {message.text}
        </p>
      ) : null}

      {!photos.length ? (
        <p className="rounded-2xl border border-dashed border-border-strong px-4 py-10 text-center text-sm text-muted">No photos match these filters.</p>
      ) : null}

      {groups.map((g) => (
        <section key={g.key} className="mb-7">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold tracking-wide text-muted uppercase">
              {g.label} <span className="font-normal normal-case">· {g.photos.length}</span>
            </h2>
            {selecting ? (
              <button
                type="button"
                className="h-9 rounded-lg px-2 text-sm text-brand hover:bg-surface-2"
                onClick={() =>
                  setSelected((s) => {
                    const n = new Set(s);
                    const all = g.photos.every((p) => n.has(p.id));
                    g.photos.forEach((p) => (all ? n.delete(p.id) : n.add(p.id)));
                    return n;
                  })
                }
              >
                {g.photos.every((p) => selected.has(p.id)) ? "Clear group" : "Select group"}
              </button>
            ) : null}
          </div>
          <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 sm:gap-3 md:grid-cols-4 lg:grid-cols-5">
            {g.photos.map((p) => {
              const isSel = selected.has(p.id);
              const inner = (
                <>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={p.thumb} alt={p.caption ?? `${PHASE_LABELS[p.phase]} photo${p.areaName ? ` — ${p.areaName}` : ""}`} loading="lazy" className="aspect-[4/3] w-full bg-surface-2 object-cover" />
                  <div className="pointer-events-none absolute inset-x-0 top-0 flex flex-wrap gap-1 p-1.5">
                    {p.phase !== "general" ? <Badge tone={PHASE_TONES[p.phase]} className="shadow-card">{PHASE_LABELS[p.phase]}</Badge> : null}
                    {p.duplicateOfId ? (
                      <Badge tone="warning" className="shadow-card">
                        <Copy className="size-3" aria-hidden /> Possible duplicate
                      </Badge>
                    ) : null}
                  </div>
                  <div className="pointer-events-none absolute right-1.5 bottom-1.5 flex gap-1">
                    {p.annotated && !canEdit ? <Icon label="Marked up"><PenLine /></Icon> : null}
                    {p.paired ? <Icon label="Before/after pair"><Link2 /></Icon> : null}
                    {p.aiStatus === "suggested" ? <Icon label="AI suggestion awaiting review"><Sparkles /></Icon> : null}
                  </div>
                  {p.caption ? <p className="truncate px-2 py-1.5 text-left text-xs text-muted">{p.caption}</p> : null}
                  {selecting ? (
                    <span className={cn("absolute top-1.5 right-1.5 flex size-7 items-center justify-center rounded-full border-2 shadow-card", isSel ? "border-brand bg-brand text-brand-fg" : "border-white bg-black/30")}>
                      {isSel ? <Check className="size-4" /> : null}
                    </span>
                  ) : null}
                </>
              );
              const cls = cn("relative block w-full overflow-hidden rounded-xl border bg-surface shadow-card transition", isSel ? "border-brand ring-2 ring-brand" : "border-border hover:border-border-strong");
              return (
                <li key={p.id} className="relative">
                  {selecting ? (
                    <button type="button" aria-pressed={isSel} onClick={() => toggle(p.id)} className={cls}>
                      {inner}
                    </button>
                  ) : (
                    <Link href={`/app/projects/${projectId}/photos/${p.id}`} className={cls}>
                      {inner}
                    </Link>
                  )}
                  {canEdit && !selecting ? (
                    <Link
                      href={`/app/projects/${projectId}/photos/${p.id}/annotate?from=photos`}
                      aria-label={p.annotated ? "Edit markup" : "Mark up"}
                      title={p.annotated ? "Edit markup" : "Mark up"}
                      data-testid="gallery-markup"
                      className="group absolute top-0 right-0 flex size-11 items-center justify-center"
                    >
                      <span className={cn("flex size-8 items-center justify-center rounded-full shadow-card transition [&>svg]:size-4", p.annotated ? "bg-brand text-brand-fg group-hover:brightness-110" : "bg-black/55 text-white group-hover:bg-black/75")}>
                        <PenLine />
                      </span>
                    </Link>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </section>
      ))}

      {selecting && selected.size ? (
        <div className="fixed inset-x-0 bottom-[var(--nav-offset)] z-40 px-3 lg:bottom-6 lg:left-auto lg:right-8 lg:w-[640px] lg:px-0">
          <div className="flex flex-col gap-2 rounded-2xl border border-border bg-surface p-3 shadow-lg sm:flex-row sm:items-center">
            <p className="shrink-0 text-sm font-medium">{selected.size} selected</p>
            <Select aria-label="Set area" value={bulkArea} onChange={(e) => setBulkArea(e.target.value)} className="h-11">
              <option value="__keep">Area: keep</option>
              <option value="">No area</option>
              {areas.map((a) => (
                <option key={a.id} value={a.id}>{a.name}</option>
              ))}
            </Select>
            <Select aria-label="Set phase" value={bulkPhase} onChange={(e) => setBulkPhase(e.target.value)} className="h-11">
              <option value="__keep">Phase: keep</option>
              {PHOTO_PHASES.map((p) => (
                <option key={p} value={p}>{PHASE_LABELS[p]}</option>
              ))}
            </Select>
            <Button onClick={applyBulk} disabled={pending} className="shrink-0">
              {pending ? "Applying…" : "Apply"}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function Icon({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <span title={label} aria-label={label} className="flex size-7 items-center justify-center rounded-full bg-black/55 text-white [&>svg]:size-3.5">
      {children}
    </span>
  );
}
