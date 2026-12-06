"use client";
import { useEffect, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Camera, ChevronDown, ClipboardCheck, ClipboardList, FileDiff, FileText, Images, Loader2, Receipt, Route, SplitSquareHorizontal, TrendingUp } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { Button, Field, FormError, Input, Select, Textarea, cn } from "@/components/ui";
import type { DocumentKind, OrganizeBy } from "@/lib/contracts/domain";
import type { DocumentOptionsInput, PhotoSize } from "@/lib/contracts/document";
import type { ActionResult } from "@/server/action";
import { Switch } from "./switch";

export interface KindOption {
  kind: DocumentKind;
  label: string;
  description: string;
  defaults: { organizeBy?: OrganizeBy; includePricing?: boolean; includePhotos?: boolean; photoSize?: PhotoSize };
  disabledReason?: string | null;
}

const ICONS: Record<DocumentKind, LucideIcon> = {
  scope_of_work: FileText,
  condition_report: ClipboardCheck,
  walkthrough_report: Route,
  punch_list: ClipboardList,
  change_order: FileDiff,
  progress_report: TrendingUp,
  before_after: SplitSquareHorizontal,
  photo_package: Images,
  estimate: Receipt,
};

interface State {
  kind: DocumentKind;
  title: string;
  organizeBy: OrganizeBy;
  includePricing: boolean;
  includePhotos: boolean;
  includeQuantities: boolean;
  includeMeasurements: boolean;
  photoSize: PhotoSize;
  areaIds: string[];
  walkthroughId: string;
  dateFrom: string;
  dateTo: string;
  intro: string;
  notes: string;
  showTraceRefs: boolean;
  changeOrderId: string;
}

const iso = (d: Date) => d.toISOString().slice(0, 10);

