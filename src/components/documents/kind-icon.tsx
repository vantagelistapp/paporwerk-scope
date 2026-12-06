import { Calculator, ClipboardCheck, ClipboardList, Columns2, FilePen, FileText, Footprints, Images, ListChecks, TrendingUp, type LucideIcon } from "lucide-react";
import { cn } from "@/components/ui/cn";

const ICONS: Record<string, LucideIcon> = {
  scope_of_work: ClipboardList,
  condition_report: ClipboardCheck,
  walkthrough_report: Footprints,
  punch_list: ListChecks,
  change_order: FilePen,
  progress_report: TrendingUp,
  before_after: Columns2,
  photo_package: Images,
  estimate: Calculator,
};

/** Outline icon tile for a document kind (neutral, cyan stroke). */
export function KindIcon({ kind, className }: { kind: string; className?: string }) {
  const Icon = ICONS[kind] ?? FileText;
  return (
    <span className={cn("flex size-11 shrink-0 items-center justify-center rounded-xl border border-border bg-surface-2 text-brand", className)}>
      <Icon className="size-5" strokeWidth={1.75} />
    </span>
  );
}

/** Colored file-type badge like the mockup's export rows (PDF red, CSV green, DOCX blue, ZIP neutral image). */
export function FileTypeBadge({ type, className }: { type: "pdf" | "csv" | "docx" | "zip"; className?: string }) {
  const tone = {
    pdf: "bg-red-600 text-white",
    csv: "bg-emerald-600 text-white",
    docx: "bg-blue-600 text-white",
    zip: "bg-surface-3 text-brand border border-border-strong",
  }[type];
  if (type === "zip")
    return (
      <span aria-hidden className={cn("flex size-11 shrink-0 items-center justify-center rounded-lg", tone, className)}>
        <Images className="size-5" strokeWidth={1.75} />
      </span>
    );
  return (
    <span aria-hidden className={cn("flex size-11 shrink-0 items-center justify-center rounded-lg text-[11px] font-bold tracking-wide", tone, className)}>
      {type.toUpperCase()}
    </span>
  );
}
