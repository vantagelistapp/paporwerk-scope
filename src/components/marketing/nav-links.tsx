"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/components/ui/cn";
import { MARKETING_NAV } from "./content";
import { isStoreBlockedPath } from "@/lib/store-policy";

export function NavLinks() {
  const pathname = usePathname();
  return (
    <ul className="flex items-center gap-1">
      {MARKETING_NAV.map((n) => {
        const active = pathname === n.href || pathname.startsWith(`${n.href}/`);
        return (
          <li key={n.href} className={isStoreBlockedPath(n.href) ? "store-web" : undefined}>
            <Link
              href={n.href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "inline-flex h-10 items-center rounded-lg px-3 text-[15px] font-medium transition-colors",
                active ? "text-text" : "text-muted hover:text-text",
              )}
            >
              {n.label}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
