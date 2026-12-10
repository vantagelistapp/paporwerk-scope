import "server-only";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { db } from "@/server/db";
import { auditEvents, invoiceLines, invoicePayments, invoices, organizations, projects, properties } from "@/server/db/schema";
import type { OrgContext } from "@/server/context";
import { planFor } from "@/lib/plans";
import { dec, money2 } from "@/lib/calc/decimal";
import { PAYMENT_METHOD_LABELS, displayStatus, type PaymentMethod } from "@/lib/invoicing/math";
import { termsLabel, todayIso } from "@/lib/invoicing/terms";
import type { InvoiceDocument } from "@/lib/invoicing/document";
import { renderInvoicePdf } from "@/server/pdf/invoice";
import { signedMediaUrl } from "@/server/storage";
import { prepareBrandImages } from "@/server/pdf/images";
import { onlinePaymentMode } from "@/server/payments";
import { onlinePaymentCurrencySupported } from "@/server/payments/core";
import { addressLines, orgBranding } from "./documents";
import { getInvoice, hashInvoiceToken, type InvoiceParty, type InvoiceRow } from "./invoices";

/**
 * Invoice rendering (PDF + client view model) and the public client link /invoice/[token].
 * The token is 32 random bytes; only sha256("invoice:" + token) is stored, and a revoked or replaced
 * link resolves to nothing. Draft invoices (moved back to draft after sending) are not shown.
 */

const TOKEN_RE = /^[A-Za-z0-9_-]{32,128}$/;
type Org = typeof organizations.$inferSelect;
type Line = typeof invoiceLines.$inferSelect;
type Payment = typeof invoicePayments.$inferSelect;

export function buildInvoiceDocument(org: Org, inv: InvoiceRow, lines: Line[], payments: Payment[], project: Pick<typeof projects.$inferSelect, "name" | "referenceNumber">, property: typeof properties.$inferSelect | null): InvoiceDocument {
  const branded = planFor(org.plan).features.brandedDocuments;
  const site = property ? addressLines(property) : [];
  const siteLines = property && !site.some((l) => l.trim().toLowerCase() === property.name.trim().toLowerCase()) ? [property.name, ...site] : site;
  const billTo = inv.billTo as InvoiceParty | null;
  return {
    org: orgBranding(org, branded),
    number: inv.number,
    title: inv.title,
    status: displayStatus(inv.status, inv.dueDate, todayIso()),
    issueDate: inv.issueDate,
    dueDate: inv.dueDate,
    termsLabel: termsLabel(inv.terms),
    currency: inv.currency,
    billTo: billTo ? { name: billTo.name, company: billTo.company ?? null, email: billTo.email ?? null, phone: billTo.phone ?? null, addressLines: billTo.addressLines ?? [] } : null,
    project: { name: project.name, referenceNumber: project.referenceNumber, siteLines },
    lines: lines.map((l) => ({ description: l.description, detail: l.detail, quantity: l.quantity, unit: l.unit, unitPrice: fix(l.unitPrice), amount: fix(l.amount), taxAmount: fix(l.taxAmount), kind: l.kind })),
    taxRatePct: inv.taxRatePct,
    subtotal: fix(inv.subtotal),
    tax: fix(inv.taxTotal),
    total: fix(inv.total),
    amountPaid: fix(inv.amountPaid),
    balanceDue: fix(inv.balanceDue),
    payments: payments
      .filter((p) => p.status === "recorded")
      .map((p) => ({ receivedOn: p.receivedOn, method: PAYMENT_METHOD_LABELS[p.method as PaymentMethod] ?? p.method, amount: fix(p.amount), reference: p.source === "stripe" ? null : p.reference })),
    notes: inv.notes,
    // Stripe "Pay now" only when the INVOICE's currency can be charged (Checkout uses its minor units).
    payOnline: payOnlineFor(org, inv),
  };
}
function payOnlineFor(org: Org, inv: Pick<InvoiceRow, "currency">): InvoiceDocument["payOnline"] {
  const mode = onlinePaymentMode(org);
  if (mode.kind === "stripe" && !onlinePaymentCurrencySupported(inv.currency)) return org.paymentLinkUrl ? { kind: "link", url: org.paymentLinkUrl } : { kind: "none" };
  return mode;
}

