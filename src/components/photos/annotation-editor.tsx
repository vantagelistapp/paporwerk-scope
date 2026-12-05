"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowUpRight, ChevronLeft, Circle, Eye, EyeOff, Redo2, Square, Trash2, Type, Undo2 } from "lucide-react";
import { ANNOTATION_COLORS, type AnnotationShape } from "@/lib/contracts/annotation";
import { Button, FormError, Input } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { clearAnnotationsAction, saveAnnotationsAction } from "@/app/app/projects/[id]/photos/actions";
import { STROKE_WIDTHS, TEXT_SIZES, MAX_TEXT_LENGTH, parseAnnotationShapes, shapesToSvg } from "./annotation-geometry";

type Tool = "arrow" | "circle" | "rect" | "text";
const TOOLS: { id: Tool; label: string; icon: React.ReactNode }[] = [
  { id: "arrow", label: "Arrow", icon: <ArrowUpRight /> },
  { id: "circle", label: "Circle", icon: <Circle /> },
  { id: "rect", label: "Box", icon: <Square /> },
  { id: "text", label: "Label", icon: <Type /> },
];
const COLOR_NAMES: Record<string, string> = { "#E5484D": "Red", "#F5A524": "Amber", "#FFFFFF": "White", "#111111": "Black", "#3E8EF7": "Blue", "#30A46C": "Green" };
const MIN_DRAG = 0.012;
const clamp = (n: number) => Math.min(1, Math.max(0, n));
const r4 = (n: number) => Math.round(n * 10000) / 10000;

interface Props {
  projectId: string;
  photoId: string;
  imageUrl: string;
  width: number;
  height: number;
  initialShapes: AnnotationShape[];
  hasSaved: boolean;
}

/**
 * Touch + mouse annotation editor. Shapes are normalized (0..1) and rendered with the same
 * SVG generator the server uses to flatten the annotated copy, so what you see is what's saved.
 * The original photo is never modified.
 */
