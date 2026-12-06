import Link from "next/link";
import type { ReactNode } from "react";
import { ChevronLeft, X } from "lucide-react";

/** Mockup-style screen top bar: back chevron (or X for modal-like screens), centered title, optional actions. */
export function ScreenTopBar({ title, back, close, actions }: { title: ReactNode; back?: string; close?: string; actions?: ReactNode }) {
  const href = close ?? back;
  return (
    <header className="relative mb-4 flex h-12 items-center justify-center">
      {href ? (
        <Link
          href={href}
          aria-label={close ? "Close" : "Back"}
          className="absolute top-1/2 left-0 -ml-2 flex size-11 -translate-y-1/2 items-center justify-center rounded-xl text-text hover:bg-surface-2"
        >
          {close ? <X className="size-6" /> : <ChevronLeft className="size-6" />}
        </Link>
      ) : null}
      <h1 className="max-w-[70%] truncate text-[17px] font-semibold tracking-tight text-text">{title}</h1>
      {actions ? <div className="absolute top-1/2 right-0 flex -translate-y-1/2 items-center gap-1">{actions}</div> : null}
    </header>
  );
}
