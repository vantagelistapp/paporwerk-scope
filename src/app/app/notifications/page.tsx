import { after } from "next/server";
import Link from "next/link";
import { Bell, BellRing, CalendarCheck2, CalendarClock, CalendarX2, CircleDollarSign, FileSignature, FileX2, Settings2, UserMinus, UserPlus } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { EmptyState } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { ScreenBar } from "@/components/documents/screen-bar";
import { MarkAllRead } from "@/components/schedule/mark-all-read";
import { relativeTime } from "@/components/projects/format";
import { requireSession } from "@/server/auth/session";
import { listNotifications, unreadCount } from "@/server/services/notifications";
import { kickReminderSweep } from "@/server/services/schedule";

export const metadata = { title: "Notifications" };

const KIND_ICON: Record<string, { icon: LucideIcon; tone: string }> = {
  "schedule.assigned": { icon: CalendarCheck2, tone: "bg-brand-soft text-brand" },
  "schedule.reminder": { icon: BellRing, tone: "bg-warning-soft text-warning" },
  "schedule.changed": { icon: CalendarClock, tone: "bg-info-soft text-info" },
  "schedule.cancelled": { icon: CalendarX2, tone: "bg-danger-soft text-danger" },
  "schedule.unassigned": { icon: UserMinus, tone: "bg-surface-2 text-muted" },
  "signature.signed": { icon: FileSignature, tone: "bg-success-soft text-success" },
  "signature.change_order_signed": { icon: FileSignature, tone: "bg-success-soft text-success" },
  "signature.declined": { icon: FileX2, tone: "bg-danger-soft text-danger" },
  "signature.change_order_declined": { icon: FileX2, tone: "bg-danger-soft text-danger" },
  "invoice.paid": { icon: CircleDollarSign, tone: "bg-success-soft text-success" },
  "invoice.payment": { icon: CircleDollarSign, tone: "bg-brand-soft text-brand" },
  "invoice.payment_online": { icon: CircleDollarSign, tone: "bg-brand-soft text-brand" },
  "team.joined": { icon: UserPlus, tone: "bg-accent-soft text-accent" },
  "system.test": { icon: BellRing, tone: "bg-brand-soft text-brand" },
};

export default async function NotificationsPage() {
  const { ctx } = await requireSession();
  after(kickReminderSweep);
  const [items, unread] = await Promise.all([listNotifications(ctx, { limit: 100 }), unreadCount(ctx)]);
  return (
    <div className="mx-auto max-w-2xl">
      <ScreenBar
        back="/app"
        backLabel="Back to home"
        title="Notifications"
        right={
          <>
            {unread ? <MarkAllRead /> : null}
            <Link href="/app/more/notifications" aria-label="Notification settings" title="Notification settings" data-testid="notification-settings" className="flex size-11 items-center justify-center rounded-full text-text hover:bg-surface-2">
              <Settings2 className="size-6" />
            </Link>
          </>
        }
      />
      {items.length ? (
        <ul className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-surface shadow-card" data-testid="notification-list">
          {items.map((n) => {
            const k = KIND_ICON[n.kind] ?? { icon: Bell, tone: "bg-surface-2 text-muted" };
            return (
              <li key={n.id}>
                {/* Plain <a>: opening marks it read, so it must never be prefetched. */}
                <a href={`/app/notifications/${n.id}`} data-testid="notification" data-unread={n.readAt ? undefined : "1"} className={cn("flex min-h-16 items-start gap-3 px-4 py-3 hover:bg-surface-2/60", !n.readAt && "bg-brand-soft/25")}>
                  <span className={cn("flex size-10 shrink-0 items-center justify-center rounded-xl", k.tone)}><k.icon className="size-5" /></span>
                  <span className="min-w-0 flex-1">
                    <span className={cn("block text-[15px] leading-snug", n.readAt ? "font-medium" : "font-semibold")}>{n.title}</span>
                    {n.body ? <span className="mt-0.5 block text-sm leading-snug text-muted">{n.body}</span> : null}
                    <span className="mt-1 block text-xs text-subtle">{relativeTime(n.createdAt)}</span>
                  </span>
                  {!n.readAt && <span className="mt-2 size-2.5 shrink-0 rounded-full bg-brand" aria-label="Unread" />}
                </a>
              </li>
            );
          })}
        </ul>
      ) : (
        <EmptyState icon={<Bell />} title="No notifications yet" body="You'll hear here when you're scheduled or a visit changes, when a client signs, when a payment arrives and when someone joins your team." />
      )}
    </div>
  );
}
