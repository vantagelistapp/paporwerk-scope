"use client";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangle, Camera, Check, CheckCheck, FileText, Loader2, Mic, NotebookPen, Pencil, Sparkles, X } from "lucide-react";
import { Badge, Button, FormError, Select } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import type { ActionResult } from "@/server/action";
import type { ReviewFlag } from "@/lib/contracts/trace";
import { FLAG_LABELS, formatQty } from "./types";

type R<T> = Promise<ActionResult<T>>;

export interface DraftRunClient {
  id: string;
  status: string;
  progress: { step: number; total: number; label: string } | null;
  engine: string | null;
  fallbackReason: string | null;
  summary: { sources: number; items: number; highConfidence: number; fieldChecks: number; dropped: number; kept: number; unchanged?: number; clarifications: string[] } | null;
  error: string | null;
  costMicros: number;
}
export interface DraftSuggestionClient {
  id: string;
  proposedAction: string;
  locationLabel: string | null;
  quantity: string | null;
  unit: string | null;
  origin: string;
  confidence: number | null;
  flags: ReviewFlag[];
  high: boolean;
  evidence: { kind: string; quote: string } | null;
}
export interface DraftPreviewClient {
  counts: Record<string, number>;
  estimateMicros: number;
  photosToDescribe: number;
  status: { mode: "ai" | "rules"; notice: string };
}
export interface DraftPanelActions {
  preview: (input: { walkthroughId: string | null; includePhotos: boolean }) => R<DraftPreviewClient>;
  start: (input: { walkthroughId: string | null; includePhotos: boolean }) => R<DraftRunClient>;
  status: (runId: string) => R<DraftRunClient>;
  accept: (input: { ids: string[] } | { highConfidence: true }) => R<number>;
  reject: (id: string) => R<null>;
}

export const usd = (micros: number) => (micros > 0 && micros < 10_000 ? "under $0.01" : `$${(micros / 1_000_000).toFixed(2)}`);

const EVIDENCE: Record<string, { label: string; Icon: typeof Mic }> = {
  voice_note: { label: "Your voice note", Icon: Mic },
  typed_note: { label: "Your typed note", Icon: NotebookPen },
  project_notes: { label: "Project notes", Icon: FileText },
  photo_caption: { label: "Your photo caption", Icon: Camera },
  photo_description: { label: "Photo description", Icon: Camera },
};

function sourceSummary(c: Record<string, number>) {
  const parts = [
    [c.voice_note, "voice note"],
    [c.typed_note, "typed note"],
    [c.project_notes, "project notes", true],
    [(c.photo_caption ?? 0) + (c.photo_description ?? 0), "photo note"],
  ] as const;
  return parts.filter(([n]) => n > 0).map(([n, l, noPlural]) => (noPlural ? l : `${n} ${l}${n === 1 ? "" : "s"}`)).join(" · ");
}

