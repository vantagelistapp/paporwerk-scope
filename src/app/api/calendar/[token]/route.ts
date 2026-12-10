import { NextResponse, type NextRequest } from "next/server";
import { feedCalendar, hashFeedToken } from "@/server/services/calendar-feed";
import { rateLimit } from "@/server/auth/rate-limit";

/**
 * Private calendar subscription: GET /api/calendar/<token>.ics (no session — the unguessable,
 * revocable token is the credential). Unknown / revoked tokens answer 404.
 */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const raw = (await params).token;
  const token = raw.endsWith(".ics") ? raw.slice(0, -4) : raw;
  if (!(await rateLimit(`calendar-feed:${hashFeedToken(token).slice(0, 32)}`, 120, 3600_000))) {
    return new NextResponse("Too many requests", { status: 429, headers: { "Retry-After": "3600" } });
  }
  const body = await feedCalendar(token);
  if (!body) return new NextResponse("Calendar not found", { status: 404, headers: { "Cache-Control": "no-store" } });
  return new NextResponse(body, {
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": 'inline; filename="schedule.ics"',
      "Cache-Control": "private, max-age=300",
      "X-Content-Type-Options": "nosniff",
      "X-Robots-Tag": "noindex",
      "Referrer-Policy": "no-referrer",
    },
  });
}
