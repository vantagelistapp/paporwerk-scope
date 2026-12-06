import Link from "next/link";
import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/components/ui";

/** Mockup list row: outline icon, label, right-aligned meta, chevron. */
export function HomeRow({ href, icon, label, meta, metaClassName }: { href: string; icon: ReactNode; label: ReactNode; meta?: ReactNode; metaClassName?: string }) {
  return (
    <Link href={href} className="flex min-h-[60px] items-center gap-3.5 rounded-2xl border border-border bg-surface px-4 shadow-card transition-colors hover:border-border-strong hover:bg-surface-2/60 active:scale-[0.995]">
      <span className="flex shrink-0 text-muted [&>svg]:size-[22px]" aria-hidden>{icon}</span>
      <span className="min-w-0 flex-1 truncate text-[16px] font-semibold">{label}</span>
      {meta != null && <span className={cn("flex shrink-0 items-center text-sm text-muted tabular", metaClassName)}>{meta}</span>}
      <ChevronRight className="size-5 shrink-0 text-subtle" aria-hidden />
    </Link>
  );
}