export function GenerateDocumentForm({
  projectId,
  kinds,
  areas,
  walkthroughs,
  changeOrders,
  initialKind,
  initialChangeOrderId,
  defaultOrganizeBy,
  action,
}: {
  projectId: string;
  kinds: KindOption[];
  areas: { id: string; name: string }[];
  walkthroughs: { id: string; title: string }[];
  changeOrders: { id: string; number: number; title: string; status: string }[];
  initialKind: DocumentKind | null;
  initialChangeOrderId: string | null;
  defaultOrganizeBy: OrganizeBy;
  action: (projectId: string, input: { kind: DocumentKind; title?: string | null; options: DocumentOptionsInput }) => Promise<ActionResult<{ documentId: string }>>;
}) {
  const router = useRouter();
  const draftKey = `scope-docgen:${projectId}`;
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const byKind = useMemo(() => new Map(kinds.map((k) => [k.kind, k])), [kinds]);

  const initial = (kind: DocumentKind, prev?: Partial<State>): State => {
    const d = byKind.get(kind)?.defaults ?? {};
    const today = new Date();
    return {
      kind,
      title: "",
      organizeBy: d.organizeBy && kind !== "scope_of_work" ? d.organizeBy : defaultOrganizeBy,
      includePricing: d.includePricing ?? false,
      includePhotos: d.includePhotos ?? true,
      includeQuantities: prev?.includeQuantities ?? true,
      includeMeasurements: prev?.includeMeasurements ?? false,
      photoSize: d.photoSize ?? "small",
      areaIds: prev?.areaIds ?? [],
      walkthroughId: prev?.walkthroughId ?? "",
      dateFrom: kind === "progress_report" ? iso(new Date(today.getTime() - 14 * 864e5)) : "",
      dateTo: kind === "progress_report" ? iso(today) : "",
      intro: prev?.intro ?? "",
      notes: prev?.notes ?? "",
      showTraceRefs: false,
      changeOrderId: kind === "change_order" ? (initialChangeOrderId ?? prev?.changeOrderId ?? changeOrders[0]?.id ?? "") : "",
    };
  };
  const [s, setS] = useState<State | null>(() => (initialKind ? initial(initialKind) : null));

  // Restore a saved draft of the free-text fields (long entries survive navigation).
  useEffect(() => {
    try {
      const raw = localStorage.getItem(draftKey);
      if (!raw) return;
      const d = JSON.parse(raw) as { intro?: string; notes?: string };
      // eslint-disable-next-line react-hooks/set-state-in-effect -- hydrate from localStorage once
      setS((cur) => (cur ? { ...cur, intro: cur.intro || d.intro || "", notes: cur.notes || d.notes || "" } : cur));
    } catch {
      /* ignore */
    }
  }, [draftKey]);
  useEffect(() => {
    if (!s) return;
    try {
      if (s.intro || s.notes) localStorage.setItem(draftKey, JSON.stringify({ intro: s.intro, notes: s.notes }));
    } catch {
      /* ignore */
    }
  }, [s, draftKey]);

  const pick = (kind: DocumentKind) => {
    setError(null);
    setS((cur) => initial(kind, cur ?? undefined));
  };
  const set = <K extends keyof State>(k: K, v: State[K]) => setS((cur) => (cur ? { ...cur, [k]: v } : cur));

  const submit = () => {
    if (!s) return;
    setError(null);
    start(async () => {
      const r = await action(projectId, {
        kind: s.kind,
        title: s.title || null,
        options: {
          organizeBy: s.organizeBy,
          includePricing: s.kind === "estimate" ? true : s.includePricing,
          includePhotos: s.includePhotos,
          includeQuantities: s.includeQuantities,
          includeMeasurements: s.includeMeasurements,
          photoSize: s.photoSize,
          areaIds: s.areaIds.length ? s.areaIds : null,
          walkthroughId: s.walkthroughId || null,
          dateFrom: s.dateFrom || null,
          dateTo: s.dateTo || null,
          intro: s.intro || null,
          notes: s.notes || null,
          showTraceRefs: s.showTraceRefs,
          changeOrderId: s.kind === "change_order" ? s.changeOrderId || null : null,
        },
      });
      if (!r.ok) {
        setError(r.error);
        return;
      }
      try {
        localStorage.removeItem(draftKey);
      } catch {
        /* ignore */
      }
      router.push(`/app/documents/${r.data.documentId}`);
    });
  };

  const showWalkthrough = s && ["walkthrough_report", "condition_report", "scope_of_work", "photo_package", "progress_report"].includes(s.kind) && walkthroughs.length > 0;
  const showDates = s && ["progress_report", "photo_package", "condition_report"].includes(s.kind);
  const hasScope = s && ["scope_of_work", "estimate", "change_order", "walkthrough_report", "condition_report"].includes(s.kind);

  return (
    <div className="space-y-5">
      <fieldset>
        <legend className="mb-2 text-sm font-medium">Document type</legend>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {kinds.map((k) => {
            const Icon = ICONS[k.kind];
            const active = s?.kind === k.kind;
            return (
              <button
                key={k.kind}
                type="button"
                disabled={!!k.disabledReason}
                onClick={() => pick(k.kind)}
                aria-pressed={active}
                className={cn(
                  "flex min-h-[76px] items-start gap-3 rounded-xl border p-3 text-left transition-colors disabled:opacity-50",
                  active ? "border-brand bg-brand-soft" : "border-border bg-surface hover:bg-surface-2",
                )}
              >
                <span className={cn("mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg", active ? "bg-brand text-brand-fg" : "bg-surface-2 text-muted")}>
                  <Icon className="size-[18px]" />
                </span>
                <span className="min-w-0">
                  <span className="block text-[15px] font-medium">{k.label}</span>
                  <span className="mt-0.5 block text-[13px] leading-snug text-muted">{k.disabledReason ?? k.description}</span>
                </span>
              </button>
            );
          })}
        </div>
      </fieldset>

      {s ? (
        <div className="space-y-4 rounded-2xl border border-border bg-surface p-4 shadow-card sm:p-5">
          {s.kind === "change_order" ? (
            <Field label="Change order" htmlFor="co">
              {changeOrders.length ? (
                <Select id="co" value={s.changeOrderId} onChange={(e) => set("changeOrderId", e.target.value)}>
                  {changeOrders.map((c) => (
                    <option key={c.id} value={c.id}>
                      #{c.number} — {c.title} ({c.status})
                    </option>
                  ))}
                </Select>
              ) : (
                <p className="text-sm text-muted">This project has no change orders yet. Create one on the Change orders tab first.</p>
              )}
            </Field>
          ) : null}

          {hasScope ? (
            <Field label="Organize scope by">
              <div className="grid grid-cols-3 gap-1 rounded-xl bg-surface-2 p-1">
                {(["area", "trade", "sequence"] as const).map((o) => (
                  <button
                    key={o}
                    type="button"
                    onClick={() => set("organizeBy", o)}
                    aria-pressed={s.organizeBy === o}
                    className={cn("h-10 rounded-lg text-sm font-medium", s.organizeBy === o ? "bg-surface text-text shadow-card" : "text-muted")}
                  >
                    {o === "area" ? "Location" : o === "trade" ? "Trade" : "Work sequence"}
                  </button>
                ))}
              </div>
            </Field>
          ) : null}

          <div className="grid gap-2 sm:grid-cols-2">
            {hasScope || s.kind === "estimate" ? (
              <Toggle
                label="Include pricing"
                hint={s.kind === "estimate" ? "Always included in an estimate" : "Line amounts and totals from the Pricing tab"}
                checked={s.kind === "estimate" ? true : s.includePricing}
                disabled={s.kind === "estimate"}
                onChange={(v) => set("includePricing", v)}
              />
            ) : null}
            {s.kind !== "photo_package" && s.kind !== "before_after" ? (
              <Toggle label="Include photos" hint="Referenced and area photos" checked={s.includePhotos} onChange={(v) => set("includePhotos", v)} />
            ) : null}
            {hasScope ? <Toggle label="Include quantities" hint="Quantity column with ≈ / to-verify markers" checked={s.includeQuantities} onChange={(v) => set("includeQuantities", v)} /> : null}
            {s.kind !== "photo_package" && s.kind !== "before_after" ? (
              <Toggle label="Include measurements" hint="Recorded measurements by area, verbatim" checked={s.includeMeasurements} onChange={(v) => set("includeMeasurements", v)} />
            ) : null}
          </div>

          {s.includePhotos || s.kind === "photo_package" || s.kind === "before_after" ? (
            <Field label="Photo size">
              <div className="grid grid-cols-2 gap-1 rounded-xl bg-surface-2 p-1">
                {(["small", "large"] as const).map((o) => (
                  <button key={o} type="button" onClick={() => set("photoSize", o)} aria-pressed={s.photoSize === o} className={cn("flex h-10 items-center justify-center gap-2 rounded-lg text-sm font-medium", s.photoSize === o ? "bg-surface text-text shadow-card" : "text-muted")}>
                    <Camera className={o === "small" ? "size-3.5" : "size-4.5"} /> {o === "small" ? "Small (3 across)" : "Large (2 across)"}
                  </button>
                ))}
              </div>
            </Field>
          ) : null}

          {showDates ? (
            <div className="grid grid-cols-2 gap-3">
              <Field label="From" htmlFor="df">
                <Input id="df" type="date" value={s.dateFrom} onChange={(e) => set("dateFrom", e.target.value)} />
              </Field>
              <Field label="To" htmlFor="dt">
                <Input id="dt" type="date" value={s.dateTo} onChange={(e) => set("dateTo", e.target.value)} />
              </Field>
            </div>
          ) : null}

          <button type="button" onClick={() => setMore((m) => !m)} className="flex h-11 w-full items-center justify-between rounded-xl px-1 text-sm font-medium text-muted hover:text-text" aria-expanded={more}>
            More options
            <ChevronDown className={cn("size-4 transition-transform", more && "rotate-180")} />
          </button>
          {more ? (
            <div className="space-y-4">
              <Field label="Title" hint="Leave blank for the default title" htmlFor="title">
                <Input id="title" value={s.title} maxLength={200} onChange={(e) => set("title", e.target.value)} placeholder="e.g. Kitchen water damage — repair scope" />
              </Field>
              {showWalkthrough ? (
                <Field label="Limit to one visit" htmlFor="wt">
                  <Select id="wt" value={s.walkthroughId} onChange={(e) => set("walkthroughId", e.target.value)}>
                    <option value="">All visits</option>
                    {walkthroughs.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.title}
                      </option>
                    ))}
                  </Select>
                </Field>
              ) : null}
              {areas.length > 1 ? (
                <Field label="Areas" hint={s.areaIds.length ? `${s.areaIds.length} selected` : "All areas included"}>
                  <div className="flex flex-wrap gap-2">
                    {areas.map((a) => {
                      const on = s.areaIds.includes(a.id);
                      return (
                        <button
                          key={a.id}
                          type="button"
                          onClick={() => set("areaIds", on ? s.areaIds.filter((x) => x !== a.id) : [...s.areaIds, a.id])}
                          aria-pressed={on}
                          className={cn("h-11 rounded-full border px-4 text-sm", on ? "border-brand bg-brand-soft text-brand" : "border-border bg-surface text-text")}
                        >
                          {a.name}
                        </button>
                      );
                    })}
                  </div>
                </Field>
              ) : null}
              <Field label="Introduction" hint="Appears at the top of the document" htmlFor="intro">
                <Textarea id="intro" value={s.intro} maxLength={4000} onChange={(e) => set("intro", e.target.value)} />
              </Field>
              <Field label="Closing notes" htmlFor="notes">
                <Textarea id="notes" value={s.notes} maxLength={8000} onChange={(e) => set("notes", e.target.value)} />
              </Field>
              <Toggle label="Show trace references" hint="Print what each item is based on (voice note quote, measurement…)" checked={s.showTraceRefs} onChange={(v) => set("showTraceRefs", v)} />
            </div>
          ) : null}

          <FormError message={error} />
          <Button size="lg" className="w-full sm:w-auto" onClick={submit} disabled={pending || (s.kind === "change_order" && !s.changeOrderId)}>
            {pending ? <Loader2 className="size-4 animate-spin" /> : <FileText className="size-4" />} Generate draft
          </Button>
          <p className="text-xs text-muted">Creates revision 1 as a draft from the current project data. You review and approve it before sharing.</p>
        </div>
      ) : null}
    </div>
  );
}

function Toggle({ label, hint, checked, onChange, disabled }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <div className={cn("flex min-h-14 items-center justify-between gap-3 rounded-xl border border-border bg-surface px-3.5 py-2.5", disabled && "opacity-70")}>
      <span className="min-w-0">
        <span className="block text-[15px] font-medium">{label}</span>
        {hint ? <span className="block text-[13px] text-muted">{hint}</span> : null}
      </span>
      <Switch label={label} checked={checked} disabled={disabled} onChange={onChange} />
    </div>
  );
}
