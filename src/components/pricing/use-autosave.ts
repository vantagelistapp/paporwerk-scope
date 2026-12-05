"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { SaveState } from "./fields";

type Result = { ok: true } | { ok: false; error: string };

/**
 * Debounced, per-key autosave. Patches for the same key are merged and sent together
 * after `delay` ms of quiet. A failed save keeps the patch so "Retry" can resend it.
 * Warns before leaving the page while changes are unsaved.
 */
export function useAutosave<P extends object>(save: (key: string, patch: P) => Promise<Result>, delay = 700) {
  const pending = useRef(new Map<string, P>());
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const inflight = useRef(0);
  const saveRef = useRef(save);
  const [state, setState] = useState<SaveState>("idle");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    saveRef.current = save;
  }, [save]);

  const flush = useCallback(async (key: string) => {
    const t = timers.current.get(key);
    if (t) clearTimeout(t);
    timers.current.delete(key);
    const patch = pending.current.get(key);
    if (!patch) return;
    pending.current.delete(key);
    inflight.current++;
    setState("saving");
    let r: Result;
    try {
      r = await saveRef.current(key, patch);
    } catch {
      r = { ok: false, error: "Connection problem — not saved" };
    }
    inflight.current--;
    if (!r.ok) {
      // keep newer edits on top of the failed patch
      pending.current.set(key, { ...patch, ...(pending.current.get(key) ?? {}) });
      setError(r.error);
      setState("error");
      return;
    }
    if (inflight.current === 0 && pending.current.size === 0) {
      setError(null);
      setState("saved");
    }
  }, []);

  const schedule = useCallback(
    (key: string, patch: P) => {
      pending.current.set(key, { ...(pending.current.get(key) ?? {}), ...patch });
      const t = timers.current.get(key);
      if (t) clearTimeout(t);
      timers.current.set(key, setTimeout(() => void flush(key), delay));
      setState((s) => (s === "error" ? s : "saving"));
    },
    [delay, flush],
  );

  const retry = useCallback(() => {
    for (const k of [...pending.current.keys()]) void flush(k);
  }, [flush]);

  useEffect(() => {
    const onLeave = (e: BeforeUnloadEvent) => {
      if (pending.current.size > 0 || inflight.current > 0) e.preventDefault();
    };
    window.addEventListener("beforeunload", onLeave);
    const timersMap = timers.current;
    const flushRef = flush;
    return () => {
      window.removeEventListener("beforeunload", onLeave);
      // flush on unmount (client-side navigation)
      for (const k of [...timersMap.keys()]) void flushRef(k);
    };
  }, [flush]);

  return { schedule, flush, retry, state, error };
}
