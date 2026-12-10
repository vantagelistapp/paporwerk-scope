import { assertCan } from "@/server/context";
import { apiRoute } from "@/server/auth/api";
import { revisionDocx } from "@/server/services/exports";

export const maxDuration = 120;

/** Editable Word (.docx) version of a revision's frozen snapshot. Org-checked like the PDF route. */
export const GET = apiRoute<{ revisionId: string }>(async (_req, ctx, { revisionId }) => {
  assertCan(ctx, "documents.view");
  const { docx, filename } = await revisionDocx(ctx, revisionId);
  return new Response(new Uint8Array(docx), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "Content-Length": String(docx.length),
      "Content-Disposition": `attachment; filename="${filename.replace(/[^A-Za-z0-9._-]/g, "_")}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
});
