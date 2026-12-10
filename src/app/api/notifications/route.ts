import { after, NextResponse } from "next/server";
import { apiRoute } from "@/server/auth/api";
import { unreadCount } from "@/server/services/notifications";
import { kickReminderSweep } from "@/server/services/schedule";

/** Unread count for the bell (polled by NotificationBell). Also nudges the reminder sweep. */
export const GET = apiRoute(async (_req, ctx) => {
  after(kickReminderSweep);
  return NextResponse.json({ unread: await unreadCount(ctx) }, { headers: { "Cache-Control": "private, no-store" } });
});
