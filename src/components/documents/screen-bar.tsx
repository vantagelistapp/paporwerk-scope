import Link from "next/link";
import type { ReactNode } from "react";
import { ChevronLeft, X } from "lucide-react";
import { cn } from "@/components/ui/cn";

/** Mockup-style screen top bar: back chevron (or X) at left, centered title, optional actions at right. */
export function ScreenBar({ back, close, backLabel = "Back", title, right, className }: { back?: string; close?: string; backLabel?: string; title: ReactNode; right?: ReactNode; className?: string }) {
  const href = back ?? close;
  return (
    <div className={cn("mb-4 grid h-12 grid-cols-[2.75rem_minmax(0,1fr)_2.75rem] items-center gap-1 lg:mb-6", right && "grid-cols-[5.5rem_minmax(0,1fr)_5.5rem]", className)}>
      <div>
        {href ? (
          <Link href={href} aria-label={close ? "Close" : backLabel} className="-ml-2 flex size-11 items-center justify-center rounded-full text-text hover:bg-surface-2">
            {close ? <X className="size-6" /> : <ChevronLeft className="size-7" strokeWidth={1.75} />}
          </Link>
        ) : null}
      </div>
      <h1 className="truncate text-center text-[17px] font-semibold tracking-tight text-text">{title}</h1>
      <div className="flex justify-end gap-1">{right}</div>
    </div>
  );
}
