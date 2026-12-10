import { assertCan } from "@/server/context";
import { apiRoute } from "@/server/auth/api";
import { getInvoicePdf } from "@/server/services/invoice-public";

/** Contractor download of an invoice PDF (rendered on request from the invoice rows). */
export const GET = apiRoute<{ invoiceId: string }>(async (req, ctx, { invoiceId }) => {
  assertCan(ctx, "invoices.view");
  const { pdf, filename } = await getInvoicePdf(ctx, invoiceId);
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
