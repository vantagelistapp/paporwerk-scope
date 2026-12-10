"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowUpRight, Check, ChevronLeft, Circle, CloudOff, Copy, Eye, EyeOff, Highlighter, Link2, MapPin, MousePointer2, Pencil, Redo2, Ruler, Scan,
  Square, StickyNote, Trash2, Type, Undo2, X, ZoomIn, ZoomOut,
} from "lucide-react";
import { ANNOTATION_COLORS, type AnnotationShape, type MarkupPoint } from "@/lib/contracts/annotation";
import { Button, FormError, Input, Textarea } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { Sheet } from "@/components/projects/sheet";
import { clearAnnotationsAction, saveAnnotationsAction, saveMarkupMeasurementAction } from "@/app/app/projects/[id]/photos/actions";
import {
  HIGHLIGHT_WIDTHS, MAX_PIN_NOTE, MAX_TEXT_LENGTH, PIN_SIZES, STROKE_WIDTHS, TEXT_SIZES,
  dragHandle, finalizeStroke, hitShape, moveShape, parseAnnotationShapes, pinNumbers, shapeBounds, shapeHandles, shapesToSvgBody, weightIndexOf, withWeight,
  type HandleId,
} from "./annotation-geometry";
import { DimensionPad, type DimensionResult, type MeasurementOption } from "./markup-dimension-pad";

type Tool = "select" | "arrow" | "circle" | "rect" | "dimension" | "pen" | "highlight" | "pin" | "text";
const TOOLS: { id: Tool; label: string; icon: React.ReactNode; key: string }[] = [
  { id: "select", label: "Select", icon: <MousePointer2 />, key: "v" },
  { id: "arrow", label: "Arrow", icon: <ArrowUpRight />, key: "a" },
  { id: "circle", label: "Circle", icon: <Circle />, key: "o" },
  { id: "rect", label: "Box", icon: <Square />, key: "r" },
  { id: "dimension", label: "Dimension", icon: <Ruler />, key: "d" },
  { id: "pen", label: "Pen", icon: <Pencil />, key: "p" },
  { id: "highlight", label: "Highlight", icon: <Highlighter />, key: "h" },
  { id: "pin", label: "Pin", icon: <MapPin />, key: "n" },
  { id: "text", label: "Label", icon: <Type />, key: "t" },
];
const HINTS: Record<Tool, string> = {
  select: "Tap a mark to select it. Drag to move, drag the dots to resize.",
  arrow: "Drag from the tail to the point.",
  circle: "Drag across the area to circle it.",
  rect: "Drag across the area to box it.",
  dimension: "Drag along what you measured, then type the length.",
  pen: "Draw freehand with one finger.",
  highlight: "Draw over what should stand out.",
  pin: "Tap to drop a numbered pin.",
  text: "Tap where the label should go.",
};
const TYPE_NAMES: Record<AnnotationShape["type"], string> = {
  arrow: "Arrow", circle: "Circle", rect: "Box", text: "Label", dimension: "Dimension", pen: "Pen stroke", highlight: "Highlight", pin: "Pin",
};
const COLOR_NAMES: Record<string, string> = { "#E5484D": "Red", "#F5A524": "Amber", "#FFE14D": "Yellow", "#FFFFFF": "White", "#111111": "Black", "#3E8EF7": "Blue", "#30A46C": "Green" };
const MIN_DRAG_PX = 8;
const HANDLE_PX = 22;
const MAX_ZOOM = 6;
const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
const r4 = (n: number) => Math.round(n * 10000) / 10000;

type Pt = { x: number; y: number };
type Gesture =
  | { kind: "draw"; id: number; start: Pt; startClient: Pt; points: MarkupPoint[]; current: Pt }
  | { kind: "tap"; id: number; start: Pt; startClient: Pt }
  | { kind: "move"; id: number; index: number; start: Pt; startClient: Pt; orig: AnnotationShape; moved: boolean }
  | { kind: "handle"; id: number; index: number; handle: HandleId; orig: AnnotationShape }
  | { kind: "pan"; id: number; startClient: Pt; t0: { tx: number; ty: number } }
  | { kind: "pinch"; d0: number; m0: Pt; v0: View }
  | { kind: "ignore" };
type View = { z: number; tx: number; ty: number };
type Hist = { stack: AnnotationShape[][]; index: number };

interface Props {
  projectId: string;
  photoId: string;
  imageUrl: string;
  width: number;
  height: number;
  initialShapes: AnnotationShape[];
  hasSaved: boolean;
  /** updatedAt of the saved markup (ISO), to tell whether a local draft predates it. */
  savedAt: string | null;
  measurements: MeasurementOption[];
  /** Where Cancel goes (e.g. back to capture). Defaults to the photo. */
  returnTo?: string | null;
}

/**
 * Field markup editor: arrows, circles, boxes, labels, dimension lines with typed lengths,
 * freehand pen, highlighter and numbered pins. Select / move / resize, colour and width per
 * shape, undo / redo, pinch-zoom + two-finger pan (one finger draws), wheel zoom, keyboard
 * shortcuts, and a local draft so a lost connection never loses work. Shapes are normalized
 * (0..1) and drawn with the same SVG generator the server uses to flatten the marked-up copy.
 * The original photo is never modified.
 */
