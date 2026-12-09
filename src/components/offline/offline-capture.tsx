"use client";

/**
 * Offline capture shell (/offline/capture). Precached by the service worker and served for capture
 * navigations when there's no network. The HTML is static and contains no user data: who is signed
 * in and their recent projects come from IndexedDB (written by the app while online, cleared on
 * logout). Every capture goes into the durable upload queue and syncs automatically.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Calculator, Camera, ChevronRight, CloudOff, FolderOpen, Keyboard, Loader2, MapPin, Mic, Square, Wifi } from "lucide-react";
import { Button, Textarea } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { Logo } from "@/components/brand/logo";
import { MeasureSheet } from "@/components/pricing/measure-sheet";
import { maybeDownscale, newClientId, PHOTO_UPLOAD_ENDPOINT } from "@/components/photos/upload-client";
import { useDraft } from "@/components/capture/drafts";
import { useRecorder, micPrecheck, type RecordedChunk } from "@/components/capture/use-recorder";
import { SyncPill } from "@/components/capture/sync-pill";
import { ensureIdentityFresh, getIdentity, getRecentProjects, onDeviceDataChange, type DeviceIdentity, type OfflineProject } from "@/lib/offline/device-data";
import { queueAndSend, useUploadQueue, type SendOutcome, type UploadResult } from "@/lib/offline/queue";
import { submitMeasurement } from "./measure-queue";
import { QueuedItemsList, queuedDetail, type SyncedEntry } from "./queued-items";

const TEXT_ENDPOINT = "/api/capture/text";
const AUDIO_ENDPOINT = "/api/uploads/audio";
const LAST_PROJECT_KEY = "scope:offline:project";
type Notice = { tone: "ok" | "warn" | "err"; text: string };

function readLS(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function writeLS(key: string, v: string | null) {
  try {
    if (v) localStorage.setItem(key, v);
    else localStorage.removeItem(key);
  } catch {
    /* storage unavailable */
  }
}

function outcomeNotice(what: string, out: SendOutcome): Notice {
  if (out.state === "sent") return { tone: "ok", text: `${what} synced` };
  if (out.state === "queued") return { tone: "ok", text: `${what} saved on this device — it will sync automatically.` };
  return { tone: "err", text: out.error };
}