/** NUMERIC(14,4) → "123.40". */
const fix = (v: string) => money2(dec(v));

export async function renderInvoiceDocumentPdf(d: InvoiceDocument, payUrl?: string | null): Promise<Buffer> {
  const images = await prepareBrandImages(d.org);
  return renderInvoicePdf(d, images, { payUrl });
}

/** Contractor side: the invoice PDF (session-checked by getInvoice). */
export async function getInvoicePdf(ctx: OrgContext, invoiceId: string): Promise<{ pdf: Buffer; filename: string }> {
  const v = await getInvoice(ctx, invoiceId);
  const [org] = await db.select().from(organizations).where(eq(organizations.id, ctx.orgId)).limit(1);
  const d = buildInvoiceDocument(org, v.invoice, v.lines, v.payments, v.project, v.property);
  return { pdf: await renderInvoiceDocumentPdf(d), filename: `${v.invoice.number}${v.invoice.status === "draft" ? "-DRAFT" : ""}.pdf` };
}

/* ═══════════════════════ Public link ═══════════════════════ */

export type InvoiceResolution =
  | { state: "not_found" }
  | { state: "revoked" | "unavailable"; orgName: string }
  | { state: "ok"; invoice: InvoiceRow; org: Org; document: InvoiceDocument };

export async function resolveInvoiceToken(token: string): Promise<InvoiceResolution> {
  if (!TOKEN_RE.test(token)) return { state: "not_found" };
  const [inv] = await db.select().from(invoices).where(eq(invoices.publicTokenHash, hashInvoiceToken(token))).limit(1);
  if (!inv) return { state: "not_found" };
  const [org] = await db.select().from(organizations).where(eq(organizations.id, inv.orgId)).limit(1);
  if (!org) return { state: "not_found" };
  if (inv.publicLinkRevokedAt) return { state: "revoked", orgName: org.name };
  if (inv.status === "draft") return { state: "unavailable", orgName: org.name };
  const [lines, payments, [project]] = await Promise.all([
    db.select().from(invoiceLines).where(and(eq(invoiceLines.orgId, inv.orgId), eq(invoiceLines.invoiceId, inv.id))).orderBy(asc(invoiceLines.sortOrder), asc(invoiceLines.createdAt)),
    db.select().from(invoicePayments).where(and(eq(invoicePayments.orgId, inv.orgId), eq(invoicePayments.invoiceId, inv.id))).orderBy(desc(invoicePayments.receivedOn)),
    db.select().from(projects).where(and(eq(projects.orgId, inv.orgId), eq(projects.id, inv.projectId))).limit(1),
  ]);
  const [property] = project?.propertyId ? await db.select().from(properties).where(and(eq(properties.orgId, inv.orgId), eq(properties.id, project.propertyId))).limit(1) : [];
  return { state: "ok", invoice: inv, org, document: buildInvoiceDocument(org, inv, lines, payments, project ?? { name: "", referenceNumber: "" }, property ?? null) };
}

/** Resolves and counts a client view (first view is written to the project activity). */
export async function recordInvoiceView(token: string, meta: { ip: string | null }): Promise<InvoiceResolution> {
  const r = await resolveInvoiceToken(token);
  if (r.state !== "ok") return r;
  const first = r.invoice.viewCount === 0;
  await db.update(invoices).set({ viewCount: sql`${invoices.viewCount} + 1`, lastViewedAt: new Date() }).where(eq(invoices.id, r.invoice.id));
  if (first)
    await db.insert(auditEvents).values({ orgId: r.invoice.orgId, userId: null, projectId: r.invoice.projectId, action: "invoice.client_view", entityType: "invoice", entityId: r.invoice.id, metadata: { projectId: r.invoice.projectId, number: r.invoice.number }, ip: meta.ip });
  return r;
}

/** Signed logo URL for the HTML view (only after the caller was authorized for this invoice). */
export function invoiceLogoUrl(d: InvoiceDocument, orgId: string): string | null {
  return d.org.branded && d.org.logoKey && d.org.logoKey.startsWith(`org/${orgId}/`) ? signedMediaUrl(d.org.logoKey, { ttlSec: 3600 }) : null;
}
