import { NextResponse } from "next/server";
import { apiRoute } from "@/server/auth/api";
import { isMyDeviceActive } from "@/server/services/push";
import { readJson } from "../../_json";

export const runtime = "nodejs";

/** Is this device's token registered and active for me? { platform, token } → { active }. (POST: tokens stay out of URLs and logs.) */
export const POST = apiRoute(async (req, ctx) => {
  const b = await readJson(req);
  const active = await isMyDeviceActive(ctx, String(b.platform ?? ""), String(b.token ?? ""));
  return NextResponse.json({ active }, { headers: { "Cache-Control": "private, no-store" } });
});
