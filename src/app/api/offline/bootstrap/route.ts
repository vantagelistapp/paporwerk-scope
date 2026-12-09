import { NextResponse } from "next/server";
import { apiRoute } from "@/server/auth/api";
import { offlineBootstrap } from "@/server/services/offline";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Per-user data for the offline capture shell (identity + recent projects with areas). The app
 * fetches it while online and stores it in IndexedDB; it is never cached by the service worker or
 * any HTTP cache.
 */
export const GET = apiRoute(async (_req, ctx) => NextResponse.json(await offlineBootstrap(ctx), { headers: { "Cache-Control": "private, no-store" } }));