export function AnnotationEditor({ projectId, photoId, imageUrl, width, height, initialShapes, hasSaved, savedAt, measurements: initialMeasurements, returnTo }: Props) {
  const router = useRouter();
  const detail = `/app/projects/${projectId}/photos/${photoId}`;
  const back = returnTo || detail;
  const draftKey = `markup-draft:${photoId}`;

  const [hist, setHist] = useState<Hist>({ stack: [initialShapes], index: 0 });
  const shapes = hist.stack[hist.index];
  const [tool, setTool] = useState<Tool>("arrow");
  const [color, setColor] = useState<string>(ANNOTATION_COLORS[0]);
  const [weight, setWeight] = useState(1);
  const [selectedRaw, setSelected] = useState<number | null>(null);
  const selected = selectedRaw !== null && selectedRaw < shapes.length ? selectedRaw : null;
  const [preview, setPreviewState] = useState<AnnotationShape[] | null>(null);
  const previewRef = useRef<AnnotationShape[] | null>(null);
  const setPreview = (p: AnnotationShape[] | null) => {
    previewRef.current = p;
    setPreviewState(p);
  };
  const [view, setView] = useState<View>({ z: 1, tx: 0, ty: 0 });
  const [hidden, setHidden] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [restored, setRestored] = useState<string | null>(null);
  const [saving, start] = useTransition();
  const [measurements, setMeasurements] = useState(initialMeasurements);

  // Dialogs
  const [textEdit, setTextEdit] = useState<{ x: number; y: number; index: number | null } | null>(null);
  const [labelText, setLabelText] = useState("");
  const [dimPad, setDimPad] = useState<{ index: number | null; shape: Extract<AnnotationShape, { type: "dimension" }> } | null>(null);
  const [pinNote, setPinNote] = useState<{ index: number; text: string; isNew?: boolean } | null>(null);
  const [saveMeasure, setSaveMeasure] = useState<{ index: number; name: string; approximate: boolean } | null>(null);
  const [measureErr, setMeasureErr] = useState<string | null>(null);
  const [measuring, startMeasure] = useTransition();

  const viewportRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const labelRef = useRef<HTMLInputElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const pointers = useRef(new Map<number, Pt>());
  const viewRef = useRef(view);
  const spaceDown = useRef(false);

  const dirty = JSON.stringify(shapes) !== JSON.stringify(initialShapes);
  const dialogOpen = !!(textEdit || dimPad || pinNote || saveMeasure);

  /* ───────── history ───────── */
  const commit = useCallback((next: AnnotationShape[], select?: number | null) => {
    setHist((h) => {
      const stack = [...h.stack.slice(0, h.index + 1), next].slice(-100);
      return { stack, index: stack.length - 1 };
    });
    if (select !== undefined) setSelected(select);
  }, []);
  const canUndo = hist.index > 0;
  const canRedo = hist.index < hist.stack.length - 1;
  const undo = () => setHist((h) => ({ ...h, index: Math.max(0, h.index - 1) }));
  const redo = () => setHist((h) => ({ ...h, index: Math.min(h.stack.length - 1, h.index + 1) }));

  /* ───────── local draft (survives reloads, a locked phone and lost connections) ───────── */
  const restoreDone = useRef(false);
  useEffect(() => {
    // Once per mount: a server refresh (e.g. after saving a measurement) must not re-restore.
    if (restoreDone.current) return;
    restoreDone.current = true;
    try {
      const raw = localStorage.getItem(draftKey) ?? sessionStorage.getItem(`annot-draft:${photoId}`);
      if (!raw) return;
      const d = JSON.parse(raw) as { shapes?: unknown; at?: number; base?: string | null } | unknown[];
      const parsed = parseAnnotationShapes(Array.isArray(d) ? d : d.shapes);
      if (JSON.stringify(parsed) === JSON.stringify(initialShapes)) return;
      const at = !Array.isArray(d) && d.at ? new Date(d.at) : null;
      const stale = !Array.isArray(d) && (d.base ?? null) !== savedAt;
      /* eslint-disable react-hooks/set-state-in-effect -- one-time restore from local storage after mount */
      setHist({ stack: [initialShapes, parsed], index: 1 });
      setRestored(
        `Restored your unsaved markup${at ? ` from ${at.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}` : ""}.${stale ? " The saved markup changed since — saving will replace it." : ""}`,
      );
      /* eslint-enable react-hooks/set-state-in-effect */
    } catch {
      localStorage.removeItem(draftKey);
    }
  }, [draftKey, photoId, initialShapes, savedAt]);
  useEffect(() => {
    try {
      if (dirty) localStorage.setItem(draftKey, JSON.stringify({ v: 2, shapes, at: Date.now(), base: savedAt }));
      else localStorage.removeItem(draftKey);
      sessionStorage.removeItem(`annot-draft:${photoId}`);
    } catch {
      /* storage full / disabled — drafts are best-effort */
    }
  }, [dirty, draftKey, photoId, shapes, savedAt]);
  const discardDraft = () => {
    setHist({ stack: [initialShapes], index: 0 });
    setSelected(null);
    setRestored(null);
  };

  useEffect(() => {
    if (textEdit) labelRef.current?.focus();
  }, [textEdit]);
  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(null), 4000);
    return () => window.clearTimeout(t);
  }, [notice]);

  /* ───────── view (zoom / pan) ───────── */
  const applyView = useCallback((z: number, tx: number, ty: number) => {
    const vp = viewportRef.current?.getBoundingClientRect();
    const vw = vp?.width ?? 0;
    const vh = vp?.height ?? 0;
    const zz = Math.min(MAX_ZOOM, Math.max(1, z));
    const next = { z: zz, tx: Math.min(0, Math.max(vw - vw * zz, tx)), ty: Math.min(0, Math.max(vh - vh * zz, ty)) };
    viewRef.current = next;
    setView(next);
  }, []);
  const zoomAt = useCallback(
    (lx: number, ly: number, z1: number) => {
      const { z, tx, ty } = viewRef.current;
      const cx = (lx - tx) / z;
      const cy = (ly - ty) / z;
      const zz = Math.min(MAX_ZOOM, Math.max(1, z1));
      applyView(zz, lx - cx * zz, ly - cy * zz);
    },
    [applyView],
  );
  const zoomBy = (f: number) => {
    const vp = viewportRef.current?.getBoundingClientRect();
    if (vp) zoomAt(vp.width / 2, vp.height / 2, viewRef.current.z * f);
  };
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      zoomAt(e.clientX - r.left, e.clientY - r.top, viewRef.current.z * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0018)));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [zoomAt]);

  // Viewport width (CSS px at zoom 1), for constant-size selection handles.
  const [vpWidth, setVpWidth] = useState(0);
  useEffect(() => {
    const el = viewportRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setVpWidth(el.getBoundingClientRect().width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  /* ───────── coordinates ───────── */
  const toNorm = (clientX: number, clientY: number): Pt => {
    const r = contentRef.current!.getBoundingClientRect();
    return { x: (clientX - r.left) / r.width, y: (clientY - r.top) / r.height };
  };
  /** Image pixels per screen pixel at the current zoom. */
  const unitsPerPx = () => width / (contentRef.current?.getBoundingClientRect().width || width);

  const weightFor = (t: Tool) => (t === "highlight" ? HIGHLIGHT_WIDTHS[weight] : t === "pin" ? PIN_SIZES[weight] : t === "text" ? TEXT_SIZES[weight] : STROKE_WIDTHS[weight]);
  const shapeFrom = (t: Tool, a: Pt, b: Pt, points?: MarkupPoint[]): AnnotationShape | null => {
    const w = weightFor(t);
    const A = { x: clamp01(a.x), y: clamp01(a.y) };
    const B = { x: clamp01(b.x), y: clamp01(b.y) };
    if (t === "arrow") return { type: "arrow", x1: r4(A.x), y1: r4(A.y), x2: r4(B.x), y2: r4(B.y), color, width: w };
    if (t === "dimension") return { type: "dimension", x1: r4(A.x), y1: r4(A.y), x2: r4(B.x), y2: r4(B.y), color, width: w, label: "?" };
    if (t === "circle") return { type: "circle", cx: r4((A.x + B.x) / 2), cy: r4((A.y + B.y) / 2), rx: r4(Math.max(0.003, Math.abs(B.x - A.x) / 2)), ry: r4(Math.max(0.003, Math.abs(B.y - A.y) / 2)), color, width: w };
    if (t === "rect") return { type: "rect", x: r4(Math.min(A.x, B.x)), y: r4(Math.min(A.y, B.y)), w: r4(Math.max(0.003, Math.abs(B.x - A.x))), h: r4(Math.max(0.003, Math.abs(B.y - A.y))), color, width: w };
    if ((t === "pen" || t === "highlight") && points && points.length) {
      const pts = points.length === 1 ? [points[0], points[0]] : points;
      return { type: t, points: pts, color, width: w };
    }
    return null;
  };

  /* ───────── pointer handling ───────── */
  const cancelGesture = () => {
    const g = gesture.current;
    gesture.current = null;
    setPreview(null);
    return g;
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (hidden || saving || dialogOpen) return;
    if (e.pointerType === "mouse" && e.button !== 0 && e.button !== 1) return;
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* pointer already gone */
    }
    const client = { x: e.clientX, y: e.clientY };
    pointers.current.set(e.pointerId, client);

    if (pointers.current.size === 2) {
      // Second finger: pinch / pan. Whatever the first finger started is dropped.
      cancelGesture();
      const [a, b] = [...pointers.current.values()];
      const vp = viewportRef.current!.getBoundingClientRect();
      gesture.current = { kind: "pinch", d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, m0: { x: (a.x + b.x) / 2 - vp.left, y: (a.y + b.y) / 2 - vp.top }, v0: viewRef.current };
      return;
    }
    if (pointers.current.size > 2 || gesture.current) return;

    if ((e.pointerType === "mouse" && e.button === 1) || spaceDown.current) {
      gesture.current = { kind: "pan", id: e.pointerId, startClient: client, t0: { tx: viewRef.current.tx, ty: viewRef.current.ty } };
      return;
    }
    const p = toNorm(e.clientX, e.clientY);
    const upp = unitsPerPx();
    // Grab a handle of the selected shape (any tool).
    if (selected !== null) {
      for (const h of shapeHandles(shapes[selected])) {
        if (Math.hypot((h.x - p.x) * width, (h.y - p.y) * height) <= HANDLE_PX * upp) {
          gesture.current = { kind: "handle", id: e.pointerId, index: selected, handle: h.id, orig: shapes[selected] };
          return;
        }
      }
    }
    if (tool === "select") {
      const hit = hitShape(shapes, [p.x * width, p.y * height], width, height, 12 * upp);
      if (hit >= 0) {
        setSelected(hit);
        gesture.current = { kind: "move", id: e.pointerId, index: hit, start: p, startClient: client, orig: shapes[hit], moved: false };
      } else {
        setSelected(null);
        if (viewRef.current.z > 1) gesture.current = { kind: "pan", id: e.pointerId, startClient: client, t0: { tx: viewRef.current.tx, ty: viewRef.current.ty } };
      }
      return;
    }
    if (tool === "pin" || tool === "text") {
      gesture.current = { kind: "tap", id: e.pointerId, start: p, startClient: client };
      return;
    }
    gesture.current = { kind: "draw", id: e.pointerId, start: p, startClient: client, points: [[r4(p.x), r4(p.y)]], current: p };
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!pointers.current.has(e.pointerId)) return;
    const client = { x: e.clientX, y: e.clientY };
    pointers.current.set(e.pointerId, client);
    const g = gesture.current;
    if (!g) return;
    if (g.kind === "pinch") {
      if (pointers.current.size < 2) return;
      const [a, b] = [...pointers.current.values()];
      const vp = viewportRef.current!.getBoundingClientRect();
      const m = { x: (a.x + b.x) / 2 - vp.left, y: (a.y + b.y) / 2 - vp.top };
      const z1 = Math.min(MAX_ZOOM, Math.max(1, (g.v0.z * Math.hypot(a.x - b.x, a.y - b.y)) / g.d0));
      const cx = (g.m0.x - g.v0.tx) / g.v0.z;
      const cy = (g.m0.y - g.v0.ty) / g.v0.z;
      applyView(z1, m.x - cx * z1, m.y - cy * z1);
      return;
    }
    if (g.kind === "ignore" || g.id !== e.pointerId) return;
    if (g.kind === "pan") {
      applyView(viewRef.current.z, g.t0.tx + client.x - g.startClient.x, g.t0.ty + client.y - g.startClient.y);
      return;
    }
    const p = toNorm(e.clientX, e.clientY);
    if (g.kind === "draw") {
      g.current = p;
      if (tool === "pen" || tool === "highlight") g.points.push([r4(clamp01(p.x)), r4(clamp01(p.y))]);
      if (Math.hypot(client.x - g.startClient.x, client.y - g.startClient.y) < MIN_DRAG_PX / 2 && g.points.length < 3) return;
      const s = shapeFrom(tool, g.start, p, g.points);
      if (s) setPreview([...shapes, s]);
    } else if (g.kind === "move") {
      if (!g.moved && Math.hypot(client.x - g.startClient.x, client.y - g.startClient.y) < MIN_DRAG_PX / 2) return;
      g.moved = true;
      const next = shapes.slice();
      next[g.index] = moveShape(g.orig, p.x - g.start.x, p.y - g.start.y);
      setPreview(next);
    } else if (g.kind === "handle") {
      const next = shapes.slice();
      next[g.index] = dragHandle(g.orig, g.handle, p);
      setPreview(next);
    }
  };

  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    pointers.current.delete(e.pointerId);
    const g = gesture.current;
    if (!g) return;
    if (g.kind === "pinch" || g.kind === "ignore") {
      // Keep ignoring the remaining finger until everything is lifted.
      gesture.current = pointers.current.size ? { kind: "ignore" } : null;
      return;
    }
    if (g.id !== e.pointerId) return;
    const final = previewRef.current;
    cancelGesture();
    if (g.kind === "pan") return;
    const p = toNorm(e.clientX, e.clientY);
    const dragged = Math.hypot(e.clientX - ("startClient" in g ? g.startClient.x : e.clientX), e.clientY - ("startClient" in g ? g.startClient.y : e.clientY)) >= MIN_DRAG_PX;

    if (g.kind === "move" || g.kind === "handle") {
      if (final && (g.kind === "handle" || g.moved)) commit(final, g.index);
      return;
    }
    if (g.kind === "tap") {
      if (dragged) return;
      const x = r4(clamp01(g.start.x));
      const y = r4(clamp01(g.start.y));
      if (tool === "pin") {
        const pin: AnnotationShape = { type: "pin", x, y, color, size: PIN_SIZES[weight], note: null };
        const next = [...shapes, pin];
        commit(next, next.length - 1);
        setPinNote({ index: next.length - 1, text: "", isNew: true });
      } else {
        setTextEdit({ x, y, index: null });
        setLabelText("");
      }
      return;
    }
    // draw
    if (!dragged && g.points.length < 3) {
      // A tap with a drawing tool selects whatever is under it.
      const hit = hitShape(shapes, [p.x * width, p.y * height], width, height, 12 * unitsPerPx());
      setSelected(hit >= 0 ? hit : null);
      return;
    }
    if (tool === "pen" || tool === "highlight") {
      const pts = finalizeStroke(g.points, width, height);
      if (pts.length < 2) return;
      const next = [...shapes, { type: tool, points: pts, color, width: weightFor(tool) } as AnnotationShape];
      commit(next, next.length - 1);
      return;
    }
    const s = shapeFrom(tool, g.start, p);
    if (!s) return;
    if (s.type === "dimension") {
      setDimPad({ index: null, shape: s });
      return;
    }
    const next = [...shapes, s];
    commit(next, next.length - 1);
  };

  const onPointerCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    pointers.current.delete(e.pointerId);
    cancelGesture();
    if (pointers.current.size) gesture.current = { kind: "ignore" };
  };

  /* ───────── shape actions ───────── */
  const replaceAt = (i: number, s: AnnotationShape) => {
    const next = shapes.slice();
    next[i] = s;
    commit(next, i);
  };
  const deleteSelected = () => {
    if (selected === null) return;
    commit(shapes.filter((_, i) => i !== selected), null);
  };
  const duplicateSelected = () => {
    if (selected === null) return;
    const copy = moveShape(structuredClone(shapes[selected]), 0.03, 0.03);
    const next = [...shapes, copy.type === "dimension" ? { ...copy, measurementId: null } : copy];
    commit(next, next.length - 1);
  };
  const editSelected = () => {
    if (selected === null) return;
    const s = shapes[selected];
    if (s.type === "text") {
      setTextEdit({ x: s.x, y: s.y, index: selected });
      setLabelText(s.text);
    } else if (s.type === "dimension") setDimPad({ index: selected, shape: s });
    else if (s.type === "pin") setPinNote({ index: selected, text: s.note ?? "" });
  };
  const pickColor = (c: string) => {
    setColor(c);
    if (selected !== null && shapes[selected].color !== c) replaceAt(selected, { ...shapes[selected], color: c });
  };
  const pickWeight = (i: number) => {
    setWeight(i);
    if (selected !== null && weightIndexOf(shapes[selected]) !== i) replaceAt(selected, withWeight(shapes[selected], i));
  };
  const chooseTool = (t: Tool) => {
    setTool(t);
    if (t !== "select") setSelected(null);
  };

  const applyLabel = () => {
    const t = labelText.trim().slice(0, MAX_TEXT_LENGTH);
    if (!textEdit) return;
    if (!t) {
      setTextEdit(null);
      return;
    }
    if (textEdit.index !== null) {
      const s = shapes[textEdit.index];
      if (s?.type === "text") replaceAt(textEdit.index, { ...s, text: t });
    } else {
      const next = [...shapes, { type: "text" as const, x: textEdit.x, y: textEdit.y, text: t, color, size: TEXT_SIZES[weight] }];
      commit(next, next.length - 1);
    }
    setTextEdit(null);
    setLabelText("");
  };

  const applyDimension = (res: DimensionResult) => {
    if (!dimPad) return;
    const s = { ...dimPad.shape, label: res.label, value: res.value, measurementId: res.measurementId };
    if (dimPad.index === null) {
      const next = [...shapes, s];
      commit(next, next.length - 1);
    } else replaceAt(dimPad.index, s);
    setDimPad(null);
    if (res.measurementId) setNotice("Dimension linked to the measurement.");
  };

  const applyPinNote = () => {
    if (!pinNote) return;
    const s = shapes[pinNote.index];
    const note = pinNote.text.trim().slice(0, MAX_PIN_NOTE) || null;
    if (s?.type === "pin" && (s.note ?? null) !== note) {
      if (pinNote.isNew) {
        // Placing a pin and typing its note is one step for undo.
        const next = shapes.slice();
        next[pinNote.index] = { ...s, note };
        setHist((h) => ({ stack: [...h.stack.slice(0, h.index), next], index: h.index }));
      } else replaceAt(pinNote.index, { ...s, note });
    }
    setPinNote(null);
  };

  const submitMeasurement = () => {
    if (!saveMeasure) return;
    const s = shapes[saveMeasure.index];
    if (s?.type !== "dimension" || !s.value) return;
    const value = s.value;
    startMeasure(async () => {
      setMeasureErr(null);
      try {
        const r = await saveMarkupMeasurementAction(projectId, photoId, { name: saveMeasure.name.trim() || undefined, value, status: saveMeasure.approximate ? "approximate" : "confirmed" });
        if (!r.ok) {
          setMeasureErr(r.error);
          return;
        }
        setMeasurements((ms) => [r.data, ...ms]);
        const cur = shapes[saveMeasure.index];
        if (cur?.type === "dimension") replaceAt(saveMeasure.index, { ...cur, measurementId: r.data.id });
        setSaveMeasure(null);
        setNotice(`Saved “${r.data.name}” (${r.data.label}) to the project's measurements.`);
      } catch {
        setMeasureErr("Couldn't reach the server. Try again when you're back online.");
      }
    });
  };

  /* ───────── keyboard (desktop) ───────── */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      if (dialogOpen) return;
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      if (e.key === " " && !mod) {
        spaceDown.current = true;
        e.preventDefault();
        return;
      }
      if (mod && k === "z") {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if (mod && k === "y") {
        e.preventDefault();
        redo();
      } else if (mod && k === "d") {
        e.preventDefault();
        duplicateSelected();
      } else if ((e.key === "Delete" || e.key === "Backspace") && selected !== null) {
        e.preventDefault();
        deleteSelected();
      } else if (e.key === "Escape") {
        if (gesture.current) cancelGesture();
        else setSelected(null);
      } else if (e.key === "Enter" && selected !== null) {
        editSelected();
      } else if (!mod && (e.key === "+" || e.key === "=")) zoomBy(1.4);
      else if (!mod && e.key === "-") zoomBy(1 / 1.4);
      else if (!mod && e.key === "0") applyView(1, 0, 0);
      else if (!mod && !e.altKey) {
        const tl = TOOLS.find((x) => x.key === k);
        if (tl) chooseTool(tl.id);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === " ") spaceDown.current = false;
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKeyUp);
    };
  });

  /* ───────── render ───────── */
  const drawn = preview ?? shapes;
  const overlay = useMemo(() => shapesToSvgBody(drawn, width, height), [drawn, width, height]);
  const sel = selected !== null ? drawn[selected] : null;
  // Handle size in image units for the current zoom (kept ~constant on screen).
  const upp = vpWidth ? width / (vpWidth * view.z) : 1;
  const nums = useMemo(() => pinNumbers(shapes), [shapes]);
  const pins = shapes.map((s, i) => ({ s, i })).filter((x): x is { s: Extract<AnnotationShape, { type: "pin" }>; i: number } => x.s.type === "pin");
  const dims = shapes.map((s, i) => ({ s, i })).filter((x): x is { s: Extract<AnnotationShape, { type: "dimension" }>; i: number } => x.s.type === "dimension");
  const selShape = selected !== null ? shapes[selected] : null;
  const activeWeightType = selShape ? selShape.type : tool === "select" ? "arrow" : tool;
  const weightIdx = selShape ? weightIndexOf(selShape) : weight;
  const activeColor = selShape ? selShape.color : color;

  const save = () =>
    start(async () => {
      setError(null);
      try {
        const r = shapes.length ? await saveAnnotationsAction(projectId, photoId, shapes) : await clearAnnotationsAction(projectId, photoId);
        if (!r.ok) {
          setError(r.error);
          return;
        }
      } catch {
        setError(
          typeof navigator !== "undefined" && navigator.onLine === false
            ? "You're offline. Your markup is kept on this device — save again when you're back online."
            : "Couldn't reach the server. Your markup is kept on this device — try saving again.",
        );
        return;
      }
      try {
        localStorage.removeItem(draftKey);
      } catch {
        /* ignore */
      }
      router.push(detail);
      router.refresh();
    });

  return (
    <div className="mx-auto max-w-5xl" data-testid="markup-editor">
      <div className="mb-3 flex items-center justify-between gap-2">
        <Link href={back} className="-ml-1 inline-flex h-11 items-center gap-1 rounded-lg pr-2 text-sm text-muted hover:text-text">
          <ChevronLeft className="size-4" /> Cancel
        </Link>
        <p className="text-sm text-muted" aria-live="polite">
          {shapes.length} mark{shapes.length === 1 ? "" : "s"}
          {dirty ? <span className="hidden sm:inline"> · draft kept on this device</span> : null}
        </p>
        <Button onClick={save} disabled={saving || (!dirty && hasSaved === shapes.length > 0)} data-testid="markup-save">
          {saving ? "Saving…" : shapes.length ? "Save markup" : hasSaved ? "Remove markup" : "Save"}
        </Button>
      </div>

      {restored ? (
        <div className="mb-2 flex items-center gap-2 rounded-xl bg-info-soft px-3 py-2 text-sm text-info" role="status">
          <span className="min-w-0 flex-1">{restored}</span>
          <button type="button" onClick={discardDraft} className="h-9 shrink-0 rounded-lg px-2 font-medium hover:bg-black/5">Discard</button>
          <button type="button" onClick={() => setRestored(null)} aria-label="Dismiss" className="flex size-9 shrink-0 items-center justify-center rounded-lg hover:bg-black/5"><X className="size-4" /></button>
        </div>
      ) : null}

      <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_352px] lg:items-start lg:gap-5">
        <div>
          {/* Tools */}
          <div className="mb-2 -mx-4 overflow-x-auto px-4 [scrollbar-width:none] sm:mx-0 sm:px-0">
            <div className="inline-flex gap-1 rounded-2xl border border-border bg-surface p-1 shadow-card" role="radiogroup" aria-label="Tool">
              {TOOLS.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  role="radio"
                  aria-checked={tool === t.id}
                  aria-label={t.label}
                  title={`${t.label} (${t.key.toUpperCase()})`}
                  onClick={() => chooseTool(t.id)}
                  className={cn("flex size-11 shrink-0 items-center justify-center rounded-xl [&>svg]:size-5", tool === t.id ? "bg-brand text-brand-fg" : "text-text hover:bg-surface-2")}
                >
                  {t.icon}
                </button>
              ))}
            </div>
          </div>

          {/* Canvas */}
          <div
            ref={viewportRef}
            data-testid="markup-canvas"
            className={cn(
              "relative mx-auto w-full touch-none overflow-hidden rounded-2xl border border-border bg-surface-2 select-none",
              tool === "select" ? "cursor-default" : tool === "text" ? "cursor-text" : "cursor-crosshair",
            )}
            style={{ aspectRatio: `${width} / ${height}`, maxHeight: "64dvh", maxWidth: `calc(64dvh * ${width / height})` }}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerCancel}
            onContextMenu={(e) => e.preventDefault()}
            role="application"
            aria-label="Markup canvas. One finger draws; two fingers zoom and pan."
          >
            <div ref={contentRef} className="absolute inset-0 origin-top-left will-change-transform" style={{ transform: `translate(${view.tx}px, ${view.ty}px) scale(${view.z})` }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={imageUrl} alt="Photo being marked up" className="absolute inset-0 size-full object-contain" draggable={false} />
              <svg
                viewBox={`0 0 ${width} ${height}`}
                preserveAspectRatio="none"
                className={cn("pointer-events-none absolute inset-0 size-full [&_text]:font-sans", hidden && "opacity-0")}
                aria-hidden
                // shapesToSvgBody escapes text and the palette is fixed, so this markup is safe to inject.
                dangerouslySetInnerHTML={{ __html: overlay }}
              />
              {sel && !hidden ? (
                <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" className="pointer-events-none absolute inset-0 size-full" aria-hidden data-testid="markup-selection">
                  {(() => {
                    const b = shapeBounds(sel, width, height);
                    const pad = 6 * upp;
                    return <rect x={b.x - pad} y={b.y - pad} width={b.w + pad * 2} height={b.h + pad * 2} fill="none" stroke="#3E8EF7" strokeWidth={1.5 * upp} strokeDasharray={`${6 * upp} ${4 * upp}`} />;
                  })()}
                  {shapeHandles(sel).map((h) => (
                    <circle key={h.id} cx={h.x * width} cy={h.y * height} r={8 * upp} fill="#FFFFFF" stroke="#3E8EF7" strokeWidth={2.5 * upp} />
                  ))}
                </svg>
              ) : null}
            </div>
            <span className="pointer-events-none absolute top-2 left-2 rounded-full bg-black/55 px-2.5 py-1 text-xs font-medium text-white">
              {hidden ? "Original photo" : "Marking up a copy — original is kept"}
            </span>
            {view.z > 1.01 ? (
              <span className="pointer-events-none absolute top-2 right-2 rounded-full bg-black/55 px-2.5 py-1 text-xs font-medium text-white tabular-nums">{Math.round(view.z * 100)}%</span>
            ) : null}
          </div>

          {/* Selection bar / hint */}
          <div className="mt-2 min-h-11">
            {selShape ? (
              <div className="flex flex-wrap items-center gap-1 rounded-2xl border border-border bg-surface p-1 shadow-card" data-testid="selection-bar">
                <span className="px-2 text-sm font-medium">
                  {TYPE_NAMES[selShape.type]}
                  {selShape.type === "pin" ? ` ${nums.get(selected!)}` : selShape.type === "dimension" ? ` · ${selShape.label}` : ""}
                </span>
                <span className="flex-1" />
                {selShape.type === "text" || selShape.type === "dimension" || selShape.type === "pin" ? (
                  <Button variant="ghost" onClick={editSelected}>
                    {selShape.type === "pin" ? <StickyNote className="size-4" /> : <Pencil className="size-4" />}
                    {selShape.type === "pin" ? "Note" : selShape.type === "dimension" ? "Length" : "Edit"}
                  </Button>
                ) : null}
                {selShape.type === "dimension" ? (
                  selShape.measurementId ? (
                    <span className="inline-flex h-11 items-center gap-1 px-2 text-sm text-success" data-testid="dimension-linked"><Link2 className="size-4" /> Measurement</span>
                  ) : selShape.value ? (
                    <Button variant="secondary" onClick={() => setSaveMeasure({ index: selected!, name: "", approximate: false })} data-testid="save-as-measurement">
                      <Ruler className="size-4" /> Save as measurement
                    </Button>
                  ) : null
                ) : null}
                <IconBtn label="Duplicate (Ctrl+D)" onClick={duplicateSelected}><Copy /></IconBtn>
                <IconBtn label="Delete (Del)" onClick={deleteSelected} danger><Trash2 /></IconBtn>
                <IconBtn label="Deselect (Esc)" onClick={() => setSelected(null)}><X /></IconBtn>
              </div>
            ) : textEdit ? null : (
              <p className="py-2.5 text-center text-sm text-muted">{HINTS[tool]}</p>
            )}
          </div>

          {textEdit ? (
            <form
              className="mt-2 flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                applyLabel();
              }}
            >
              <Input ref={labelRef} value={labelText} onChange={(e) => setLabelText(e.target.value)} maxLength={MAX_TEXT_LENGTH} placeholder="Label text, e.g. “Crack”" aria-label="Label text" />
              <Button type="submit" disabled={!labelText.trim()}>{textEdit.index !== null ? "Update" : "Add"}</Button>
              <Button type="button" variant="ghost" onClick={() => setTextEdit(null)}>Cancel</Button>
            </form>
          ) : null}
          {notice ? <p className="mt-2 rounded-xl bg-success-soft px-3 py-2 text-sm text-success" role="status">{notice}</p> : null}
          {error ? (
            <div className="mt-2 flex items-start gap-2">
              {error.includes("device") ? <CloudOff className="mt-0.5 size-4 shrink-0 text-danger" /> : null}
              <FormError message={error} />
            </div>
          ) : null}
        </div>

        {/* Style + actions + legend */}
        <div className="mt-2 space-y-3 lg:mt-0">
          <div className="space-y-2 rounded-2xl border border-border bg-surface p-2 shadow-card">
            <div className="flex flex-wrap gap-1" role="radiogroup" aria-label="Colour">
              {ANNOTATION_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  role="radio"
                  aria-checked={activeColor === c}
                  aria-label={COLOR_NAMES[c] ?? c}
                  title={COLOR_NAMES[c] ?? c}
                  onClick={() => pickColor(c)}
                  className={cn("flex size-11 items-center justify-center rounded-xl", activeColor === c ? "bg-surface-3" : "hover:bg-surface-2")}
                >
                  <span className={cn("size-6 rounded-full border border-border-strong", activeColor === c && "ring-2 ring-ring ring-offset-2 ring-offset-surface")} style={{ backgroundColor: c }} />
                </button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-1">
              <div className="flex gap-1" role="radiogroup" aria-label={activeWeightType === "text" ? "Text size" : activeWeightType === "pin" ? "Pin size" : "Line width"}>
                {[0, 1, 2].map((i) => (
                  <button
                    key={i}
                    type="button"
                    role="radio"
                    aria-checked={weightIdx === i}
                    aria-label={["Thin", "Medium", "Thick"][i]}
                    title={["Thin", "Medium", "Thick"][i]}
                    onClick={() => pickWeight(i)}
                    className={cn("flex size-11 items-center justify-center rounded-xl", weightIdx === i ? "bg-surface-3" : "hover:bg-surface-2")}
                  >
                    {activeWeightType === "text" ? (
                      <span className="font-bold text-text" style={{ fontSize: 11 + i * 4 }}>A</span>
                    ) : activeWeightType === "pin" ? (
                      <span className="rounded-full bg-text" style={{ width: 9 + i * 4, height: 9 + i * 4 }} />
                    ) : (
                      <span className={cn("w-6 rounded-full bg-text", activeWeightType === "highlight" && "opacity-40")} style={{ height: activeWeightType === "highlight" ? 5 + i * 4 : 2 + i * 2.5 }} />
                    )}
                  </button>
                ))}
              </div>
              <span className="mx-0.5 h-8 w-px bg-border" aria-hidden />
              <IconBtn label="Undo (Ctrl+Z)" disabled={!canUndo} onClick={undo}><Undo2 /></IconBtn>
              <IconBtn label="Redo (Ctrl+Y)" disabled={!canRedo} onClick={redo}><Redo2 /></IconBtn>
              <IconBtn label={hidden ? "Show markup" : "Show original"} onClick={() => setHidden((h) => !h)} active={hidden}>{hidden ? <EyeOff /> : <Eye />}</IconBtn>
            </div>
            <div className="flex flex-wrap items-center gap-1 border-t border-border pt-2">
              <IconBtn label="Zoom out (−)" disabled={view.z <= 1} onClick={() => zoomBy(1 / 1.4)}><ZoomOut /></IconBtn>
              <IconBtn label="Zoom in (+)" disabled={view.z >= MAX_ZOOM} onClick={() => zoomBy(1.4)}><ZoomIn /></IconBtn>
              <IconBtn label="Fit photo (0)" disabled={view.z <= 1} onClick={() => applyView(1, 0, 0)}><Scan /></IconBtn>
              <span className="flex-1" />
              <Button variant="ghost" onClick={() => commit([], null)} disabled={!shapes.length} className="text-muted">
                <Trash2 className="size-4" /> Clear all
              </Button>
            </div>
          </div>

          {pins.length || dims.length ? (
            <div className="rounded-2xl border border-border bg-surface p-3 shadow-card" data-testid="markup-legend">
              <p className="mb-1.5 text-xs font-semibold tracking-wide text-muted uppercase">Legend · printed under the photo</p>
              <ul className="space-y-0.5 text-sm">
                {pins.map(({ s, i }) => (
                  <li key={`p${i}`}>
                    <button type="button" onClick={() => { setSelected(i); setPinNote({ index: i, text: s.note ?? "" }); }} className="flex min-h-9 w-full items-center gap-2 rounded-lg px-1 text-left hover:bg-surface-2">
                      <span className="flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-bold" style={{ backgroundColor: s.color, color: s.color === "#FFFFFF" || s.color === "#F5A524" || s.color === "#FFE14D" ? "#111111" : "#FFFFFF" }}>{nums.get(i)}</span>
                      <span className={cn("min-w-0 flex-1 truncate", !s.note && "text-subtle italic")}>{s.note || "Add a note (optional)"}</span>
                    </button>
                  </li>
                ))}
                {dims.map(({ s, i }) => (
                  <li key={`d${i}`}>
                    <button type="button" onClick={() => setSelected(i)} className="flex min-h-9 w-full items-center gap-2 rounded-lg px-1 text-left hover:bg-surface-2">
                      <Ruler className="size-4 shrink-0 text-muted" />
                      <span className="flex-1 font-medium tabular-nums">{s.label}</span>
                      {s.measurementId ? <span className="inline-flex items-center gap-1 text-xs text-success"><Check className="size-3.5" /> measurement</span> : null}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <p className="hidden text-xs text-subtle lg:block">
            Shortcuts: V select · A arrow · O circle · R box · D dimension · P pen · H highlight · N pin · T label · Del delete · Ctrl+Z / Ctrl+Y undo / redo · Ctrl+D duplicate · scroll to zoom · Space+drag to pan · Esc deselect
          </p>
        </div>
      </div>

      <DimensionPad
        open={!!dimPad}
        initial={dimPad ? { value: dimPad.shape.value ?? null, measurementId: dimPad.shape.measurementId ?? null } : null}
        measurements={measurements}
        onClose={() => setDimPad(null)}
        onApply={applyDimension}
      />

      <Sheet open={!!pinNote} onClose={applyPinNote} title={pinNote ? `Pin ${nums.get(pinNote.index) ?? ""} note` : "Pin note"}>
        {pinNote ? (
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              applyPinNote();
            }}
          >
            <Textarea
              autoFocus
              rows={3}
              value={pinNote.text}
              maxLength={MAX_PIN_NOTE}
              onChange={(e) => setPinNote({ ...pinNote, text: e.target.value })}
              placeholder="e.g. Hairline crack above the window header"
              aria-label="Pin note"
            />
            <p className="text-xs text-muted">Optional. Notes are listed under the photo in reports.</p>
            <div className="flex gap-2">
              <Button type="submit" className="flex-1" data-testid="pin-note-save">{pinNote.text.trim() ? "Save note" : "No note"}</Button>
            </div>
          </form>
        ) : null}
      </Sheet>

      <Sheet open={!!saveMeasure} onClose={() => setSaveMeasure(null)} title="Save as measurement">
        {saveMeasure && shapes[saveMeasure.index]?.type === "dimension" ? (
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              submitMeasurement();
            }}
          >
            <p className="text-sm text-muted">
              Adds <strong className="text-text tabular-nums">{(shapes[saveMeasure.index] as Extract<AnnotationShape, { type: "dimension" }>).label}</strong> to this project&apos;s measurements, linked to this photo.
            </p>
            <Input autoFocus value={saveMeasure.name} maxLength={160} onChange={(e) => setSaveMeasure({ ...saveMeasure, name: e.target.value })} placeholder="What was measured, e.g. Window width" aria-label="Measurement name" />
            <label className="flex min-h-11 items-center gap-3 text-sm">
              <input type="checkbox" className="size-5 accent-brand" checked={saveMeasure.approximate} onChange={(e) => setSaveMeasure({ ...saveMeasure, approximate: e.target.checked })} />
              Approximate (not measured exactly)
            </label>
            <FormError message={measureErr} />
            <Button type="submit" className="w-full" size="lg" disabled={measuring} data-testid="save-measurement-submit">
              {measuring ? "Saving…" : "Save measurement"}
            </Button>
          </form>
        ) : null}
      </Sheet>
    </div>
  );
}

function IconBtn({ label, onClick, disabled, active, danger, children }: { label: string; onClick: () => void; disabled?: boolean; active?: boolean; danger?: boolean; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
      className={cn("flex size-11 items-center justify-center rounded-xl text-text hover:bg-surface-2 disabled:opacity-35 [&>svg]:size-5", active && "bg-surface-3", danger && "hover:text-danger")}
    >
      {children}
    </button>
  );
}
