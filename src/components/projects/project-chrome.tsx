"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState, type ReactNode } from "react";
import {
  Activity, ArrowLeft, Camera, ChevronLeft, ChevronRight, ClipboardList, DollarSign, FilePenLine, FileText, Footprints, Images, Info, Layers, ListChecks, Mic,
  CalendarDays, MoreHorizontal, Receipt, Table2, X,
} from "lucide-react";
import { cn } from "@/components/ui/cn";
import { Sheet } from "./sheet";

const SECTION_TITLES: Record<string, string> = {
  capture: "Capture",
  scope: "Edit scope",
  photos: "Photos",
  pricing: "Pricing",
  punch: "Punch list",
  "change-orders": "Change orders",
  invoices: "Estimates & invoices",
  schedule: "Schedule",
  documents: "Documents & reports",
  activity: "Activity",
};
const NESTED_TITLES: Record<string, string> = { photos: "Photo", "change-orders": "Change order", documents: "Document", scope: "Scope item" };
const LEAF_TITLES: Record<string, string> = { annotate: "Annotate photo" };

/**
 * Routes that draw their own mockup-style top bar (back chevron + title + actions), so the
 * project layout renders nothing above them: the capture screens (capture lane's ScreenTopBar),
 * the scope item screen and the manual add screen.
 */
function ownsTopBar(rest: string[]) {
  return rest[0] === "capture" || (rest[0] === "scope" && rest.length >= 2);
}

type View = "menu" | "overview" | "walkthroughs" | "areas";

/**
 * Per-screen project header. On the project root it is the mockup bar (X back to projects,
 * centered project name, ⋯ menu). On sub-pages it is a compact bar (back to parent + title + ⋯).
 * The ⋯ menu is a sheet with the project overview and every project section.
 */
