"use client";
import { useEffect, useRef, useState } from "react";
import { Check, CloudOff, Loader2 } from "lucide-react";
import { Textarea } from "@/components/ui";
import { saveProjectNotesAction } from "@/app/app/projects/[id]/actions";

type Status = "idle" | "dirty" | "saving" | "saved" | "error";

/** Project notes textarea that autosaves (debounced) while typing and on blur. */
export function ProjectNotesEditor({ projectId, initial, canEdit }: { projectId: string; initial: string; canEdit: boolean }) {
  const [value, setValue] = useState(initial);
  const [status, setStatus] = useState<Status>("idle");
  const [error, setError] = useState<string | null>(null);
  const saved = useRef(initial);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef(initial);

  const flush = async () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const v = latest.current;
    if (v === saved.current) return;
    setStatus("saving");
    const r = await saveProjectNotesAction(projectId, v);
    if (r.ok) {
      saved.current = v;
      setError(null);
      setStatus(latest.current === v ? "saved" : "dirty");
    } else {
      setError(r.error);
      setStatus("error");
    }
  };

  useEffect(() => {
    const onHide = () => { if (latest.current !== saved.current) void flush(); };
    window.addEventListener("pagehide", onHide);
    return () => {
      window.removeEventListener("pagehide", onHide);
      if (timer.current) clearTimeout(timer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- flush reads refs only
  }, []);

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between">
        <label htmlFor="project-notes" className="text-sm font-medium">Project notes</label>
        <span className="inline-flex items-center gap-1 text-xs text-muted" aria-live="polite">
          {status === "saving" ? <><Loader2 className="size-3.5 animate-spin" /> Saving…</>
            : status === "saved" ? <><Check className="size-3.5 text-success" /> Saved</>
            : status === "dirty" ? "Unsaved"
            : status === "error" ? <span className="inline-flex items-center gap-1 text-danger"><CloudOff className="size-3.5" /> Not saved</span>
            : null}
        </span>
      </div>
      <Textarea
        id="project-notes"
        value={value}
        readOnly={!canEdit}
        placeholder={canEdit ? "Gate codes, access, customer preferences, anything the crew should know…" : "No notes."}
        className="min-h-36"
        maxLength={20000}
        onChange={(e) => {
          setValue(e.target.value);
          latest.current = e.target.value;
          setStatus("dirty");
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(() => void flush(), 900);
        }}
        onBlur={() => void flush()}
      />
      {error ? <p className="text-sm text-danger">{error}</p> : <p className="text-xs text-muted">Saved automatically as you type.</p>}
    </div>
  );
}
