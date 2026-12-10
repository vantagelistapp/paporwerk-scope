"use client";
import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Menu, X } from "lucide-react";
import { cn } from "@/components/ui/cn";
import { buttonClass } from "@/components/ui/button";
import { MARKETING_NAV } from "./content";
import { isStoreBlockedPath } from "@/lib/store-policy";

/** Accessible disclosure menu for small screens: Escape closes, focus returns to the toggle, closes on navigation. */
export function MobileMenu() {
  const [open, setOpen] = useState(false);
  const id = useId();
  const pathname = usePathname();
  const toggleRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [lastPath, setLastPath] = useState(pathname);
  if (pathname !== lastPath) {
    setLastPath(pathname);
    setOpen(false);
  }

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        toggleRef.current?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    panelRef.current?.querySelector<HTMLElement>("a")?.focus();
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <div className="lg:hidden">
      <button
        ref={toggleRef}
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((o) => !o)}
        className="inline-flex size-11 items-center justify-center rounded-xl text-text hover:bg-surface-2"
      >
        {open ? <X className="size-5" aria-hidden /> : <Menu className="size-5" aria-hidden />}
        <span className="sr-only">{open ? "Close menu" : "Open menu"}</span>
      </button>
      <div
        id={id}
        ref={panelRef}
        hidden={!open}
        className="absolute inset-x-0 top-full border-b border-border bg-bg shadow-pop"
      >
        <nav aria-label="Mobile" className="mx-auto max-w-6xl px-5 pt-2 pb-6 sm:px-8">
          <ul className="divide-y divide-border">
            {MARKETING_NAV.map((n) => (
              <li key={n.href} className={isStoreBlockedPath(n.href) ? "store-web" : undefined}>
                <Link
                  href={n.href}
                  aria-current={pathname === n.href ? "page" : undefined}
                  className={cn("flex h-13 items-center text-[17px] font-medium", pathname === n.href ? "text-brand" : "text-text")}
                >
                  {n.label}
                </Link>
              </li>
            ))}
          </ul>
          <div className="mt-5 grid grid-cols-2 gap-3">
            <Link href="/login" className={buttonClass("secondary", "lg")}>Log in</Link>
            <Link href="/register" className={buttonClass("primary", "lg")}>Start free</Link>
          </div>
        </nav>
      </div>
    </div>
  );
}
