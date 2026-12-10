"use client";
import { useState, useTransition, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import { CalendarRange, Loader2 } from "lucide-react";
import { Button, Input, Select } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { RANGE_PRESETS, RANGE_PRESET_LABELS } from "@/lib/reports/range";
import { reportQuery, type ReportFilterState } from "@/lib/reports/query";

/**
 * Filters in one row above everything they scope (date range first), then the report. Changing a
 * filter navigates (the URL is shareable / bookmarkable); while the new numbers load the current
 * report stays in place, dimmed — no skeleton, no layout jump.
 */
export function ReportShell({
  filters,
  today,
  members,
  types,
  showMember,
  children,
}: {
  filters: ReportFilterState;
  today: string;
  members: { id: string; name: string }[];
  types: { value: string; label: string }[];
  showMember: boolean;
  children: ReactNode;
}) {
  const router = useRouter();
  const path = usePathname();
  const [pending, start] = useTransition();
  const [customOpen, setCustomOpen] = useState(filters.preset === "custom");
  const [from, setFrom] = useState(filters.from);
  const [to, setTo] = useState(filters.to);
  const go = (patch: Partial<ReportFilterState>) => {
    const q = reportQuery({ ...filters, ...patch });
    start(() => router.push(q ? `${path}?${q}` : path, { scroll: false }));
  };

  return (
    <>
      <div className="mb-5 space-y-3" data-testid="report-filters">
        <nav aria-label="Date range" className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:flex-wrap sm:px-0">
          {RANGE_PRESETS.map((p) => {
            const on = p === "custom" ? customOpen || filters.preset === "custom" : filters.preset === p && !customOpen;
            return (
              <button
                key={p}
                type="button"
                aria-pressed={on}
                onClick={() => (p === "custom" ? setCustomOpen(true) : (setCustomOpen(false), go({ preset: p })))}
                className={cn(
                  "inline-flex h-11 shrink-0 items-center gap-1.5 rounded-xl px-3.5 text-sm font-medium transition-colors",
                  on ? "bg-brand bg-cta text-brand-fg" : "border border-border bg-surface text-muted hover:text-text",
                )}
              >
                {p === "custom" ? <CalendarRange className="size-4" aria-hidden /> : null}
                {RANGE_PRESET_LABELS[p]}
              </button>
            );
          })}
        </nav>
        {customOpen ? (
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (from && to) go({ preset: "custom", from, to });
            }}
          >
            <label className="min-w-[9.5rem] flex-1 sm:flex-none">
              <span className="mb-1 block text-xs font-medium text-muted">From</span>
              <Input type="date" name="from" value={from} max={today} onChange={(e) => setFrom(e.target.value)} required className="w-full sm:w-44" />
            </label>
            <label className="min-w-[9.5rem] flex-1 sm:flex-none">
              <span className="mb-1 block text-xs font-medium text-muted">To</span>
              <Input type="date" name="to" value={to} max={today} onChange={(e) => setTo(e.target.value)} required className="w-full sm:w-44" />
            </label>
            <Button type="submit" size="lg" className="w-full sm:w-auto">Apply</Button>
          </form>
        ) : null}
        <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
          {showMember ? (
            <label className="min-w-0 sm:w-56">
              <span className="sr-only">Crew member</span>
              <Select value={filters.member} onChange={(e) => go({ member: e.target.value })} aria-label="Crew member">
                <option value="">Everyone</option>
                {members.map((m) => (
                  <option key={m.id} value={m.id}>{m.name}</option>
                ))}
              </Select>
            </label>
          ) : null}
          <label className="min-w-0 sm:w-56">
            <span className="sr-only">Project type</span>
            <Select value={filters.type} onChange={(e) => go({ type: e.target.value })} aria-label="Project type">
              <option value="">All project types</option>
              {types.map((t) => (
                <option key={t.value} value={t.value}>{t.label}</option>
              ))}
            </Select>
          </label>
        </div>
      </div>
      <div aria-busy={pending} className={cn("relative transition-opacity", pending && "opacity-55")}>
        {pending ? (
          <span className="absolute top-1 right-1 z-10 inline-flex items-center gap-1.5 rounded-full border border-border bg-surface px-2.5 py-1 text-xs text-muted shadow-card" role="status">
            <Loader2 className="size-3.5 animate-spin" aria-hidden /> Updating
          </span>
        ) : null}
        {children}
      </div>
    </>
  );
}
