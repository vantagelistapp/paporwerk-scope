"use server";
import { headers } from "next/headers";
import { toResult, type ActionResult } from "@/server/action";
import { rateLimit } from "@/server/auth/rate-limit";
import { ipFromHeaders } from "@/server/auth/ip";
import { sha256 } from "@/server/auth/crypto";
import { AppError } from "@/server/errors";
import { declineSignature, recordSignatureView, signDocument } from "@/server/services/signatures";

/**
 * Public signing actions. Server Actions are POST-only and Next.js rejects cross-origin calls
 * (Origin must match Host), which is our CSRF defence; the capability is the unguessable token.
 * Rate-limited per IP and per token.
 */
async function guard(token: string) {
  const h = await headers();
  const ip = ipFromHeaders(h);
  const tokenKey = sha256(`sign-rl:${String(token).slice(0, 200)}`).slice(0, 32);
  if (!(await rateLimit(`sign-submit:${ip ?? "unknown"}`, 12, 10 * 60_000)) || !(await rateLimit(`sign-token:${tokenKey}`, 12, 10 * 60_000)))
    throw new AppError("limit", "Too many attempts. Please wait a few minutes and try again.");
  return { ip, userAgent: h.get("user-agent") };
}

export async function signDocumentAction(
  token: string,
  input: { typedName: string; consent: boolean; consentVersion: string; signature: string; snapshotSha256: string; timezone: string | null },
): Promise<ActionResult<{ signedAt: string }>> {
  return toResult(async () => {
    const meta = await guard(token);
    const r = await signDocument(token, input as Parameters<typeof signDocument>[1], meta);
    return { signedAt: r.signedAt.toISOString() };
  });
}

export async function declineSignatureAction(token: string, input: { reason: string; snapshotSha256: string }): Promise<ActionResult<{ declinedAt: string }>> {
  return toResult(async () => {
    const meta = await guard(token);
    const r = await declineSignature(token, input, meta);
    return { declinedAt: r.declinedAt.toISOString() };
  });
}

/**
 * Records that the signer opened the link. Sent by the page's client after hydration, while the page
 * is visible and after a real interaction (scroll / tap / key), never from the GET render: link
 * scanners and preview unfurlers fetch URLs without running it. Silent on any failure.
 */
export async function recordSignatureViewAction(token: string): Promise<void> {
  try {
    const h = await headers();
    const ip = ipFromHeaders(h);
    const tokenKey = sha256(`sign-rl:${String(token).slice(0, 200)}`).slice(0, 32);
    if (!(await rateLimit(`sign-viewed:${ip ?? "unknown"}`, 30, 10 * 60_000)) || !(await rateLimit(`sign-viewed-token:${tokenKey}`, 20, 10 * 60_000))) return;
    await recordSignatureView(String(token), { ip, userAgent: h.get("user-agent") });
  } catch (e) {
    console.error("recordSignatureViewAction", e);
  }
}
