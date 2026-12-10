import { ScreenBar } from "@/components/documents/screen-bar";
import { FeedManager } from "@/components/schedule/feed-manager";
import { requirePermission } from "@/server/auth/session";
import { can } from "@/server/context";
import { getFeedStatus } from "@/server/services/calendar-feed";
import { getOrgTimeZone } from "@/server/services/schedule";
import { dayKey, fmtDay, fmtTime } from "@/lib/schedule/time";

export const metadata = { title: "Calendar subscription" };

export default async function SubscribePage() {
  const ctx = (await requirePermission("schedule.view")).ctx;
  const [feed, tz] = await Promise.all([getFeedStatus(ctx), getOrgTimeZone(ctx)]);
  // Formatted on the server in the company zone (no hydration drift between server and browser zones).
  const label = (d: Date) => `${fmtDay(dayKey(d, tz), { month: "short", day: "numeric", year: "numeric" })}, ${fmtTime(d, tz)}`;
  return (
    <div className="mx-auto max-w-2xl">
      <ScreenBar back="/app/schedule" backLabel="Back to schedule" title="Calendar subscription" />
      <FeedManager
        canAll={can(ctx, "schedule.feedAll")}
        feed={feed ? { scope: feed.scope, createdLabel: label(feed.createdAt), lastAccessedLabel: feed.lastAccessedAt ? label(feed.lastAccessedAt) : null } : null}
      />
    </div>
  );
}
