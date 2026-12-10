import { NextResponse } from "next/server";
import { apiRoute } from "@/server/auth/api";
import { listMyPushDevices, registerPushDevice, unregisterPushDevice } from "@/server/services/push";
import { readJson, withZod } from "../_json";

export const runtime = "nodejs";
const noStore = { "Cache-Control": "private, no-store" };

/** My active push devices in this org (no tokens). */
export const GET = apiRoute(async (_req, ctx) => NextResponse.json({ devices: await listMyPushDevices(ctx) }, { headers: noStore }));

/**
 * Register / refresh this device: { platform: "ios"|"android"|"web", token, keys?: {p256dh, auth},
 * appVersion?, label?, previousToken? }. Idempotent (called on every app launch).
 */
export const POST = apiRoute(async (req, ctx) =>
  withZod(async () => {
    const d = await registerPushDevice(ctx, (await readJson(req)) as never);
    return NextResponse.json({ ok: true, id: d.id, platform: d.platform }, { headers: noStore });
  }),
);

/** Switch push off for one of my devices: { platform, token, reason?: "signed_out" } or { id }. Idempotent. */
export const DELETE = apiRoute(async (req, ctx) => {
  const b = await readJson(req);
  const reason = b.reason === "signed_out" ? "signed_out" : "user";
  const n = typeof b.id === "string" ? await unregisterPushDevice(ctx, { id: b.id }, reason) : await unregisterPushDevice(ctx, { platform: String(b.platform ?? ""), token: String(b.token ?? "") }, reason);
  return NextResponse.json({ ok: true, disabled: n }, { headers: noStore });
});
