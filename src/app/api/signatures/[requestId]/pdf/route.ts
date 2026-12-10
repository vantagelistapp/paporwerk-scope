import { assertCan } from "@/server/context";
import { apiRoute } from "@/server/auth/api";
import { getSignedPdf } from "@/server/services/signatures";

/** Signed PDF (original approved PDF + signature certificate) for a signed request. */
export const GET = apiRoute<{ requestId: string }>(async (req, ctx, { requestId }) => {
  assertCan(ctx, "documents.view");
  const { pdf, filename, sha256 } = await getSignedPdf(ctx, requestId);
  const inline = req.nextUrl.searchParams.get("inline") === "1";
  return new Response(new Uint8Array(pdf), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Length": String(pdf.length),
      "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${filename.replace(/[^A-Za-z0-9._-]/g, "_")}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "X-Content-SHA256": sha256,
    },
  });
});
