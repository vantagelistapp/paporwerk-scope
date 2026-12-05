"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2, Pause, Play } from "lucide-react";
import { cn } from "@/components/ui/cn";

function fmt(ms: number | null | undefined) {
  if (!ms || !Number.isFinite(ms)) return "0:00";
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/**
 * Compact player for a recording. Loads the signed URL into a blob on first play so playback works
 * in browsers that require HTTP range support for media elements (Safari).
 */
export function AudioPlayer({ src, durationMs, className }: { src: string; durationMs?: number | null; className?: string }) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const urlRef = useRef<string | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "playing" | "paused" | "error">("idle");
  const [pos, setPos] = useState(0);
  const [dur, setDur] = useState<number>(durationMs ?? 0);

  useEffect(
    () => () => {
      audioRef.current?.pause();
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    },
    [],
  );

  async function toggle() {
    const a = audioRef.current;
    if (a && urlRef.current) {
      if (a.paused) {
        await a.play().catch(() => setState("error"));
      } else a.pause();
      return;
    }
    setState("loading");
    try {
      const res = await fetch(src, { credentials: "same-origin" });
      if (!res.ok) throw new Error(String(res.status));
      const blob = await res.blob();
      urlRef.current = URL.createObjectURL(blob);
      const el = new Audio(urlRef.current);
      el.preload = "auto";
      el.ontimeupdate = () => setPos(el.currentTime * 1000);
      el.onloadedmetadata = () => {
        if (Number.isFinite(el.duration) && el.duration > 0) setDur(el.duration * 1000);
      };
      el.onplay = () => setState("playing");
      el.onpause = () => setState("paused");
      el.onended = () => {
        setState("paused");
        setPos(0);
      };
      audioRef.current = el;
      await el.play();
    } catch {
      setState("error");
    }
  }

  const pct = dur ? Math.min(100, (pos / dur) * 100) : 0;
  return (
    <div className={cn("flex items-center gap-3", className)}>
      <button
        type="button"
        onClick={toggle}
        aria-label={state === "playing" ? "Pause recording" : "Play recording"}
        className="inline-flex size-11 shrink-0 items-center justify-center rounded-full bg-brand-soft text-brand hover:brightness-95"
      >
        {state === "loading" ? <Loader2 className="size-5 animate-spin" /> : state === "playing" ? <Pause className="size-5" /> : <Play className="size-5 translate-x-px" />}
      </button>
      <div className="min-w-0 flex-1">
        <div className="h-1.5 overflow-hidden rounded-full bg-surface-2">
          <div className="h-full rounded-full bg-brand transition-[width] duration-200" style={{ width: `${pct}%` }} />
        </div>
        <div className="mt-1 flex justify-between text-xs tabular-nums text-muted">
          <span>{state === "error" ? <span className="text-danger">Couldn’t load audio</span> : fmt(pos)}</span>
          <span>{fmt(dur)}</span>
        </div>
      </div>
    </div>
  );
}
