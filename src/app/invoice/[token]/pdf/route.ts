import { NextResponse, type NextRequest } from "next/server";
import { rateLimit } from "@/server/auth/rate-limit";
import { ipFromHeaders } from "@/server/auth/ip";
import { env } from "@/server/env";
import { renderInvoiceDocumentPdf, resolveInvoiceToken } from "@/server/services/invoice-public";

export const dynamic = "force-dynamic";

/** Client PDF download for /invoice/[token] (token-gated, same rules as the page). */
export async function GET(req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const ip = ipFromHeaders(req.headers);
  if (!(await rateLimit(`invoice-pdf:${ip ?? "unknown"}`, 30, 60_000))) return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  const r = await resolveInvoiceToken(token);
  if (r.state !== "ok") return NextResponse.json({ error: "Not found" }, { status: 404 });
  const payUrl = r.document.payOnline.kind === "stripe" ? `${env().APP_URL.replace(/\/$/, "")}/invoice/${token}` : null;
  const pdf = await renderInvoiceDocumentPdf(r.document, payUrl);
  return new Response(new Uint8Array(pdf), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Length": String(pdf.length),
      "Content-Disposition": `attachment; filename="${r.invoice.number.replace(/[^A-Za-z0-9._-]/g, "_")}.pdf"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex",
    },
  });
}
