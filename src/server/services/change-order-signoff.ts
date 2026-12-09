import "server-only";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/server/db";
import { changeOrders, documents } from "@/server/db/schema";
import type { OrgContext } from "@/server/context";
import { assertRole } from "@/server/context";
import { inOrg, owned } from "@/server/tenancy";
import { audit } from "@/server/audit";
import { forbidden, invalid } from "@/server/errors";
import { planFor } from "@/lib/plans";
import { formatCoNumber } from "@/lib/calc/contract";
import { approveRevision, createDocument, regenerate } from "./documents";
import { CreateSignatureRequestInput, createSignatureRequest, revokeSignatureRequest } from "./signatures";
import { getChangeOrderSignatures, markChangeOrderStatus } from "./change-orders";

/**
 * One-tap "Send for client signature" for a change order. Reuses the existing pieces:
 *   1. marks the change order Sent (locks its lines),
 *   2. generates the change-order document (new document, or a new revision of the existing one),
 *   3. approves that revision (the frozen content the client signs),
 *   4. withdraws older open links and creates a signature request (signatures service).
 * When the client signs, the e-signature service reports back via markChangeOrderStatus and the
 * change order becomes Approved (client_signature) with its price locked.
 */
export async function sendChangeOrderForSignature(ctx: OrgContext, coId: string, input: z.input<typeof CreateSignatureRequestInput>) {
  assertRole(ctx, "member");
  if (!planFor(ctx.plan).features.clientSignatures) throw forbidden("Client e-signatures are available on the Pro and Business plans.");
  const signer = CreateSignatureRequestInput.parse(input);
  let co = await owned(ctx, changeOrders, coId, "Change order");
  if (co.status === "approved") throw invalid(`${formatCoNumber(co.number)} is already approved.`);
  if (co.status === "void") throw invalid(`${formatCoNumber(co.number)} is void.`);
  if (co.status === "draft" || co.status === "declined") co = await markChangeOrderStatus(ctx, co.id, "issued");

  const [existing] = await db
    .select()
    .from(documents)
    .where(inOrg(ctx, documents, eq(documents.changeOrderId, co.id), eq(documents.kind, "change_order")))
    .orderBy(desc(documents.createdAt))
    .limit(1);
  let documentId: string;
  let revisionId: string;
  if (existing) {
    const rev = await regenerate(ctx, existing.id, "Updated for client signature");
    documentId = existing.id;
    revisionId = rev.id;
  } else {
    const r = await createDocument(ctx, co.projectId, { kind: "change_order", options: { changeOrderId: co.id, includePricing: true } });
    documentId = r.document.id;
    revisionId = r.revision.id;
  }
  const approved = await approveRevision(ctx, revisionId, { confirmWarnings: true });

  for (const s of await getChangeOrderSignatures(ctx, co.id))
    if ((s.status === "pending" || s.status === "expired") && s.revisionCode !== approved.revisionCode) await revokeSignatureRequest(ctx, s.id).catch(() => undefined);

  const { token, path, request } = await createSignatureRequest(ctx, approved.id, signer);
  await audit(ctx, "change_order.send_for_signature", { type: "change_order", id: co.id }, {
    projectId: co.projectId, documentId, revisionId: approved.id, revisionCode: approved.revisionCode, signatureRequestId: request.id, signerName: signer.signerName,
  });
  return { token, path, requestId: request.id, documentId, revisionCode: approved.revisionCode };
}

/** Is there a change-order document for this CO? (for UI) */
export async function changeOrderDocumentId(ctx: OrgContext, coId: string): Promise<string | null> {
  const [d] = await db
    .select({ id: documents.id })
    .from(documents)
    .where(and(inOrg(ctx, documents, eq(documents.changeOrderId, coId), eq(documents.kind, "change_order"))))
    .orderBy(desc(documents.createdAt))
    .limit(1);
  return d?.id ?? null;
}
