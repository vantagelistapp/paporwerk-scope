"use client";

/**
 * Shared building blocks for the capture flow (hub, Dictate Work, measurements):
 * current-area state, the queued/direct upload path, the camera trigger, area chips and
 * the compact walkthrough selector.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Check, CheckCircle2, Flag, Loader2, MapPin, PenLine, Plus, X } from "lucide-react";
import { buttonClass } from "@/components/ui/button";
import { Input } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { queueAndSend, type SendOutcome } from "@/lib/offline/queue";
import { newClientId, uploadPhoto } from "@/components/photos/upload-client";
import { addCaptureAreaAction, completeWalkthroughAction, startWalkthroughAction } from "@/app/app/projects/[id]/capture/actions";

export const AUDIO_ENDPOINT = "/api/uploads/audio";
export const TEXT_ENDPOINT = "/api/capture/text";

export interface AreaOpt {
  id: string;
  name: string;
}
export interface WalkthroughOpt {
  id: string;
  title: string;
  status: string;
}
export type Notice = { tone: "ok" | "warn" | "err"; text: string; action?: { href: string; label: string; testId?: string } };

export function vibrate(p: number | number[]) {
  try {
    navigator.vibrate?.(p);
  } catch {
    /* unsupported */
  }
}

/** URL of a capture sub-screen that keeps the current walkthrough. */
export function captureHref(projectId: string, sub: "" | "dictate" | "measure", walkthroughId: string | null) {
  const path = `/app/projects/${projectId}/capture${sub ? `/${sub}` : ""}`;
  return walkthroughId ? `${path}?walkthrough=${encodeURIComponent(walkthroughId)}` : path;
}

