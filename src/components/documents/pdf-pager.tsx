"use client";
/**
 * Page-by-page preview of a revision's actual PDF, rendered client-side with pdf.js
 * (legacy build for older mobile Safari). The worker and standard font data are served
 * same-origin from /public/pdfjs/<version>/ (scripts/copy-pdfjs-assets.mjs), which the
 * production CSP allows (worker-src 'self' blob:). Any failure → `fallback` (HTML view).
 *
 * Remount with a new `key` when `src` changes so the pager resets to page 1.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, Loader2 } from "lucide-react";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist/legacy/build/pdf.mjs";
import { cn } from "@/components/ui/cn";

export function PdfPager({ src, title, fallback, className }: { src: string; title: string; fallback: ReactNode; className?: string }) {
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [page, setPage] = useState(1);
  const [count, setCount] = useState(0);
  const [width, setWidth] = useState(0);
  const [aspect, setAspect] = useState(11 / 8.5);
  const [rendering, setRendering] = useState(false);
  const docRef = useRef<PDFDocumentProxy | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const touch = useRef<{ x: number; y: number } | null>(null);

  // Track available width.
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const w = Math.floor(entries[0]?.contentRect.width ?? 0);
      if (w > 0) setWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Load the document.
  useEffect(() => {
    let cancelled = false;
    let destroy: (() => void) | null = null;
    (async () => {
      try {
        const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
        const base = `/pdfjs/${pdfjs.version}`;
        pdfjs.GlobalWorkerOptions.workerSrc = `${base}/pdf.worker.min.mjs`;
        const res = await fetch(src, { credentials: "same-origin", cache: "no-store" });
        if (!res.ok) throw new Error(`PDF request failed (${res.status})`);
        const data = new Uint8Array(await res.arrayBuffer());
        if (cancelled) return;
        const task = pdfjs.getDocument({ data, standardFontDataUrl: `${base}/standard_fonts/`, useWasm: false, disableWorkerRendering: true });
        destroy = () => void task.destroy();
        const doc = await task.promise;
        if (cancelled) return void task.destroy();
        docRef.current = doc;
        setCount(doc.numPages);
        setState("ready");
      } catch (e) {
        if (!cancelled) {
          console.warn("PDF preview unavailable; showing HTML preview instead.", e);
          setState("error");
        }
      }
    })();
    return () => {
      cancelled = true;
      destroy?.();
      docRef.current = null;
    };
  }, [src]);

  // Render the current page at the container width (device-pixel sharp).
  useEffect(() => {
    const doc = docRef.current;
    const canvas = canvasRef.current;
    if (state !== "ready" || !doc || !canvas || !width) return;
    let task: RenderTask | null = null;
    let cancelled = false;
    (async () => {
      try {
        setRendering(true);
        const p = await doc.getPage(page);
        if (cancelled) return;
        const base = p.getViewport({ scale: 1 });
        const scale = width / base.width;
        const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
        const viewport = p.getViewport({ scale: scale * dpr });
        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        setAspect(base.height / base.width);
        task = p.render({ canvas, viewport });
        await task.promise;
      } catch (e) {
        if (!cancelled && (e as { name?: string })?.name !== "RenderingCancelledException") setState("error");
      } finally {
        if (!cancelled) setRendering(false);
      }
    })();
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [state, page, width]);

  const go = useCallback((d: number) => setPage((p) => Math.min(Math.max(1, p + d), Math.max(1, count))), [count]);

  // Arrow-key navigation (ignored while typing in a field).
  useEffect(() => {
    if (state !== "ready") return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName))) return;
      if (e.key === "ArrowLeft") go(-1);
      if (e.key === "ArrowRight") go(1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [state, go]);

  if (state === "error") return <div className={className}>{fallback}</div>;

  return (
    <div className={className}>
      <div
        ref={wrapRef}
        className="relative overflow-hidden rounded-2xl bg-white shadow-pop ring-1 ring-border"
        style={{ aspectRatio: `1 / ${aspect}` }}
        onTouchStart={(e) => (touch.current = { x: e.touches[0].clientX, y: e.touches[0].clientY })}
        onTouchEnd={(e) => {
          const s = touch.current;
          touch.current = null;
          if (!s) return;
          const dx = e.changedTouches[0].clientX - s.x;
          const dy = e.changedTouches[0].clientY - s.y;
          if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) go(dx < 0 ? 1 : -1);
        }}
      >
        <canvas ref={canvasRef} role="img" aria-label={`${title}, page ${page} of ${count || "…"}`} className="block h-full w-full" />
        {state === "loading" || rendering ? (
          <div className="absolute inset-0 flex items-center justify-center" aria-live="polite">
            {state === "loading" ? (
              <span className="flex items-center gap-2 rounded-full bg-black/60 px-3 py-1.5 text-sm text-white">
                <Loader2 className="size-4 animate-spin" /> Loading PDF…
              </span>
            ) : null}
          </div>
        ) : null}
      </div>
      <nav aria-label="PDF pages" className="mt-3 flex items-center justify-center gap-6">
        <button type="button" onClick={() => go(-1)} disabled={state !== "ready" || page <= 1} aria-label="Previous page" className="flex size-11 items-center justify-center rounded-full text-text hover:bg-surface-2 disabled:opacity-30">
          <ChevronLeft className="size-6" />
        </button>
        <span className={cn("min-w-20 text-center text-[15px] tabular text-muted", state === "ready" && "text-text")} aria-live="polite">
          {state === "ready" ? `${page} of ${count}` : "–"}
        </span>
        <button type="button" onClick={() => go(1)} disabled={state !== "ready" || page >= count} aria-label="Next page" className="flex size-11 items-center justify-center rounded-full text-text hover:bg-surface-2 disabled:opacity-30">
          <ChevronRight className="size-6" />
        </button>
      </nav>
    </div>
  );
}