export function OfflineCaptureShell() {
  const [identity, setIdentity] = useState<DeviceIdentity | null | undefined>(undefined);
  const [projects, setProjects] = useState<OfflineProject[]>([]);
  const [projectId, setProjectIdState] = useState<string | null>(null);
  const [areaId, setAreaIdState] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [synced, setSynced] = useState<SyncedEntry[]>([]);
  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(null), notice.tone === "err" ? 9000 : 5000);
    return () => window.clearTimeout(t);
  }, [notice]);

  /* device data (identity + recent projects) */
  useEffect(() => {
    let alive = true;
    const load = async () => {
      const [i, p] = await Promise.all([getIdentity(), getRecentProjects()]);
      if (!alive) return;
      setIdentity(i);
      setProjects(p);
      const wanted = new URLSearchParams(location.search).get("project") ?? readLS(LAST_PROJECT_KEY);
      // A project of a previous account (identity switched) is never kept selected.
      setProjectIdState((cur) => (cur && p.some((x) => x.id === cur) ? cur : wanted && p.some((x) => x.id === wanted) ? wanted : null));
    };
    // When online, confirm who is signed in first: if another account signed in since this device
    // last synced, its identity replaces the stored one and the previous account's projects are
    // dropped before anything is shown. Offline, the stored identity is used.
    void ensureIdentityFresh({ timeoutMs: 4000 }).then(load);
    const off = onDeviceDataChange(() => void load());
    return () => {
      alive = false;
      off();
    };
  }, []);

  const project = projects.find((p) => p.id === projectId) ?? null;
  const setProjectId = (id: string | null) => {
    setProjectIdState(id);
    writeLS(LAST_PROJECT_KEY, id);
    setAreaIdState(id ? readLS(`scope:capture:area:${id}`) : null);
    setNotice(null);
  };
  useEffect(() => {
    // Restore the area chosen for this project (shared with the online capture screens).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (projectId) setAreaIdState(readLS(`scope:capture:area:${projectId}`));
  }, [projectId]);
  const area = project?.areas.find((a) => a.id === areaId) ? areaId : null;
  const setAreaId = (id: string | null) => {
    setAreaIdState(id);
    if (projectId) writeLS(`scope:capture:area:${projectId}`, id);
  };

  /* queue */
  const onResult = useCallback((r: UploadResult) => {
    setSynced((cur) => [{ id: r.id, kind: r.kind, detail: queuedDetail({ kind: r.kind, fields: r.fields, size: 0 }) }, ...cur].slice(0, 20));
  }, []);
  const queue = useUploadQueue({ onResult });
  const mine = useMemo(() => queue.items.filter((i) => !i.held), [queue.items]);
  const here = useMemo(() => mine.filter((i) => i.fields.projectId === projectId), [mine, projectId]);
  const elsewhere = mine.length - here.length;
  const projectName = (id: string | undefined) => projects.find((p) => p.id === id)?.name ?? "another project";

  const walkthroughId = project?.walkthroughId ?? null;
  const base = (id: string): Record<string, string> => {
    const f: Record<string, string> = { projectId: projectId ?? "", clientId: id };
    if (area) f.areaId = area;
    if (walkthroughId) f.walkthroughId = walkthroughId;
    return f;
  };

  /* photos */
  const photoRef = useRef<HTMLInputElement>(null);
  const [photoBusy, setPhotoBusy] = useState(false);
  const onPhotos = async (list: FileList | null) => {
    const files = Array.from(list ?? []).filter((f) => f.size > 0);
    if (!files.length || !projectId) return;
    setPhotoBusy(true);
    let last: SendOutcome | null = null;
    for (const f of files) {
      const id = newClientId();
      const { blob, filename } = await maybeDownscale(f);
      last = await queueAndSend({ id, kind: "photo", endpoint: PHOTO_UPLOAD_ENDPOINT, fields: base(id), blob, filename });
      if (last.state === "rejected") break;
    }
    setPhotoBusy(false);
    if (last) setNotice(outcomeNotice(files.length === 1 ? "Photo" : `${files.length} photos`, last));
  };

  /* typed note */
  const [noteOpen, setNoteOpen] = useState(false);
  const [note, setNote, clearNote] = useDraft(`note:${projectId ?? "offline"}`);
  const saveNote = async () => {
    const text = note.trim();
    if (!text || !projectId) return;
    const id = newClientId();
    const out = await queueAndSend({ id, kind: "note", endpoint: TEXT_ENDPOINT, fields: { ...base(id), text } });
    setNotice(outcomeNotice("Note", out));
    if (out.state !== "rejected") {
      clearNote();
      setNoteOpen(false);
    }
  };

  /* voice (MediaRecorder; no live transcription offline) */
  const recordProject = useRef<{ projectId: string; areaId: string | null; walkthroughId: string | null } | null>(null);
  const onChunk = useCallback(async (c: RecordedChunk) => {
    const ctx = recordProject.current;
    if (!ctx) return;
    const id = newClientId();
    const fields: Record<string, string> = { projectId: ctx.projectId, clientId: id, mode: "continuous", durationMs: String(Math.round(c.durationMs)), recordedAt: c.startedAt.toISOString() };
    if (ctx.areaId) fields.areaId = ctx.areaId;
    if (ctx.walkthroughId) fields.walkthroughId = ctx.walkthroughId;
    const stamp = c.startedAt.toISOString().replace(/[:.]/g, "-");
    const out = await queueAndSend({ id, kind: "audio", endpoint: AUDIO_ENDPOINT, fields, blob: c.blob, filename: `offline-${stamp}.${c.extension}` });
    setNotice(outcomeNotice("Voice note", out));
  }, []);
  const rec = useRecorder((c) => void onChunk(c));
  const recording = rec.state === "recording";
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!recording) return;
    const t = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(t);
  }, [recording]);
  const toggleRecord = async () => {
    if (recording) {
      rec.stop();
      return;
    }
    const pre = micPrecheck();
    if (pre) {
      setNotice({ tone: "err", text: pre.message });
      return;
    }
    if (!projectId) return;
    recordProject.current = { projectId, areaId: area, walkthroughId: project?.walkthroughId ?? null };
    await rec.start();
  };
  const elapsed = recording && rec.startedAt ? Math.max(0, Math.floor((now - rec.startedAt) / 1000)) : 0;

  /* measurement */
  const [measureOpen, setMeasureOpen] = useState(false);
  const [measureKey, setMeasureKey] = useState(0);

  const ready = identity !== undefined;
  const canCapture = !!identity?.canCapture && !!project;

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col px-4 pt-[max(0.75rem,env(safe-area-inset-top))] pb-[max(2rem,env(safe-area-inset-bottom))]">
      <header className="flex h-14 items-center justify-between">
        <Logo compact />
        <span className={cn("inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-xs font-medium", queue.online ? "bg-success-soft text-success" : "bg-surface-2 text-muted")}>
          {queue.online ? <Wifi className="size-3.5" /> : <CloudOff className="size-3.5" />}
          {queue.online ? "Online" : "Offline"}
        </span>
      </header>

      <div className="mt-2 space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">Offline capture</h1>
        <p className="text-[15px] text-muted">Photos, voice notes, typed notes and measurements are saved on this device and sync automatically when you have signal.</p>
      </div>

      <SyncPill
        className="mt-4 justify-start"
        pending={queue.pending}
        rejected={queue.rejected}
        held={queue.held}
        ready={queue.ready}
        online={queue.online}
        flushing={queue.flushing}
        onFlush={() => void queue.flush()}
        onShowRejected={() => document.getElementById("queued-items")?.scrollIntoView({ behavior: "smooth" })}
      />

      <div className="mt-5 flex-1 space-y-5">
        {!ready ? (
          <div className="flex items-center gap-2 text-sm text-muted">
            <Loader2 className="size-4 animate-spin" /> Loading this device’s projects…
          </div>
        ) : !identity ? (
          <Panel title="Sign in once while you have signal">
            Offline capture uses the projects you opened recently on this device. Sign in and open the app while connected, then it works here without signal.
            {queue.online ? (
              <a href="/login" className="mt-3 inline-flex h-12 items-center justify-center rounded-xl bg-brand bg-cta px-5 font-semibold text-brand-fg">
                Sign in
              </a>
            ) : null}
          </Panel>
        ) : !identity.canCapture ? (
          <Panel title="View-only access">You have view-only access in this organization, so you can’t add captures. Ask an admin for member access.</Panel>
        ) : !projects.length ? (
          <Panel title="No projects on this device yet">Open the app while connected and your recent projects will be available here offline.</Panel>
        ) : !project ? (
          <section aria-label="Choose a project">
            <h2 className="mb-3 text-sm font-semibold tracking-wide text-muted uppercase">Choose a recent project</h2>
            <ul className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-surface shadow-card">
              {projects.map((p) => (
                <li key={p.id}>
                  <button type="button" onClick={() => setProjectId(p.id)} className="flex min-h-14 w-full items-center gap-3 px-4 py-3 text-left hover:bg-surface-2">
                    <FolderOpen className="size-5 shrink-0 text-brand" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium text-text">{p.name}</span>
                      <span className="block text-xs text-subtle">{p.referenceNumber}</span>
                    </span>
                    <ChevronRight className="size-5 text-muted" />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ) : (
          <>
            <div className="flex items-center gap-3 rounded-2xl border border-border bg-surface px-4 py-3 shadow-card">
              <FolderOpen className="size-5 shrink-0 text-brand" />
              <div className="min-w-0 flex-1">
                <p className="truncate font-semibold text-text" data-testid="offline-project-name">{project.name}</p>
                <p className="text-xs text-subtle">{project.referenceNumber}</p>
              </div>
              <button type="button" onClick={() => setProjectId(null)} disabled={recording} className="inline-flex h-11 items-center gap-1 rounded-xl px-3 text-sm font-medium text-brand hover:bg-surface-2 disabled:opacity-50">
                <ArrowLeft className="size-4" /> Change
              </button>
            </div>

            {project.areas.length ? (
              <div>
                <p className="mb-2 text-xs font-semibold tracking-wide text-muted uppercase">You’re in</p>
                <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 [scrollbar-width:none]" role="radiogroup" aria-label="Current area">
                  <AreaChip active={area === null} onClick={() => setAreaId(null)}>
                    No specific area
                  </AreaChip>
                  {project.areas.map((a) => (
                    <AreaChip key={a.id} active={area === a.id} onClick={() => setAreaId(a.id)}>
                      <MapPin className="size-3.5" /> {a.name}
                    </AreaChip>
                  ))}
                </div>
              </div>
            ) : null}

            <div className="grid grid-cols-2 gap-3">
              <Tile icon={photoBusy ? Loader2 : Camera} spin={photoBusy} title="Take photos" onClick={() => photoRef.current?.click()} disabled={!canCapture} />
              <Tile icon={recording ? Square : Mic} title={recording ? `Stop · ${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, "0")}` : "Record voice"} onClick={() => void toggleRecord()} active={recording} disabled={!canCapture} />
              <Tile icon={Keyboard} title="Type a note" onClick={() => setNoteOpen((v) => !v)} disabled={!canCapture} />
              <Tile
                icon={Calculator}
                title="Measure"
                onClick={() => {
                  setMeasureKey((k) => k + 1);
                  setMeasureOpen(true);
                }}
                disabled={!canCapture}
              />
            </div>
            <input
              ref={photoRef}
              type="file"
              accept="image/*"
              capture="environment"
              multiple
              className="sr-only"
              tabIndex={-1}
              aria-hidden
              data-testid="offline-photo-input"
              onChange={(e) => {
                void onPhotos(e.currentTarget.files);
                e.currentTarget.value = "";
              }}
            />
            <p className="text-xs text-subtle">
              {recording
                ? "Recording… the audio is saved on this device when you stop."
                : "Live speech-to-text needs a connection, so voice notes recorded here are saved as audio only. After they sync, add the text on the project’s Capture screen (or it’s transcribed automatically if server transcription is set up)."}
            </p>
            {rec.error ? <p className="text-sm text-danger">{rec.error.message}</p> : null}

            {noteOpen ? (
              <form
                className="space-y-2 rounded-2xl border border-border bg-surface p-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  void saveNote();
                }}
              >
                <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={4} autoFocus placeholder="e.g. Basement: efflorescence on north wall, about 14 ft; sump pit cover cracked" aria-label="Note" />
                <div className="flex items-center gap-2">
                  <Button type="submit" size="lg" disabled={!note.trim()}>
                    Save note
                  </Button>
                  <Button type="button" variant="ghost" size="lg" onClick={() => setNoteOpen(false)}>
                    Close
                  </Button>
                  <span className="ml-auto text-xs text-subtle">{note ? "Draft kept on this device" : ""}</span>
                </div>
              </form>
            ) : null}
          </>
        )}

        {notice ? (
          <div role="status" className={cn("rounded-xl px-4 py-3 text-sm font-medium", notice.tone === "ok" ? "bg-success-soft text-success" : notice.tone === "warn" ? "bg-warning-soft text-warning" : "bg-danger-soft text-danger")}>
            {notice.text}
          </div>
        ) : null}

        <QueuedItemsList
          items={project ? here : mine}
          synced={synced}
          allowDiscardPending
          title={project ? "This project on this device" : "On this device"}
          onRetry={(id) => void queue.retry(id).then((o) => o && setNotice(outcomeNotice("Capture", o)))}
          onDiscard={(id) => void queue.discard(id)}
        />
        {project && elsewhere > 0 ? (
          <p className="text-sm text-muted">
            + {elsewhere} waiting for {new Set(mine.filter((i) => i.fields.projectId !== projectId).map((i) => projectName(i.fields.projectId))).size > 1 ? "other projects" : projectName(mine.find((i) => i.fields.projectId !== projectId)?.fields.projectId)}
          </p>
        ) : null}
      </div>

      <footer className="mt-8 space-y-2 text-center">
        {queue.online ? (
          <a href={project ? `/app/projects/${project.id}/capture` : "/app"} className="inline-flex h-12 w-full items-center justify-center rounded-xl border border-border bg-surface-2 px-5 font-medium text-text hover:bg-surface-3">
            Open the full app
          </a>
        ) : (
          <p className="text-xs text-subtle">The full app opens again when you’re back online.</p>
        )}
      </footer>

      {project ? (
        <MeasureSheet
          key={measureKey}
          open={measureOpen}
          onClose={() => setMeasureOpen(false)}
          item={null}
          measurements={[]}
          canEdit={canCapture}
          onCreate={async (input) => {
            const out = await submitMeasurement({ projectId: project.id, input, areaId: area });
            if (out.state === "rejected") {
              if (out.queuedId) void queue.discard(out.queuedId);
              return { ok: false, error: out.error };
            }
            setNotice(outcomeNotice("Measurement", out));
            return { ok: true };
          }}
          onApply={async () => ({ ok: false, error: "Applying to a scope item needs a connection." })}
          onDelete={async () => ({ ok: false, error: "Needs a connection." })}
        />
      ) : null}
    </main>
  );
}

