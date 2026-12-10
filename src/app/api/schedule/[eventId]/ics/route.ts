import { apiRoute } from "@/server/auth/api";
import { eventCalendar } from "@/server/services/calendar-feed";

/** "Add to calendar": one event as an .ics download (session; same visibility as the event). */
export const GET = apiRoute<{ eventId: string }>(async (_req, ctx, { eventId }) => {
  const { body, filename } = await eventCalendar(ctx, eventId);
  return new Response(body, {
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename.replace(/[^A-Za-z0-9._ -]/g, "_")}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
});
