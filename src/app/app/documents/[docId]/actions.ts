"use server";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { requireCtx } from "@/server/auth/session";
import { toResult, type ActionResult } from "@/server/action";
import { approveRevision, prepareExportRevision, regenerate, type ExportToggles } from "@/server/services/documents";
import { createShareLink, revokeShareLink } from "@/server/services/sharing";
import { env } from "@/server/env";

function reval(docId: string) {
  revalidatePath(`/app/documents/${docId}`);
  revalidatePath("/app/documents");
}

async function origin(): Promise<string> {
  // In production the canonical APP_URL is authoritative: a share URL must never be built from
  // a client-influenced Host / X-Forwarded-Host header (link would point at another host).
  if (process.env.NODE_ENV === "production") return env().APP_URL.replace(/\/$/, "");
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host");
  if (!host) return env().APP_URL.replace(/\/$/, "");
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") || host.startsWith("127.") ? "http" : "https");
  return `${proto}://${host}`;
}

export async function approveRevisionAction(docId: string, revisionId: string, confirmWarnings: boolean): Promise<ActionResult<{ revision: number }>> {
  return toResult(async () => {
    const ctx = await requireCtx();
    const r = await approveRevision(ctx, revisionId, { confirmWarnings });
    reval(docId);
    return { revision: r.revision };
  });
}

export async function regenerateAction(docId: string, changeSummary: string): Promise<ActionResult<{ revision: number }>> {
  return toResult(async () => {
    const ctx = await requireCtx();
    const r = await regenerate(ctx, docId, changeSummary);
    reval(docId);
    return { revision: r.revision };
  });
}

export async function createShareLinkAction(docId: string, revisionId: string, input: { expiresInDays: number | null; allowAcknowledgment: boolean }): Promise<ActionResult<{ url: string }>> {
  return toResult(async () => {
    const ctx = await requireCtx();
    const { path } = await createShareLink(ctx, revisionId, input);
    reval(docId);
    return { url: `${await origin()}${path}` };
  });
}

export async function revokeShareLinkAction(docId: string, linkId: string): Promise<ActionResult<null>> {
  return toResult(async () => {
    const ctx = await requireCtx();
    await revokeShareLink(ctx, linkId);
    reval(docId);
    return null;
  });
}

/** Export screen: returns the revision to download; creates a new draft revision when the toggles changed. */
export async function prepareExportAction(docId: string, revisionId: string, toggles: ExportToggles): Promise<ActionResult<{ revisionId: string; revision: number; status: string; created: boolean }>> {
  return toResult(async () => {
    const ctx = await requireCtx();
    const r = await prepareExportRevision(ctx, docId, revisionId, toggles);
    if (r.created) reval(docId);
    return r;
  });
}
