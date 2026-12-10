import { NextResponse } from "next/server";
import { apiRoute } from "@/server/auth/api";
import { sendTestNotification } from "@/server/services/push";

export const runtime = "nodejs";

/** Sends myself a test notification (inbox + every active device). Rate-limited. */
export const POST = apiRoute(async (_req, ctx) => NextResponse.json(await sendTestNotification(ctx), { headers: { "Cache-Control": "private, no-store" } }));
