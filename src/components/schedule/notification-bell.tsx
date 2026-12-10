"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { Bell } from "lucide-react";
import { cn } from "@/components/ui/cn";

/** Unread count, refreshed on navigation, on focus and every minute. Shared by every bell. */
export function useUnreadCount(initial = 0) {
  const path = usePathname();
  const [n, setN] = useState(initial);
  useEffect(() => {
    let alive = true;
    const load = () =>
      fetch("/api/notifications", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((j: { unread?: number } | null) => {
          if (alive && j && typeof j.unread === "number") setN(j.unread);
        })
        .catch(() => undefined);
    load();
    const t = setInterval(load, 60_000);
    const onFocus = () => document.visibilityState === "visible" && load();
    document.addEventListener("visibilitychange", onFocus);
    // Fired by the service worker (web push) and the native shell when a push arrives.
    window.addEventListener("scope:notifications-changed", load);
    const onSw = (e: MessageEvent) => e.data?.type === "PUSH_RECEIVED" && load();
    navigator.serviceWorker?.addEventListener("message", onSw);
    return () => {
      alive = false;
      clearInterval(t);
      document.removeEventListener("visibilitychange", onFocus);
      window.removeEventListener("scope:notifications-changed", load);
      navigator.serviceWorker?.removeEventListener("message", onSw);
    };
  }, [path]);
  return n;
}

export function CountBadge({ n, className }: { n: number; className?: string }) {
  if (n <= 0) return null;
  return (
    <span data-testid="unread-count" className={cn("inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-danger px-1.5 text-[11px] leading-none font-semibold text-white tabular", className)}>
      {n > 99 ? "99+" : n}
    </span>
  );
}

/** Header bell → /app/notifications with an unread badge. */
export function NotificationBell({ initial = 0, className }: { initial?: number; className?: string }) {
  const n = useUnreadCount(initial);
  return (
    <Link href="/app/notifications" aria-label={n ? `Notifications, ${n} unread` : "Notifications"} data-testid="notification-bell" className={cn("relative flex size-11 items-center justify-center rounded-xl text-text hover:bg-surface-2", className)}>
      <Bell className="size-6" />
      <CountBadge n={n} className="absolute top-1 right-0.5 ring-2 ring-bg" />
    </Link>
  );
}
