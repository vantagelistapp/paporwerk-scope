"use client";
import { useEffect, useId, useRef, useState } from "react";
import { cn } from "@/components/ui/cn";

/**
 * Hand-written SVG column chart (one or two series, grouped) for the business reports.
 * Follows the dataviz rules: thin columns (≤ 24px) with 4px rounded data-ends on a single baseline,
 * 2px gap between grouped columns, hairline recessive grid, legend for 2 series, text in text tokens,
 * colors from the validated --chart-1/--chart-2 tokens (light + dark), per-column hover/focus tooltip,
 * and a table view so nothing depends on color or hovering. Geometry uses numbers; every value the
 * reader sees is a pre-formatted (decimal) string from the server.
 */
export interface ChartSeries {
  name: string;
  color: "chart-1" | "chart-2";
}
export interface ChartPoint {
  key: string;
  /** Axis label ("Dec 7"). */
  label: string;
  /** Tooltip / table title ("Week of Dec 7, 2026"). */
  title: string;
  /** One number per series (for geometry only). */
  values: number[];
  /** One exact display string per series. */
  display: string[];
}

const PAD = { top: 10, right: 6, bottom: 24, left: 44 };

function niceStep(max: number, ticks = 3) {
  if (max <= 0) return 1;
  const raw = max / ticks;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const n = raw / mag;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * mag;
}
function compact(v: number, money: boolean, symbol: string) {
  const s = money ? symbol : "";
  const abs = Math.abs(v);
  const fmt = (x: number) => (Number.isInteger(x) ? String(x) : x.toFixed(1).replace(/\.0$/, ""));
  if (abs >= 1e6) return `${s}${fmt(v / 1e6)}M`;
  if (abs >= 1e4) return `${s}${fmt(v / 1e3)}K`;
  if (abs >= 1e3) return `${s}${fmt(v / 1e3)}K`;
  return `${s}${fmt(v)}`;
}
/** Column path: square at the baseline, 4px rounded data-end. */
function column(x: number, y: number, w: number, h: number) {
  if (h <= 0) return "";
  const r = Math.min(4, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

export function ColumnChart({
  title,
  description,
  series,
  points,
  money = false,
  currencySymbol = "$",
  height = 190,
  testId,
}: {
  title: string;
  description?: string;
  series: ChartSeries[];
  points: ChartPoint[];
  money?: boolean;
  currencySymbol?: string;
  height?: number;
  testId?: string;
}) {
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(340);
  const [active, setActive] = useState<number | null>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(240, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const max = Math.max(0, ...points.flatMap((p) => p.values));
  const step = niceStep(max);
  const top = max > 0 ? Math.ceil(max / step) * step : step * 3;
  const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
  const plotW = width - PAD.left - PAD.right;
  const plotH = height - PAD.top - PAD.bottom;
  const n = Math.max(1, points.length);
  const slot = plotW / n;
  const gap = 2;
  const barW = Math.max(3, Math.min(24, (slot * 0.7 - gap * (series.length - 1)) / series.length));
  const groupW = barW * series.length + gap * (series.length - 1);
  const y = (v: number) => PAD.top + plotH - (Math.max(0, v) / top) * plotH;
  const every = Math.max(1, Math.ceil(n / Math.max(1, Math.floor(plotW / 46))));
  const tip = active !== null ? points[active] : null;
  // Tooltip sits beside the active column (never on top of it), on the side with more room.
  const tipStyle =
    active === null
      ? {}
      : PAD.left + slot * active + slot / 2 > width / 2
        ? { right: Math.max(0, width - (PAD.left + slot * active) + 4) }
        : { left: Math.min(width - 150, PAD.left + slot * (active + 1) + 4) };

  return (
    <figure className="min-w-0" data-testid={testId}>
      <figcaption className="mb-2 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <span className="text-sm font-semibold text-text">{title}</span>
        {series.length > 1 ? (
          <span className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted" aria-hidden>
            {series.map((s) => (
              <span key={s.name} className="inline-flex items-center gap-1.5">
                <span className="inline-block size-2.5 rounded-[3px]" style={{ background: `var(--${s.color})` }} />
                {s.name}
              </span>
            ))}
          </span>
        ) : null}
      </figcaption>
      <div ref={box} className="relative w-full" onPointerLeave={() => setActive(null)}>
        <svg width={width} height={height} role="img" aria-labelledby={`${id}-t ${id}-d`} className="block overflow-visible">
          <title id={`${id}-t`}>{title}</title>
          <desc id={`${id}-d`}>
            {description ? `${description}. ` : ""}
            {points.map((p) => `${p.title}: ${series.map((s, i) => `${s.name} ${p.display[i]}`).join(", ")}`).join("; ")}
          </desc>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={PAD.left} x2={width - PAD.right} y1={y(t)} y2={y(t)} stroke={t === 0 ? "var(--border-strong)" : "var(--chart-grid)"} strokeWidth={1} shapeRendering="crispEdges" />
              <text x={PAD.left - 6} y={y(t)} dy="0.32em" textAnchor="end" className="tabular fill-[var(--subtle)] text-[11px]">
                {compact(t, money, currencySymbol)}
              </text>
            </g>
          ))}
          {points.map((p, i) => {
            const gx = PAD.left + slot * i + (slot - groupW) / 2;
            return (
              <g key={p.key}>
                {active === i ? <rect x={PAD.left + slot * i + 1} y={PAD.top} width={slot - 2} height={plotH} rx={6} fill="var(--surface-2)" /> : null}
                {p.values.map((v, si) => (
                  <path key={si} d={column(gx + si * (barW + gap), y(v), barW, PAD.top + plotH - y(v))} fill={`var(--${series[si].color})`} />
                ))}
                {i % every === 0 ? (
                  <text x={PAD.left + slot * i + slot / 2} y={height - 6} textAnchor="middle" className="fill-[var(--muted)] text-[11px]">
                    {p.label}
                  </text>
                ) : null}
                <rect
                  x={PAD.left + slot * i}
                  y={PAD.top}
                  width={slot}
                  height={plotH + PAD.bottom}
                  fill="transparent"
                  tabIndex={0}
                  role="button"
                  aria-label={`${p.title}: ${series.map((s, si) => `${s.name} ${p.display[si]}`).join(", ")}`}
                  onPointerEnter={() => setActive(i)}
                  onPointerDown={() => setActive(i)}
                  onFocus={() => setActive(i)}
                  onBlur={() => setActive(null)}
                  className="cursor-default outline-none"
                />
              </g>
            );
          })}
        </svg>
        {tip ? (
          <div
            role="status"
            className="pointer-events-none absolute top-1 z-10 min-w-36 rounded-xl border border-border bg-surface px-3 py-2 text-xs shadow-pop"
            style={tipStyle}
          >
            <p className="mb-1 text-muted">{tip.title}</p>
            {series.map((s, si) => (
              <p key={s.name} className="flex items-center gap-2">
                <span className="inline-block h-0.5 w-3 rounded-full" style={{ background: `var(--${s.color})` }} />
                <span className="tabular font-semibold text-text">{tip.display[si]}</span>
                <span className="text-muted">{s.name}</span>
              </p>
            ))}
          </div>
        ) : null}
      </div>
      <ChartTable caption={title} series={series} points={points} />
    </figure>
  );
}

/** "Show as table" fallback (same numbers, no color, no hover). */
export function ChartTable({ caption, series, points }: { caption: string; series: ChartSeries[]; points: ChartPoint[] }) {
  return (
    <details className="group mt-2">
      <summary className="inline-flex min-h-11 cursor-pointer items-center text-sm font-medium text-brand">
        <span className="group-open:hidden">Show as table</span>
        <span className="hidden group-open:inline">Hide table</span>
      </summary>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <caption className="sr-only">{caption}</caption>
          <thead>
            <tr className="border-b border-border text-left text-xs text-muted">
              <th scope="col" className="py-2 pr-3 font-medium">Period</th>
              {series.map((s) => (
                <th key={s.name} scope="col" className="py-2 pl-3 text-right font-medium">{s.name}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {points.map((p) => (
              <tr key={p.key} className="border-b border-border/60 last:border-0">
                <th scope="row" className="py-2 pr-3 text-left font-normal text-muted">{p.title}</th>
                {p.display.map((d, i) => (
                  <td key={i} className={cn("tabular py-2 pl-3 text-right", d.match(/^[$€£]?0(\.00)?$/) ? "text-subtle" : "text-text")}>{d}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}
