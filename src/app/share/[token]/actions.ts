"use server";
import { headers } from "next/headers";
import { toResult, type ActionResult } from "@/server/action";
import { rateLimit } from "@/server/auth/rate-limit";
import { AppError } from "@/server/errors";
import { submitAcknowledgment } from "@/server/services/sharing";
import type { AckResponse } from "@/lib/contracts/document";

export async function submitAcknowledgmentAction(
  token: string,
  input: { signerName: string; signerEmail: string; response: AckResponse; comment: string; snapshotSha256: string },
): Promise<ActionResult<{ statementShown: string; createdAt: string; response: string }>> {
  return toResult(async () => {
    const h = await headers();
    const ip = h.get("x-forwarded-for")?.split(",")[0]?.trim() ?? h.get("x-real-ip") ?? null;
    if (!rateLimit(`share-ack:${ip ?? "unknown"}`, 10, 10 * 60_000)) throw new AppError("limit", "Too many attempts. Please wait a few minutes and try again.");
    const a = await submitAcknowledgment(token, input, { ip, userAgent: h.get("user-agent") });
    return { statementShown: a.statementShown, createdAt: a.createdAt.toISOString(), response: a.response };
  });
}