/* ─────────── current area (shared by hub + dictate via localStorage) ─────────── */
export function useCaptureArea(projectId: string, initialAreas: AreaOpt[]) {
  const [added, setAdded] = useState<AreaOpt[]>([]);
  const areas = useMemo(() => {
    const ids = new Set(initialAreas.map((a) => a.id));
    return [...initialAreas, ...added.filter((a) => !ids.has(a.id))];
  }, [initialAreas, added]);
  const key = `scope:capture:area:${projectId}`;
  const [areaId, setAreaIdState] = useState<string | null>(null);
  useEffect(() => {
    try {
      const saved = localStorage.getItem(key);
      // eslint-disable-next-line react-hooks/set-state-in-effect
      if (saved && initialAreas.some((a) => a.id === saved)) setAreaIdState(saved);
    } catch {
      /* ignore */
    }
    // Only on first mount for this project.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const setAreaId = useCallback(
    (id: string | null) => {
      setAreaIdState(id);
      try {
        if (id) localStorage.setItem(key, id);
        else localStorage.removeItem(key);
      } catch {
        /* ignore */
      }
    },
    [key],
  );
  const addArea = useCallback((a: AreaOpt) => setAdded((cur) => [...cur, a]), []);
  return { areas, areaId, setAreaId, addArea };
}

/* ─────────── upload path: offline queue first, direct POST as fallback ─────────── */
export function useCaptureSubmit(projectId: string, walkthroughId: string | null) {
  return useCallback(
    async (kind: "audio" | "note", fields: Record<string, string>, blob?: Blob, filename?: string): Promise<SendOutcome> => {
      const id = newClientId();
      const all: Record<string, string> = { ...fields, clientId: id, projectId };
      if (walkthroughId) all.walkthroughId = walkthroughId;
      const endpoint = kind === "audio" ? AUDIO_ENDPOINT : TEXT_ENDPOINT;
      return queueAndSend({ id, kind, endpoint, fields: all, blob: blob ?? null, filename });
    },
    [projectId, walkthroughId],
  );
}

/* ─────────── camera trigger (same upload path as PhotoCaptureButton) ─────────── */
export function useCameraUpload(opts: { projectId: string; areaId: string | null; walkthroughId: string | null; onNotice: (n: Notice) => void; onUploaded?: () => void }) {
  const { projectId, areaId, walkthroughId, onNotice, onUploaded } = opts;
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(0);
  const handle = useCallback(
    async (list: FileList | null) => {
      const files = Array.from(list ?? []).filter((f) => f.size > 0);
      if (!files.length) return;
      setBusy((n) => n + files.length);
      let ok = 0;
      let lastId: string | null = null;
      let queued = 0;
      let lastErr: string | null = null;
      for (const f of files) {
        const r = await uploadPhoto(f, { projectId, areaId, walkthroughId }, () => undefined);
        if (r.status === "uploaded") {
          ok++;
          lastId = r.photo.id;
        }
        else if (r.status === "queued") queued++;
        else lastErr = r.error;
        setBusy((n) => n - 1);
      }
      if (ok) onUploaded?.();
      if (lastErr) onNotice({ tone: "err", text: lastErr });
      else if (queued) onNotice({ tone: "warn", text: `${queued} photo${queued === 1 ? "" : "s"} saved on this device — will upload when back online.` });
      else
        onNotice({
          tone: "ok",
          text: `${ok} photo${ok === 1 ? "" : "s"} added`,
          // Straight into markup for the (last) photo just taken.
          action: lastId ? { href: `/app/projects/${projectId}/photos/${lastId}/annotate?from=capture`, label: "Mark up", testId: "capture-markup" } : undefined,
        });
    },
    [projectId, areaId, walkthroughId, onNotice, onUploaded],
  );
  const input = (
    <input
      ref={inputRef}
      type="file"
      accept="image/*"
      capture="environment"
      multiple
      className="sr-only"
      tabIndex={-1}
      aria-hidden
      onChange={(e) => {
        void handle(e.currentTarget.files);
        e.currentTarget.value = "";
      }}
    />
  );
  return { open: () => inputRef.current?.click(), input, uploading: busy > 0 };
}

/* ─────────── area chips ─────────── */
export function AreaChips({ projectId, areas, areaId, onSelect, onAdded, canEdit, disabled }: {
  projectId: string;
  areas: AreaOpt[];
  areaId: string | null;
  onSelect: (id: string | null) => void;
  onAdded: (a: AreaOpt) => void;
  canEdit: boolean;
  disabled?: boolean;
}) {
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [pending, start] = useTransition();
  const [err, setErr] = useState<string | null>(null);
  const add = () => {
    const n = name.trim();
    if (!n) return;
    start(async () => {
      setErr(null);
      const r = await addCaptureAreaAction(projectId, n);
      if (!r.ok) {
        setErr(r.error);
        return;
      }
      onAdded(r.data);
      onSelect(r.data.id);
      setName("");
      setAdding(false);
    });
  };
  return (
    <div>
      <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:px-0" role="radiogroup" aria-label="Current area">
        <Chip active={areaId === null} onClick={() => onSelect(null)} disabled={disabled}>
          No specific area
        </Chip>
        {areas.map((a) => (
          <Chip key={a.id} active={areaId === a.id} onClick={() => onSelect(a.id)} disabled={disabled}>
            <MapPin className="size-3.5" /> {a.name}
          </Chip>
        ))}
        {canEdit ? (
          adding ? (
            <form
              className="flex shrink-0 items-center gap-1"
              onSubmit={(e) => {
                e.preventDefault();
                add();
              }}
            >
              <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Kitchen" maxLength={120} className="h-11 w-40" aria-label="New area name" />
              <button type="submit" disabled={pending || !name.trim()} aria-label="Add area" className="inline-flex size-11 items-center justify-center rounded-xl bg-brand text-brand-fg disabled:opacity-50">
                {pending ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />}
              </button>
              <button type="button" aria-label="Cancel" onClick={() => setAdding(false)} className="inline-flex size-11 items-center justify-center rounded-xl text-muted hover:bg-surface-2">
                <X className="size-4" />
              </button>
            </form>
          ) : (
            <Chip onClick={() => setAdding(true)} dashed>
              <Plus className="size-4" /> Area
            </Chip>
          )
        ) : null}
      </div>
      {err ? <p className="mt-1 text-sm text-danger">{err}</p> : null}
    </div>
  );
}

function Chip({ active, dashed, disabled, onClick, children }: { active?: boolean; dashed?: boolean; disabled?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      role={dashed ? undefined : "radio"}
      aria-checked={dashed ? undefined : !!active}
      onClick={onClick}
      disabled={disabled}
      className={cn(
        "inline-flex h-10 shrink-0 items-center gap-1.5 rounded-full border px-3.5 text-sm font-medium whitespace-nowrap transition-colors disabled:opacity-60",
        active ? "border-brand bg-brand-soft text-brand" : dashed ? "border-dashed border-border-strong text-muted hover:text-text" : "border-border bg-surface text-text hover:bg-surface-2",
      )}
    >
      {children}
    </button>
  );
}

/* ─────────── compact walkthrough selector ─────────── */
export function WalkthroughSelect({ projectId, walkthroughs, walkthroughId, required, canEdit, base = "", onError }: {
  projectId: string;
  walkthroughs: WalkthroughOpt[];
  walkthroughId: string | null;
  required: boolean;
  canEdit: boolean;
  /** Sub-screen to stay on when switching ("" = hub). */
  base?: "" | "dictate" | "measure";
  onError: (msg: string) => void;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  if (!walkthroughs.length && !required) return null;
  const current = walkthroughs.find((w) => w.id === walkthroughId) ?? null;
  const go = (v: string) => router.push(captureHref(projectId, base, v));
  return (
    <div className="flex items-center gap-2">
      <label className="sr-only" htmlFor="walkthrough">
        Walkthrough
      </label>
      <select
        id="walkthrough"
        value={walkthroughId ?? "none"}
        onChange={(e) => go(e.target.value)}
        className="h-10 min-w-0 flex-1 truncate rounded-xl border border-border bg-surface px-3 text-[15px] text-text"
      >
        {!required || !walkthroughId ? <option value="none">All captures (no walkthrough)</option> : null}
        {walkthroughs.map((w) => (
          <option key={w.id} value={w.id}>
            {w.title}
            {w.status === "completed" ? " (finished)" : ""}
          </option>
        ))}
      </select>
      {canEdit ? (
        <>
          <button
            type="button"
            disabled={pending}
            onClick={() =>
              start(async () => {
                const r = await startWalkthroughAction(projectId);
                if (r.ok) go(r.data.id);
                else onError(r.error);
              })
            }
            className="inline-flex h-10 shrink-0 items-center gap-1 rounded-xl border border-border bg-surface px-3 text-sm font-medium text-text hover:bg-surface-2 disabled:opacity-50"
          >
            <Plus className="size-4" /> New
          </button>
          {current && current.status !== "completed" ? (
            <button
              type="button"
              disabled={pending}
              onClick={() =>
                start(async () => {
                  const r = await completeWalkthroughAction(projectId, current.id);
                  if (!r.ok) onError(r.error);
                  router.refresh();
                })
              }
              className="inline-flex h-10 shrink-0 items-center gap-1 rounded-xl px-2.5 text-sm font-medium text-muted hover:bg-surface-2 hover:text-text disabled:opacity-50"
            >
              <Flag className="size-4" /> Finish
            </button>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

export function NoticeBar({ notice }: { notice: Notice | null }) {
  if (!notice) return null;
  if (notice.action) {
    // A follow-up action (e.g. "Mark up" the photo just taken) floats above the fold, where the
    // person's thumb is, instead of appearing far down the capture screen.
    return (
      <div role="status" className="fixed inset-x-3 bottom-[calc(var(--nav-offset)+0.5rem)] z-40 mx-auto max-w-md lg:right-8 lg:left-auto lg:mx-0 lg:w-96">
        <div className="flex items-center gap-3 rounded-2xl border border-border bg-surface py-2 pr-2 pl-4 shadow-pop">
          <CheckCircle2 className="size-5 shrink-0 text-success" aria-hidden />
          <span className="min-w-0 flex-1 text-sm font-medium text-text">{notice.text}</span>
          <Link href={notice.action.href} data-testid={notice.action.testId} className={buttonClass("primary", "md", "shrink-0")}>
            <PenLine className="size-4" /> {notice.action.label}
          </Link>
        </div>
      </div>
    );
  }
  return (
    <div
      role="status"
      className={cn(
        "rounded-xl px-4 py-3 text-sm font-medium",
        notice.tone === "ok" ? "bg-success-soft text-success" : notice.tone === "warn" ? "bg-warning-soft text-warning" : "bg-danger-soft text-danger",
      )}
    >
      {notice.text}
    </div>
  );
}

/** Auto-dismissing notice state. */
export function useNotice() {
  const [notice, setNotice] = useState<Notice | null>(null);
  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(null), notice.tone === "ok" && !notice.action ? 5000 : 12000);
    return () => window.clearTimeout(t);
  }, [notice]);
  return [notice, setNotice] as const;
}
