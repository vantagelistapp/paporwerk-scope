"use server";
import { revalidatePath } from "next/cache";
import { requireCtx } from "@/server/auth/session";
import { toResult, type ActionResult } from "@/server/action";
import { createDocument } from "@/server/services/documents";
import type { DocumentKind } from "@/lib/contracts/domain";
import type { DocumentOptionsInput } from "@/lib/contracts/document";

export async function generateDocumentAction(
  projectId: string,
  input: { kind: DocumentKind; title?: string | null; options: DocumentOptionsInput },
): Promise<ActionResult<{ documentId: string }>> {
  return toResult(async () => {
    const ctx = await requireCtx();
    const { document } = await createDocument(ctx, projectId, input);
    revalidatePath(`/app/projects/${projectId}/documents`);
    revalidatePath("/app/documents");
    return { documentId: document.id };
  });
}
