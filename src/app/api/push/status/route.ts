import { NextResponse } from "next/server";
import { apiRoute } from "@/server/auth/api";
import { pushStatus } from "@/server/services/push";

/** Which push platforms the server can send to (+ the public VAPID key). No secrets. */
export const GET = apiRoute(async () => NextResponse.json(pushStatus(), { headers: { "Cache-Control": "private, no-store" } }));
