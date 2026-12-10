import { NextResponse, type NextRequest } from "next/server";
import { getSession } from "@/server/auth/session";
import { openNotification } from "@/server/services/notifications";

/** Open a notification: mark it read, then go to its target (or back to the inbox). */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const s = await getSession();
  if (!s) return NextResponse.redirect(new URL("/login", req.url));
  const link = await openNotification(s.ctx, (await params).id);
  return NextResponse.redirect(new URL(link ?? "/app/notifications", req.url), 303);
}
