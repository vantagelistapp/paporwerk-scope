import { assertCan } from "@/server/context";
import { apiRoute } from "@/server/auth/api";
import { getRevisionPdf } from "@/server/services/documents";

/** Streams the stored PDF of a revision (re-rendered from the frozen snapshot if missing). */
export const GET = apiRoute<{ revisionId: string }>(async (req, ctx, { revisionId }) => {
  assertCan(ctx, "documents.view");
  const { pdf, filename } = await getRevisionPdf(ctx, revisionId);
  const inline = req.nextUrl.searchParams.get("inline") === "1";
  return new Response(new Uint8Array(pdf), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Length": String(pdf.length),
      "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${filename.replace(/[^A-Za-z0-9._-]/g, "_")}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
});