function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="rounded-2xl border border-border bg-surface p-4 shadow-card">
      <p className="font-semibold text-text">{title}</p>
      <div className="mt-1 flex flex-col text-[15px] text-muted">{children}</div>
    </div>
  );
}

function AreaChip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={active}
      onClick={onClick}
      className={cn(
        "inline-flex h-11 shrink-0 items-center gap-1.5 rounded-full border px-3.5 text-sm font-medium whitespace-nowrap transition-colors",
        active ? "border-brand bg-brand-soft text-brand" : "border-border bg-surface text-text hover:bg-surface-2",
      )}
    >
      {children}
    </button>
  );
}

function Tile({ icon: Icon, title, onClick, spin, active, disabled }: { icon: typeof Camera; title: string; onClick: () => void; spin?: boolean; active?: boolean; disabled?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={cn(
        "flex min-h-28 flex-col items-start justify-between gap-3 rounded-2xl border p-4 text-left shadow-card transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none active:scale-[0.99] disabled:opacity-50",
        active ? "border-danger/60 bg-danger-soft" : "border-border bg-surface hover:border-brand/50",
      )}
    >
      <Icon className={cn("size-8", active ? "text-danger" : "text-brand", spin && "animate-spin")} strokeWidth={1.75} aria-hidden />
      <span className="text-base font-semibold tracking-tight text-text tabular">{title}</span>
    </button>
  );
}