export function AnnotationEditor({ projectId, photoId, imageUrl, width, height, initialShapes, hasSaved }: Props) {
  const router = useRouter();
  const back = `/app/projects/${projectId}/photos/${photoId}`;
  const draftKey = `annot-draft:${photoId}`;
  const [history, setHistory] = useState<AnnotationShape[][]>([initialShapes]);
  const [cursor, setCursor] = useState(0);
  const shapes = history[cursor];
  const [tool, setTool] = useState<Tool>("arrow");
  const [color, setColor] = useState<string>(ANNOTATION_COLORS[0]);
  const [weight, setWeight] = useState(1); // index into STROKE_WIDTHS / TEXT_SIZES
  const [draft, setDraft] = useState<AnnotationShape | null>(null);
  const [pendingText, setPendingText] = useState<{ x: number; y: number } | null>(null);
  const [labelText, setLabelText] = useState("");
  const [hidden, setHidden] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [restored, setRestored] = useState(false);
  const [saving, start] = useTransition();
  const svgRef = useRef<SVGSVGElement>(null);
  const start0 = useRef<{ x: number; y: number; id: number } | null>(null);
  const labelRef = useRef<HTMLInputElement>(null);

  const commit = useCallback(
    (next: AnnotationShape[]) => {
      setHistory((h) => [...h.slice(0, cursor + 1), next].slice(-100));
      setCursor((c) => Math.min(c + 1, 99));
    },
    [cursor],
  );
  const dirty = JSON.stringify(shapes) !== JSON.stringify(initialShapes);

  // Restore an unsaved draft (e.g. after the phone locked or the tab reloaded).
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(draftKey);
      if (!raw) return;
      const parsed = parseAnnotationShapes(JSON.parse(raw));
      if (JSON.stringify(parsed) !== JSON.stringify(initialShapes)) {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time restore from sessionStorage after mount
        setHistory([initialShapes, parsed]);
        setCursor(1);
        setRestored(true);
      }
    } catch {
      sessionStorage.removeItem(draftKey);
    }
  }, [draftKey, initialShapes]);
  useEffect(() => {
    try {
      if (dirty) sessionStorage.setItem(draftKey, JSON.stringify(shapes));
      else sessionStorage.removeItem(draftKey);
    } catch {
      /* storage full / disabled — drafts are best-effort */
    }
  }, [dirty, draftKey, shapes]);

  useEffect(() => {
    if (pendingText) labelRef.current?.focus();
  }, [pendingText]);

  const point = (e: React.PointerEvent) => {
    const rect = svgRef.current!.getBoundingClientRect();
    return { x: clamp((e.clientX - rect.left) / rect.width), y: clamp((e.clientY - rect.top) / rect.height) };
  };

  const shapeFrom = (a: { x: number; y: number }, b: { x: number; y: number }): AnnotationShape => {
    const w = STROKE_WIDTHS[weight];
    if (tool === "arrow") return { type: "arrow", x1: r4(a.x), y1: r4(a.y), x2: r4(b.x), y2: r4(b.y), color, width: w };
    if (tool === "circle") return { type: "circle", cx: r4((a.x + b.x) / 2), cy: r4((a.y + b.y) / 2), rx: r4(Math.max(0.003, Math.abs(b.x - a.x) / 2)), ry: r4(Math.max(0.003, Math.abs(b.y - a.y) / 2)), color, width: w };
    return { type: "rect", x: r4(Math.min(a.x, b.x)), y: r4(Math.min(a.y, b.y)), w: r4(Math.max(0.003, Math.abs(b.x - a.x))), h: r4(Math.max(0.003, Math.abs(b.y - a.y))), color, width: w };
  };

  const onDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (hidden || saving) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.preventDefault();
    const p = point(e);
    if (tool === "text") {
      setPendingText(p);
      setLabelText("");
      return;
    }
    if (start0.current) return; // ignore a second finger
    start0.current = { ...p, id: e.pointerId };
    e.currentTarget.setPointerCapture(e.pointerId);
    setDraft(null);
  };
  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const s = start0.current;
    if (!s || s.id !== e.pointerId) return;
    const p = point(e);
    if (Math.hypot(p.x - s.x, p.y - s.y) < MIN_DRAG / 2) return;
    setDraft(shapeFrom(s, p));
  };
  const onUp = (e: React.PointerEvent<SVGSVGElement>) => {
    const s = start0.current;
    if (!s || s.id !== e.pointerId) return;
    start0.current = null;
    const p = point(e);
    setDraft(null);
    if (Math.hypot(p.x - s.x, p.y - s.y) < MIN_DRAG) return; // a tap, not a drag
    commit([...shapes, shapeFrom(s, p)]);
  };
  const onCancel = () => {
    start0.current = null;
    setDraft(null);
  };

  const addLabel = () => {
    const t = labelText.trim().slice(0, MAX_TEXT_LENGTH);
    if (!pendingText || !t) {
      setPendingText(null);
      return;
    }
    commit([...shapes, { type: "text", x: r4(pendingText.x), y: r4(pendingText.y), text: t, color, size: TEXT_SIZES[weight] }]);
    setPendingText(null);
    setLabelText("");
  };

  const overlay = useMemo(() => {
    const all = draft ? [...shapes, draft] : shapes;
    // shapesToSvg escapes text and the palette is fixed, so this markup is safe to inject.
    const svg = shapesToSvg(all, width, height);
    return svg.replace(/^<svg[^>]*>/, "").replace(/<\/svg>$/, "");
  }, [shapes, draft, width, height]);

  const save = () =>
    start(async () => {
      setError(null);
      const r = shapes.length ? await saveAnnotationsAction(projectId, photoId, shapes) : await clearAnnotationsAction(projectId, photoId);
      if (!r.ok) {
        setError(r.error);
        return;
      }
      try {
        sessionStorage.removeItem(draftKey);
      } catch {
        /* ignore */
      }
      router.push(back);
      router.refresh();
    });

  const canUndo = cursor > 0;
  const canRedo = cursor < history.length - 1;

  return (
    <div className="mx-auto max-w-4xl">
      <div className="mb-3 flex items-center justify-between gap-2">
        <Link href={back} className="-ml-1 inline-flex h-11 items-center gap-1 rounded-lg pr-2 text-sm text-muted hover:text-text">
          <ChevronLeft className="size-4" /> Cancel
        </Link>
        <p className="text-sm text-muted">{shapes.length} mark{shapes.length === 1 ? "" : "s"}</p>
        <Button onClick={save} disabled={saving || (!dirty && hasSaved === shapes.length > 0)}>
          {saving ? "Saving…" : shapes.length ? "Save annotations" : hasSaved ? "Remove annotations" : "Save"}
        </Button>
      </div>

      {restored ? <p className="mb-2 rounded-xl bg-info-soft px-3 py-2 text-sm text-info" role="status">Restored your unsaved annotations.</p> : null}

      {/* Toolbar */}
      <div className="mb-3 flex flex-wrap items-center gap-2 rounded-2xl border border-border bg-surface p-2 shadow-card">
        <div className="flex gap-1" role="radiogroup" aria-label="Tool">
          {TOOLS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="radio"
              aria-checked={tool === t.id}
              aria-label={t.label}
              title={t.label}
              onClick={() => setTool(t.id)}
              className={cn("flex size-11 items-center justify-center rounded-xl [&>svg]:size-5", tool === t.id ? "bg-brand text-brand-fg" : "text-text hover:bg-surface-2")}
            >
              {t.icon}
            </button>
          ))}
        </div>
        <span className="h-8 w-px bg-border" aria-hidden />
        <div className="flex gap-1" role="radiogroup" aria-label="Colour">
          {ANNOTATION_COLORS.map((c) => (
            <button
              key={c}
              type="button"
              role="radio"
              aria-checked={color === c}
              aria-label={COLOR_NAMES[c] ?? c}
              title={COLOR_NAMES[c] ?? c}
              onClick={() => setColor(c)}
              className={cn("flex size-11 items-center justify-center rounded-xl", color === c ? "bg-surface-3" : "hover:bg-surface-2")}
            >
              <span className={cn("size-6 rounded-full border border-border-strong", color === c && "ring-2 ring-ring ring-offset-2 ring-offset-surface")} style={{ backgroundColor: c }} />
            </button>
          ))}
        </div>
        <span className="h-8 w-px bg-border" aria-hidden />
        <div className="flex gap-1" role="radiogroup" aria-label={tool === "text" ? "Text size" : "Line width"}>
          {STROKE_WIDTHS.map((w, i) => (
            <button
              key={w}
              type="button"
              role="radio"
              aria-checked={weight === i}
              aria-label={["Thin", "Medium", "Thick"][i]}
              title={["Thin", "Medium", "Thick"][i]}
              onClick={() => setWeight(i)}
              className={cn("flex size-11 items-center justify-center rounded-xl", weight === i ? "bg-surface-3" : "hover:bg-surface-2")}
            >
              {tool === "text" ? (
                <span className="font-bold text-text" style={{ fontSize: 11 + i * 4 }}>A</span>
              ) : (
                <span className="w-6 rounded-full bg-text" style={{ height: 2 + i * 2.5 }} />
              )}
            </button>
          ))}
        </div>
        <span className="h-8 w-px bg-border" aria-hidden />
        <div className="flex gap-1">
          <IconBtn label="Undo" disabled={!canUndo} onClick={() => setCursor((c) => c - 1)}><Undo2 /></IconBtn>
          <IconBtn label="Redo" disabled={!canRedo} onClick={() => setCursor((c) => c + 1)}><Redo2 /></IconBtn>
          <IconBtn label="Clear all" disabled={!shapes.length} onClick={() => commit([])}><Trash2 /></IconBtn>
          <IconBtn label={hidden ? "Show annotations" : "Show original"} onClick={() => setHidden((h) => !h)} active={hidden}>{hidden ? <EyeOff /> : <Eye />}</IconBtn>
        </div>
      </div>

      {/* Canvas */}
      <div className="relative mx-auto w-full overflow-hidden rounded-2xl border border-border bg-surface-2 select-none" style={{ aspectRatio: `${width} / ${height}`, maxHeight: "70dvh", maxWidth: `calc(70dvh * ${width / height})` }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={imageUrl} alt="Photo being annotated" className="absolute inset-0 size-full object-contain" draggable={false} />
        <svg
          ref={svgRef}
          viewBox={`0 0 ${width} ${height}`}
          preserveAspectRatio="none"
          className={cn("absolute inset-0 size-full touch-none", tool === "text" ? "cursor-text" : "cursor-crosshair", hidden && "opacity-0")}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onCancel}
          role="img"
          aria-label="Annotation canvas. Drag to draw; with the label tool, tap to place text."
          dangerouslySetInnerHTML={{ __html: overlay }}
        />
        <span className="pointer-events-none absolute top-2 left-2 rounded-full bg-black/55 px-2.5 py-1 text-xs font-medium text-white">
          {hidden ? "Original photo" : "Annotating a copy — original is kept"}
        </span>
      </div>

      {pendingText ? (
        <form
          className="mt-3 flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            addLabel();
          }}
        >
          <Input ref={labelRef} value={labelText} onChange={(e) => setLabelText(e.target.value)} maxLength={MAX_TEXT_LENGTH} placeholder="Label text, e.g. “Crack”" aria-label="Label text" />
          <Button type="submit" disabled={!labelText.trim()}>Add</Button>
          <Button type="button" variant="ghost" onClick={() => setPendingText(null)}>Cancel</Button>
        </form>
      ) : (
        <p className="mt-3 text-center text-sm text-muted">{tool === "text" ? "Tap where the label should go." : "Drag on the photo to draw."}</p>
      )}
      <div className="mt-3"><FormError message={error} /></div>
    </div>
  );
}

function IconBtn({ label, onClick, disabled, active, children }: { label: string; onClick: () => void; disabled?: boolean; active?: boolean; children: React.ReactNode }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick} disabled={disabled} className={cn("flex size-11 items-center justify-center rounded-xl text-text hover:bg-surface-2 disabled:opacity-35 [&>svg]:size-5", active && "bg-surface-3")}>
      {children}
    </button>
  );
}