export function ProjectChrome({ projectId, name, overview, walkthroughs, areas, counts, hiddenSections = [] }: {
  projectId: string;
  name: string;
  /** Sections the viewer may not open (e.g. pricing, change-orders, documents for field techs). */
  hiddenSections?: string[];
  overview: ReactNode;
  walkthroughs: ReactNode;
  areas: ReactNode;
  counts: { areas: number; walkthroughs: number };
}) {
  const path = usePathname();
  const base = `/app/projects/${projectId}`;
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<View>("menu");
  const [seenPath, setSeenPath] = useState(path);
  if (seenPath !== path) {
    // Navigated from inside the sheet: close it.
    setSeenPath(path);
    setOpen(false);
    setView("menu");
  }
  const close = () => {
    setOpen(false);
    setView("menu");
  };

  const rest = path.startsWith(base) ? path.slice(base.length).split("/").filter(Boolean) : [];
  if (ownsTopBar(rest)) return null;
  const isRoot = rest.length === 0;

  let title = name;
  let backHref = "/app/projects";
  let backLabel = "Back to projects";
  if (!isRoot) {
    const last = rest[rest.length - 1];
    title = LEAF_TITLES[last] ?? (rest.length === 1 ? SECTION_TITLES[rest[0]] : NESTED_TITLES[rest[0]]) ?? SECTION_TITLES[rest[0]] ?? name;
    backHref = `${base}${rest.length > 1 ? `/${rest.slice(0, -1).join("/")}` : ""}`;
    backLabel = rest.length > 1 ? `Back to ${SECTION_TITLES[rest[0]] ?? "section"}` : `Back to ${name}`;
  }

  const links = [
    { href: `${base}/capture`, label: "Capture", icon: Mic },
    { href: `${base}/schedule`, label: "Schedule", icon: CalendarDays },
    { href: `${base}/pricing`, label: "Pricing", icon: DollarSign },
    { href: `${base}/punch`, label: "Punch list", icon: ListChecks },
    { href: `${base}/change-orders`, label: "Change orders", icon: FilePenLine },
    { href: `${base}/invoices`, label: "Estimates & invoices", icon: Receipt },
    { href: `${base}/documents`, label: "Documents & reports", icon: FileText },
    { href: `${base}/activity`, label: "Activity", icon: Activity },
    { href: `${base}/scope`, label: "Edit scope (table)", icon: Table2 },
    { href: `${base}/photos`, label: "Manage photos", icon: Images },
  ].filter((l) => !hiddenSections.includes(l.href.slice(base.length + 1)));
  const row = "flex min-h-13 w-full items-center gap-3 px-4 py-3 text-left text-[15px] hover:bg-surface-2";

  return (
    <>
      <header className="no-print sticky top-0 z-30 -mx-4 -mt-5 mb-4 border-b border-border/60 bg-bg/95 backdrop-blur sm:-mx-6 lg:-mx-10 lg:-mt-8">
        <div className="mx-auto grid h-14 max-w-3xl grid-cols-[3rem_1fr_3rem] items-center px-2 sm:px-4">
          <Link href={backHref} aria-label={backLabel} className="flex size-11 items-center justify-center rounded-xl text-text hover:bg-surface-2">
            {isRoot ? <X className="size-6" /> : <ChevronLeft className="size-6" />}
          </Link>
          <div className="min-w-0 text-center">
            <h1 className="truncate text-[17px] font-semibold text-text">{title}</h1>
            {!isRoot && <p className="truncate text-xs text-muted">{name}</p>}
          </div>
          <button type="button" onClick={() => setOpen(true)} aria-label="Project menu" aria-haspopup="dialog"
            className="flex size-11 items-center justify-center justify-self-end rounded-xl text-text hover:bg-surface-2">
            <MoreHorizontal className="size-6" />
          </button>
        </div>
      </header>

      <Sheet open={open} onClose={close} title={view === "menu" ? name : view === "overview" ? "Project details" : view === "areas" ? "Areas" : "Walkthroughs"}>
        {view !== "menu" ? (
          <div className="space-y-4">
            <button type="button" onClick={() => setView("menu")} className="-ml-1 inline-flex h-9 items-center gap-1 rounded-lg pr-2 text-sm text-muted hover:text-text">
              <ArrowLeft className="size-4" /> Menu
            </button>
            {view === "overview" ? overview : view === "areas" ? areas : walkthroughs}
          </div>
        ) : (
          <div className="space-y-4">
            <ul className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-surface">
              <li>
                <button type="button" className={row} onClick={() => setView("overview")}>
                  <Info className="size-5 text-muted" /> <span className="flex-1">Overview & details</span> <ChevronRight className="size-4 text-subtle" />
                </button>
              </li>
              <li>
                <Link href={base} className={cn(row, isRoot && "text-brand")} onClick={close}>
                  <ClipboardList className="size-5 text-muted" /> <span className="flex-1">Items, photos & notes</span> <ChevronRight className="size-4 text-subtle" />
                </Link>
              </li>
              <li>
                <button type="button" className={row} onClick={() => setView("areas")}>
                  <Layers className="size-5 text-muted" /> <span className="flex-1">Areas</span>
                  <span className="text-sm text-muted">{counts.areas}</span> <ChevronRight className="size-4 text-subtle" />
                </button>
              </li>
              <li>
                <button type="button" className={row} onClick={() => setView("walkthroughs")}>
                  <Footprints className="size-5 text-muted" /> <span className="flex-1">Walkthroughs</span>
                  <span className="text-sm text-muted">{counts.walkthroughs}</span> <ChevronRight className="size-4 text-subtle" />
                </button>
              </li>
            </ul>
            <ul className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-surface">
              {links.map((l) => {
                const active = path === l.href || path.startsWith(`${l.href}/`);
                return (
                  <li key={l.href}>
                    <Link href={l.href} className={cn(row, active && "text-brand")} onClick={close} aria-current={active ? "page" : undefined}>
                      <l.icon className={cn("size-5", active ? "text-brand" : "text-muted")} /> <span className="flex-1">{l.label}</span>
                      <ChevronRight className="size-4 text-subtle" />
                    </Link>
                  </li>
                );
              })}
            </ul>
            <Link href={`${base}/capture`} onClick={close}
              className="flex h-12 items-center justify-center gap-2 rounded-xl bg-brand bg-cta font-semibold text-brand-fg shadow-glow">
              <Camera className="size-5" /> Capture on site
            </Link>
          </div>
        )}
      </Sheet>
    </>
  );
}
