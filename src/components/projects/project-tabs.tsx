"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import { cn } from "@/components/ui/cn";

const TABS = [
  { seg: "", label: "Overview" },
  { seg: "/capture", label: "Capture" },
  { seg: "/scope", label: "Scope" },
  { seg: "/photos", label: "Photos" },
  { seg: "/pricing", label: "Pricing" },
  { seg: "/punch", label: "Punch list" },
  { seg: "/change-orders", label: "Change orders" },
  { seg: "/documents", label: "Documents" },
  { seg: "/activity", label: "Activity" },
] as const;

/** Sticky, horizontally scrollable project tab bar. Keeps the active tab in view. */
export function ProjectTabs({ projectId }: { projectId: string }) {
  const path = usePathname();
  const base = `/app/projects/${projectId}`;
  const activeRef = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [path]);
  return (
    <nav aria-label="Project sections" className="no-print sticky top-0 z-30 -mx-4 mb-5 border-b border-border bg-bg/95 backdrop-blur sm:-mx-6 lg:-mx-10">
      <ul className="flex gap-1 overflow-x-auto px-4 [scrollbar-width:none] sm:px-6 lg:px-10 [&::-webkit-scrollbar]:hidden">
        {TABS.map((t) => {
          const href = base + t.seg;
          const active = t.seg === "" ? path === base : path === href || path.startsWith(href + "/");
          return (
            <li key={t.label} className="shrink-0">
              <Link
                ref={active ? activeRef : undefined}
                href={href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "relative flex h-12 items-center px-3 text-[15px] font-medium transition-colors",
                  active ? "text-brand after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:rounded-full after:bg-brand" : "text-muted hover:text-text",
                )}
              >
                {t.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
