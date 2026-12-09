"use client";
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { Eraser, Undo2 } from "lucide-react";
import { cn } from "@/components/ui";
import { SIGNATURE_INK } from "@/lib/contracts/esign";

type Pt = { x: number; y: number };
export interface SignaturePadHandle {
  /** PNG data URL of the signature on a transparent background, or null when nothing meaningful was drawn. */
  toPng(): string | null;
  isEmpty(): boolean;
  clear(): void;
}

const EXPORT_MAX_W = 1200;
const MIN_INK_LENGTH = 60; // css px of total stroke length

function strokeLength(s: Pt[]) {
  let l = 0;
  for (let i = 1; i < s.length; i++) l += Math.hypot(s[i].x - s[i - 1].x, s[i].y - s[i - 1].y);
  return l;
}

function drawStrokes(ctx: CanvasRenderingContext2D, strokes: Pt[][], scale: number, width: number) {
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = SIGNATURE_INK;
  ctx.fillStyle = SIGNATURE_INK;
  ctx.lineWidth = width * scale;
  for (const s of strokes) {
    if (!s.length) continue;
    if (s.length === 1) {
      ctx.beginPath();
      ctx.arc(s[0].x * scale, s[0].y * scale, (width * scale) / 2, 0, Math.PI * 2);
      ctx.fill();
      continue;
    }
    ctx.beginPath();
    ctx.moveTo(s[0].x * scale, s[0].y * scale);
    for (let i = 1; i < s.length - 1; i++) {
      const mx = (s[i].x + s[i + 1].x) / 2;
      const my = (s[i].y + s[i + 1].y) / 2;
      ctx.quadraticCurveTo(s[i].x * scale, s[i].y * scale, mx * scale, my * scale);
    }
    const last = s[s.length - 1];
    ctx.lineTo(last.x * scale, last.y * scale);
    ctx.stroke();
  }
}

/**
 * Drawn-signature pad: pointer events (mouse, pen, touch), DPR-sharp, keeps strokes as vectors so a
 * resize/rotation redraws instead of wiping. Page scrolling is blocked only while the finger is on
 * the pad (`touch-action: none` + non-passive touch listeners for iOS Safari).
 */
export const SignaturePad = forwardRef<SignaturePadHandle, { onChange?: (hasInk: boolean) => void; className?: string; label?: string }>(function SignaturePad({ onChange, className, label = "Signature pad" }, ref) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const strokes = useRef<Pt[][]>([]);
  const drawing = useRef<number | null>(null);
  const [count, setCount] = useState(0);
  const LINE = 2.6;

  const redraw = useCallback(() => {
    const c = canvasRef.current;
    if (!c) return;
    const dpr = window.devicePixelRatio || 1;
    const rect = c.getBoundingClientRect();
    if (c.width !== Math.round(rect.width * dpr) || c.height !== Math.round(rect.height * dpr)) {
      c.width = Math.round(rect.width * dpr);
      c.height = Math.round(rect.height * dpr);
    }
    const ctx = c.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, c.width, c.height);
    drawStrokes(ctx, strokes.current, dpr, LINE);
  }, []);

  const changed = useCallback(() => {
    setCount(strokes.current.length);
    onChange?.(strokes.current.reduce((l, s) => l + strokeLength(s), 0) >= MIN_INK_LENGTH);
  }, [onChange]);

  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    redraw();
    const ro = new ResizeObserver(() => redraw());
    ro.observe(c);
    // iOS Safari: stop the page from scrolling / rubber-banding while drawing.
    const block = (e: TouchEvent) => {
      if (e.cancelable) e.preventDefault();
    };
    c.addEventListener("touchstart", block, { passive: false });
    c.addEventListener("touchmove", block, { passive: false });
    return () => {
      ro.disconnect();
      c.removeEventListener("touchstart", block);
      c.removeEventListener("touchmove", block);
    };
  }, [redraw]);

  const point = (e: React.PointerEvent<HTMLCanvasElement>): Pt => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: Math.max(0, Math.min(r.width, e.clientX - r.left)), y: Math.max(0, Math.min(r.height, e.clientY - r.top)) };
  };
  const down = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drawing.current = e.pointerId;
    strokes.current.push([point(e)]);
    redraw();
  };
  const move = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (drawing.current !== e.pointerId) return;
    e.preventDefault();
    const s = strokes.current[strokes.current.length - 1];
    const events = typeof e.nativeEvent.getCoalescedEvents === "function" ? e.nativeEvent.getCoalescedEvents() : [];
    const r = e.currentTarget.getBoundingClientRect();
    if (events.length) for (const ce of events) s.push({ x: Math.max(0, Math.min(r.width, ce.clientX - r.left)), y: Math.max(0, Math.min(r.height, ce.clientY - r.top)) });
    else s.push(point(e));
    redraw();
  };
  const up = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (drawing.current !== e.pointerId) return;
    drawing.current = null;
    changed();
  };

  const clear = () => {
    strokes.current = [];
    redraw();
    changed();
  };
  const undo = () => {
    strokes.current.pop();
    redraw();
    changed();
  };

  useImperativeHandle(ref, () => ({
    isEmpty: () => strokes.current.reduce((l, s) => l + strokeLength(s), 0) < MIN_INK_LENGTH,
    clear,
    toPng: () => {
      const c = canvasRef.current;
      if (!c || strokes.current.reduce((l, s) => l + strokeLength(s), 0) < MIN_INK_LENGTH) return null;
      const rect = c.getBoundingClientRect();
      const scale = Math.min(EXPORT_MAX_W / rect.width, 3);
      const out = document.createElement("canvas");
      out.width = Math.round(rect.width * scale);
      out.height = Math.round(rect.height * scale);
      const ctx = out.getContext("2d");
      if (!ctx) return null;
      drawStrokes(ctx, strokes.current, scale, LINE);
      return out.toDataURL("image/png");
    },
  }));

  return (
    <div className={cn("space-y-2", className)}>
      <div className="relative overflow-hidden rounded-2xl border-2 border-dashed border-border-strong bg-white">
        <canvas
          ref={canvasRef}
          role="img"
          aria-label={label}
          data-testid="signature-pad"
          className="block h-44 w-full cursor-crosshair touch-none select-none sm:h-52"
          style={{ touchAction: "none", WebkitUserSelect: "none" }}
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={up}
          onContextMenu={(e) => e.preventDefault()}
        />
        <div className="pointer-events-none absolute inset-x-5 bottom-9 border-b border-black/25" aria-hidden />
        <span className="pointer-events-none absolute bottom-3 left-5 text-xs font-medium tracking-wide text-black/45 uppercase" aria-hidden>
          ✕ Sign here
        </span>
      </div>
      <div className="flex items-center justify-end gap-1">
        <button type="button" onClick={undo} disabled={!count} className="inline-flex h-11 items-center gap-1.5 rounded-xl px-3 text-sm font-medium text-muted hover:bg-surface-2 hover:text-text disabled:opacity-40">
          <Undo2 className="size-4" /> Undo
        </button>
        <button type="button" onClick={clear} disabled={!count} className="inline-flex h-11 items-center gap-1.5 rounded-xl px-3 text-sm font-medium text-muted hover:bg-surface-2 hover:text-text disabled:opacity-40">
          <Eraser className="size-4" /> Clear
        </button>
      </div>
    </div>
  );
});
