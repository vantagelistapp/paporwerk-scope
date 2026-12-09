"use client";
import Link from "next/link";
import { useMemo, useState } from "react";
import { ChevronRight, Clock, Search, X } from "lucide-react";
import { cn } from "@/components/ui/cn";
import { TradeIcon } from "@/components/scope/trade-chip";
import { TEMPLATE_GROUPS, groupLabel } from "@/lib/templates/system";
import type { ClientTemplate } from "./types";

type Chip = "all" | "recent" | "yours" | (typeof TEMPLATE_GROUPS)[number]["id"];

/**
 * Browse templates by trade: search box, horizontally scrolling trade chips, grouped list.
 * Rows link (`href`) or call `onSelect` (inside sheets).
 */
export function TemplateLibrary({ templates, recentIds = [], hrefPrefix, onSelect, compact }: {
  templates: ClientTemplate[];
  recentIds?: string[];
  /** Rows link to `${hrefPrefix}${id}` (usable from Server Components). */
  hrefPrefix?: string;
  onSelect?: (t: ClientTemplate) => void;
  compact?: boolean;
}) {
  const [chip, setChip] = useState<Chip>("all");
  const [q, setQ] = useState("");
  const recent = useMemo(() => recentIds.map((id) => templates.find((t) => t.id === id)).filter((t): t is ClientTemplate => !!t), [recentIds, templates]);
  const chips = useMemo(() => {
    const out: { id: Chip; label: string; n: number }[] = [{ id: "all", label: "All", n: templates.length }];
    if (recent.length) out.push({ id: "recent", label: "Recent", n: recent.length });
    const own = templates.filter((t) => !t.system).length;
    if (own) out.push({ id: "yours", label: "Yours", n: own });
    for (const g of TEMPLATE_GROUPS) {
      const n = templates.filter((t) => t.group === g.id).length;
      if (n) out.push({ id: g.id, label: g.label, n });
    }
    return out;
  }, [templates, recent]);

  const needle = q.trim().toLowerCase();
  const matches = (t: ClientTemplate) =>
    !needle || t.name.toLowerCase().includes(needle) || groupLabel(t.group).toLowerCase().includes(needle) || (t.description ?? "").toLowerCase().includes(needle)
    || t.items.some((i) => i.proposedAction.toLowerCase().includes(needle));

  const sections: { key: string; title: string; items: ClientTemplate[] }[] = [];
  if (chip === "recent") sections.push({ key: "recent", title: "Recently used", items: recent.filter(matches) });
  else if (chip === "yours") sections.push({ key: "yours", title: "Your company templates", items: templates.filter((t) => !t.system && matches(t)) });
  else if (chip !== "all") sections.push({ key: chip, title: groupLabel(chip), items: templates.filter((t) => t.group === chip && matches(t)) });
  else {
    if (!needle && recent.length) sections.push({ key: "recent", title: "Recently used", items: recent });
    for (const g of TEMPLATE_GROUPS) sections.push({ key: g.id, title: g.label, items: templates.filter((t) => t.group === g.id && matches(t)) });
  }
  const visible = sections.filter((s) => s.items.length);

  return (
    <div>
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-3.5 size-5 -translate-y-1/2 text-subtle" />
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); /* never submits a surrounding form */ }}
          placeholder="Search templates or line items"
          aria-label="Search templates"
          className="h-12 w-full rounded-xl border border-border bg-surface pr-11 pl-11 text-[16px] shadow-card placeholder:text-subtle focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/20 focus-visible:outline-none"
        />
        {q ? (
          <button type="button" aria-label="Clear search" onClick={() => setQ("")} className="absolute top-1/2 right-1 flex size-11 -translate-y-1/2 items-center justify-center rounded-lg text-muted">
            <X className="size-4" />
          </button>
        ) : null}
      </div>
      <div role="tablist" aria-label="Trades" className={cn("-mx-4 mt-3 flex gap-2 overflow-x-auto px-4 pb-1 [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:px-0", compact && "sm:flex-nowrap")}>
        {chips.map((c) => (
          <button
            key={c.id}
            type="button"
            role="tab"
            aria-selected={chip === c.id}
            onClick={() => setChip(c.id)}
            className={cn(
              "inline-flex h-11 shrink-0 items-center gap-1.5 rounded-full border px-4 text-sm font-medium whitespace-nowrap transition-colors",
              chip === c.id ? "border-brand bg-brand-soft text-brand" : "border-border bg-surface text-text hover:bg-surface-2",
            )}
          >
            {c.id === "recent" ? <Clock className="size-3.5" /> : null}
            {c.label}
            <span className="tabular text-xs text-muted">{c.n}</span>
          </button>
        ))}
      </div>

      <div className="mt-4 space-y-5">
        {visible.length === 0 ? <p className="rounded-xl border border-dashed border-border-strong px-4 py-8 text-center text-sm text-muted">No templates match “{q}”.</p> : null}
        {visible.map((s) => (
          <section key={s.key}>
            <h3 className="mb-2 text-xs font-semibold tracking-wide text-muted uppercase">{s.title}</h3>
            <ul className="space-y-2">
              {s.items.map((t) => <TemplateRow key={`${s.key}:${t.id}`} t={t} href={hrefPrefix ? `${hrefPrefix}${t.id}` : undefined} onSelect={onSelect} />)}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}

function TemplateRow({ t, href, onSelect }: { t: ClientTemplate; href?: string; onSelect?: (t: ClientTemplate) => void }) {
  const body = (
    <>
      <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-surface-2 text-brand">
        <TradeIcon trade={t.trade} className="size-5" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[15px] font-semibold">{t.name}</span>
        <span className="block truncate text-sm text-muted">
          {t.items.length} items · {t.system ? "Built-in" : "Your company"}
          {t.useCount ? ` · used ${t.useCount}×` : ""}
        </span>
      </span>
      <ChevronRight className="size-5 shrink-0 text-subtle" />
    </>
  );
  const cls = "flex min-h-16 w-full items-center gap-3 rounded-2xl border border-border bg-surface px-3.5 py-2.5 text-left shadow-card hover:border-border-strong";
  return (
    <li>
      {href ? <Link href={href} className={cls}>{body}</Link> : <button type="button" className={cls} onClick={() => onSelect?.(t)}>{body}</button>}
    </li>
  );
}
