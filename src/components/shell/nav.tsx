"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Home, Folder, FileText, LayoutGrid, Plus, Receipt, UsersRound, Bell, CalendarDays, Activity, BarChart3 } from "lucide-react";
import { cn } from "@/components/ui/cn";
import { Logo } from "@/components/brand/logo";
import { CountBadge, useUnreadCount } from "@/components/schedule/notification-bell";

const items = [
  { href: "/app", label: "Home", icon: Home, exact: true },
  { href: "/app/projects", label: "Projects", icon: Folder },
  { href: "/app/capture", label: "Capture", icon: Plus, capture: true },
  { href: "/app/documents", label: "Reports", icon: FileText },
  { href: "/app/more", label: "More", icon: LayoutGrid },
] as const;

function isActive(path: string, href: string, exact?: boolean) {
  return exact ? path === href : path === href || path.startsWith(href + "/");
}

/** Mobile bottom navigation. Capture is always one tap away. */
/**
 * Task screens (new project, anything inside a project, a report) are full-screen flows in the
 * mockup with their own back/close bar, so the tab bar only shows on the top-level screens.
 */
export function hidesBottomNav(path: string) {
  return /^\/app\/projects\/[^/]+/.test(path) || /^\/app\/documents\/[^/]+/.test(path) || /^\/app\/invoices\/[^/]+/.test(path) || /^\/app\/schedule\/[^/]+/.test(path) || path.startsWith("/app/notifications") || path.startsWith("/app/capture") || path.startsWith("/app/more/account/delete");
}

/** Field techs have no Reports (documents carry prices): that tab becomes their Schedule. */
const fieldItems = items.map((i) => (i.href === "/app/documents" ? { href: "/app/schedule", label: "Schedule", icon: CalendarDays } : i));

export function BottomNav({ showReports = true }: { showReports?: boolean }) {
  const path = usePathname();
  if (hidesBottomNav(path)) return null;
  const list = showReports ? items : fieldItems;
  return (
    <nav data-bottom-nav aria-label="Primary" className="no-print fixed inset-x-0 bottom-0 z-40 border-t border-border bg-bg/95 backdrop-blur pb-safe lg:hidden">
      <ul className="mx-auto grid max-w-lg grid-cols-5">
        {list.map((it) => {
          const active = isActive(path, it.href, "exact" in it ? it.exact : false);
          const Icon = it.icon;
          if ("capture" in it) {
            return (
              <li key={it.href} className="flex justify-center">
                <Link href={it.href} aria-label="Capture" className="-mt-6 flex size-16 flex-col items-center justify-center rounded-full bg-brand bg-cta text-brand-fg shadow-glow ring-[5px] ring-bg active:scale-95 transition">
                  <Icon className="size-8" strokeWidth={2.4} />
                </Link>
              </li>
            );
          }
          return (
            <li key={it.href}>
              <Link href={it.href} aria-current={active ? "page" : undefined} className={cn("flex h-16 flex-col items-center justify-center gap-1 pt-0.5 text-[11px] font-medium transition-colors", active ? "text-brand" : "text-muted hover:text-text")}>
                <Icon className="size-[22px]" strokeWidth={active ? 2.4 : 2} />
                {it.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

const sideExtra = [
  { href: "/app/schedule", label: "Schedule", icon: CalendarDays },
  { href: "/app/invoices", label: "Invoices", icon: Receipt },
  { href: "/app/reports", label: "Business reports", icon: BarChart3 },
  { href: "/app/properties", label: "Clients & Sites", icon: UsersRound },
  { href: "/app/activity", label: "Activity", icon: Activity },
  { href: "/app/notifications", label: "Notifications", icon: Bell, badge: true },
];

/** Desktop sidebar: dark surface, glowing cyan Capture button, brand-tinted active row. */
export function SideNav({ orgName, userName, showReports = true, showBusinessReports = false }: { orgName: string; userName: string; showReports?: boolean; showBusinessReports?: boolean }) {
  const path = usePathname();
  const unread = useUnreadCount();
  const links = [...items.filter((i) => !("capture" in i)).slice(0, 3), ...sideExtra, items[4]].filter(
    (i) => (showReports || (i.href !== "/app/documents" && i.href !== "/app/properties" && i.href !== "/app/invoices")) && (showBusinessReports || i.href !== "/app/reports"),
  );
  return (
    <aside className="no-print sticky top-0 hidden h-dvh w-64 shrink-0 flex-col border-r border-border bg-surface/60 lg:flex">
      <div className="px-5 pb-4 pt-6"><Link href="/app" aria-label="PAPORWERK Scope home"><Logo /></Link></div>
      <div className="px-4">
        <Link href="/app/capture" className="mb-5 flex h-12 items-center justify-center gap-2 rounded-xl bg-brand bg-cta font-semibold text-brand-fg shadow-glow transition hover:brightness-110">
          <Plus className="size-5" strokeWidth={2.5} /> Capture
        </Link>
      </div>
      <nav aria-label="Primary" className="flex-1 space-y-1 px-3">
        {links.map((it) => {
          const active = isActive(path, it.href, "exact" in it ? (it as { exact?: boolean }).exact : false);
          const Icon = it.icon;
          return (
            <Link
              key={it.href}
              href={it.href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "relative flex h-11 items-center gap-3 rounded-xl px-3 text-[15px] font-medium transition-colors",
                active ? "bg-brand-soft text-brand before:absolute before:inset-y-2.5 before:-left-3 before:w-1 before:rounded-r-full before:bg-brand" : "text-muted hover:bg-surface-2 hover:text-text",
              )}
            >
              <Icon className="size-5" strokeWidth={active ? 2.3 : 2} /> <span className="flex-1">{it.label}</span>
              {"badge" in it && it.badge ? <CountBadge n={unread} /> : null}
            </Link>
          );
        })}
      </nav>
      <Link href="/app/more/account" className="mx-3 mb-3 flex items-center gap-3 rounded-xl border border-border bg-surface px-3 py-3 text-sm hover:bg-surface-2">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-brand-soft font-semibold text-brand" aria-hidden>{(userName.trim()[0] ?? "?").toUpperCase()}</span>
        <span className="min-w-0">
          <span className="block truncate font-medium">{userName}</span>
          <span className="block truncate text-muted">{orgName}</span>
        </span>
      </Link>
    </aside>
  );
}