export function DraftPanel({
  status, walkthroughs, visionAvailable, initialRun, suggestions, canEdit, actions, projectId,
}: {
  projectId: string;
  status: { mode: "ai" | "rules"; notice: string };
  walkthroughs: { id: string; title: string }[];
  visionAvailable: boolean;
  initialRun: DraftRunClient | null;
  suggestions: DraftSuggestionClient[];
  canEdit: boolean;
  actions: DraftPanelActions;
}) {
  const router = useRouter();
  const [walkthroughId, setWalkthroughId] = useState<string | null>(null);
  const [includePhotos, setIncludePhotos] = useState(false);
  const [preview, setPreview] = useState<DraftPreviewClient | null>(null);
  const [run, setRun] = useState<DraftRunClient | null>(initialRun);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const polling = useRef(false);
  const active = run && (run.status === "queued" || run.status === "running");

  const { preview: previewAction, status: statusAction } = actions;
  useEffect(() => {
    if (!canEdit) return;
    let live = true;
    previewAction({ walkthroughId, includePhotos }).then((r) => live && r.ok && setPreview(r.data));
    return () => {
      live = false;
    };
  }, [walkthroughId, includePhotos, canEdit, previewAction]);

  const poll = useCallback(
    async (id: string) => {
      if (polling.current) return;
      polling.current = true;
      try {
        for (let i = 0; i < 400; i++) {
          await new Promise((res) => setTimeout(res, 1200));
          const r = await statusAction(id);
          if (!r.ok) {
            setError(r.error);
            return;
          }
          setRun(r.data);
          if (r.data.status === "done" || r.data.status === "failed") {
            router.refresh();
            return;
          }
        }
      } finally {
        polling.current = false;
      }
    },
    [statusAction, router],
  );
  useEffect(() => {
    if (initialRun && (initialRun.status === "queued" || initialRun.status === "running")) void poll(initialRun.id);
  }, [initialRun, poll]);

  const mode = preview?.status.mode ?? status.mode;
  const notice = preview?.status.notice ?? status.notice;
  const nothing = preview && !Object.values(preview.counts).some((n) => n > 0) && !preview.photosToDescribe;
  const high = suggestions.filter((s) => s.high);

  const onDraft = () => {
    setError(null);
    start(async () => {
      const r = await actions.start({ walkthroughId, includePhotos });
      if (!r.ok) return setError(r.error);
      setRun(r.data);
      void poll(r.data.id);
    });
  };
  const act = (fn: () => R<unknown>) => {
    setError(null);
    start(async () => {
      const r = await fn();
      if (!r.ok) setError(r.error);
      else router.refresh();
    });
  };

  return (
    <section aria-labelledby="draft-scope-title" className="rounded-2xl border border-border bg-surface shadow-card">
      <div className="flex items-start gap-3 px-4 pt-4 sm:px-5 sm:pt-5">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand"><Sparkles className="size-5" /></span>
        <div className="min-w-0 flex-1">
          <h2 id="draft-scope-title" className="text-base font-semibold text-text">Draft scope from your notes</h2>
          <p className="mt-0.5 flex flex-wrap items-center gap-2 text-sm text-muted" data-testid="draft-engine-notice">
            <Badge tone={mode === "ai" ? "brand" : "neutral"}>{mode === "ai" ? "AI on" : "Built-in"}</Badge>
            {notice}
          </p>
        </div>
      </div>

      <div className="space-y-3 p-4 sm:p-5">
        {canEdit && (
          <>
            <div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
              <label className="block text-sm">
                <span className="mb-1 block font-medium text-text">Draft from</span>
                <Select value={walkthroughId ?? ""} onChange={(e) => setWalkthroughId(e.target.value || null)} disabled={!!active} aria-label="Draft from">
                  <option value="">Whole project</option>
                  {walkthroughs.map((w) => <option key={w.id} value={w.id}>{w.title}</option>)}
                </Select>
              </label>
              <Button onClick={onDraft} disabled={pending || !!active || !!nothing} size="lg" className="w-full sm:w-auto" data-testid="draft-scope-button">
                {active ? <Loader2 className="size-5 animate-spin" /> : <Sparkles className="size-5" />} {mode === "ai" ? "Draft scope with AI" : "Draft scope"}
              </Button>
            </div>
            {visionAvailable && (
              <label className="flex min-h-11 items-center gap-3 text-sm text-text">
                <input type="checkbox" className="size-5 accent-[var(--color-brand)]" checked={includePhotos} onChange={(e) => setIncludePhotos(e.target.checked)} disabled={!!active} />
                Also describe photos that have no caption (AI vision, results stay unconfirmed)
              </label>
            )}
            {preview && (
              <p className="text-sm text-muted" data-testid="draft-preview">
                {nothing ? "Nothing to draft from yet — add a voice note, typed note, project notes or a photo caption." : `Uses ${sourceSummary(preview.counts)}${preview.photosToDescribe ? ` + ${preview.photosToDescribe} photo${preview.photosToDescribe === 1 ? "" : "s"} to describe` : ""}.`}
                {mode === "ai" && !nothing && <> Estimated cost: <span className="tabular font-medium text-text">{usd(preview.estimateMicros)}</span> (upper bound, counts toward your monthly AI cap).</>}
                {mode === "rules" && !nothing && " Free — no AI cost."}
              </p>
            )}
          </>
        )}

        {run && active && (
          <div role="status" aria-live="polite" className="rounded-xl border border-border bg-surface-2 px-4 py-3" data-testid="draft-progress">
            <div className="flex items-center gap-2 text-sm font-medium text-text">
              <Loader2 className="size-4 animate-spin text-brand" /> {run.progress?.label ?? "Starting"}
            </div>
            <div className="mt-2 h-2 overflow-hidden rounded-full bg-surface-3">
              <div className="h-full rounded-full bg-brand transition-[width] duration-500" style={{ width: `${Math.max(8, Math.round(((run.progress?.step ?? 0) / (run.progress?.total ?? 4)) * 100))}%` }} />
            </div>
            <p className="mt-2 text-xs text-muted">You can leave this screen — drafting continues and suggestions appear here.</p>
          </div>
        )}
        {run?.status === "done" && run.summary && (
          <p role="status" className="rounded-xl border border-success/30 bg-success-soft px-4 py-3 text-sm text-success" data-testid="draft-done">
            Drafted {run.summary.items} suggestion{run.summary.items === 1 ? "" : "s"} from {run.summary.sources} source{run.summary.sources === 1 ? "" : "s"}
            {run.engine && !run.engine.startsWith("rules") ? ` with AI (${usd(run.costMicros)})` : " with the built-in engine"}
            {run.summary.kept ? ` · kept ${run.summary.kept} you already reviewed` : ""}
            {run.summary.unchanged ? ` · ${run.summary.unchanged} already in your scope` : ""}
            {run.summary.dropped ? ` · ${run.summary.dropped} AI suggestion${run.summary.dropped === 1 ? "" : "s"} discarded (not found in your notes)` : ""}.
          </p>
        )}
        {run?.fallbackReason && run.status !== "failed" && (
          <p className="flex gap-2 rounded-xl border border-warning/30 bg-warning-soft px-4 py-3 text-sm text-warning"><AlertTriangle className="mt-0.5 size-4 shrink-0" />{run.fallbackReason}</p>
        )}
        {run?.status === "failed" && <FormError message={run.error ?? "Drafting failed."} />}
        <FormError message={error} />

        {suggestions.length > 0 && (
          <div className="space-y-3 pt-1" data-testid="draft-suggestions">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-text">{suggestions.length} suggestion{suggestions.length === 1 ? "" : "s"} to review</h3>
              {canEdit && high.length > 0 && (
                <Button variant="secondary" onClick={() => act(() => actions.accept({ highConfidence: true }))} disabled={pending} data-testid="accept-high">
                  <CheckCheck className="size-4" /> Accept {high.length} high-confidence
                </Button>
              )}
            </div>
            <p className="text-xs text-muted">Nothing is added to your scope until you accept it. Wording in bold is a suggestion; the quote below it is what you actually said or wrote.</p>
            <ul className="space-y-2.5">
              {suggestions.map((s) => {
                const ev = s.evidence ? (EVIDENCE[s.evidence.kind] ?? EVIDENCE.typed_note) : null;
                const conf = s.confidence ?? 0;
                return (
                  <li key={s.id} className="rounded-xl border border-border bg-surface-2/60 p-3" data-testid="draft-suggestion">
                    <div className="flex items-start gap-2">
                      <div className="min-w-0 flex-1">
                        <p className="font-semibold text-text">{s.proposedAction}</p>
                        <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
                          <span>{s.locationLabel ?? "No location"}</span>
                          {s.quantity && <span className="tabular">· {formatQty(s.quantity, s.unit)}</span>}
                          <Badge tone={s.high ? "success" : s.flags.length ? "warning" : conf >= 0.6 ? "info" : "warning"}>
                            {s.high ? "High confidence" : s.flags.length ? "Check details" : conf >= 0.6 ? "Medium confidence" : "Low confidence"} · {Math.round(conf * 100)}%
                          </Badge>
                          <Badge tone={s.origin === "ai" ? "brand" : "neutral"}>{s.origin === "ai" ? "AI suggestion" : "Built-in"}</Badge>
                        </p>
                      </div>
                    </div>
                    {s.flags.length > 0 && (
                      <ul className="mt-2 flex flex-wrap gap-1.5">
                        {s.flags.map((f) => (
                          <li key={f.code}><Badge tone={f.code === "safety_or_specialist" || f.code === "field_check" ? "warning" : "neutral"}>{FLAG_LABELS[f.code] ?? f.code}</Badge></li>
                        ))}
                      </ul>
                    )}
                    {ev && s.evidence?.quote && (
                      <figure className="mt-2 rounded-lg border-l-4 border-brand bg-surface px-3 py-2">
                        <blockquote className="text-sm text-text">“{s.evidence.quote}”</blockquote>
                        <figcaption className="mt-0.5 flex items-center gap-1 text-xs text-muted"><ev.Icon className="size-3.5" />{ev.label}{s.evidence.kind === "photo_description" ? " (AI)" : ""}</figcaption>
                      </figure>
                    )}
                    {canEdit && (
                      <div className="mt-2 grid grid-cols-3 gap-2">
                        <Button size="md" onClick={() => act(() => actions.accept({ ids: [s.id] }))} disabled={pending} aria-label={`Accept ${s.proposedAction}`}><Check className="size-4" /> Accept</Button>
                        <Link href={`/app/projects/${projectId}/scope/${s.id}`} className={cn("inline-flex h-11 items-center justify-center gap-2 rounded-xl border border-border bg-surface-2 text-[15px] font-medium text-text hover:bg-surface-3")}><Pencil className="size-4" /> Edit</Link>
                        <Button variant="ghost" onClick={() => act(() => actions.reject(s.id))} disabled={pending} aria-label={`Reject ${s.proposedAction}`}><X className="size-4" /> Reject</Button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}
