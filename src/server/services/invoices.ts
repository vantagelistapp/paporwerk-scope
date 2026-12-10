import "server-only";
import { and, asc, desc, eq, ilike, inArray, ne, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { db, type DbOrTx } from "@/server/db";
import { customers, invoiceLines, invoicePayments, invoices, organizations, projects, properties, users } from "@/server/db/schema";
import { assertCan, can, type OrgContext } from "@/server/context";
import { inOrg, owned, ownedOrNull } from "@/server/tenancy";
import { nextCounter } from "@/server/counters";
import { audit } from "@/server/audit";
import { AppError, forbidden, invalid, notFound } from "@/server/errors";
import { randomToken, sha256 } from "@/server/auth/crypto";
import { planFor } from "@/lib/plans";
import { D, dec, formatMoney, money2, type Dec, type DecInput } from "@/lib/calc/decimal";
import { checkDecimal, normalizeDecimalInput, MONEY_RULE, PERCENT_RULE, QTY_RULE } from "@/lib/calc/validate";
import { formatCoNumber } from "@/lib/calc/contract";
import type { PricingSettings } from "@/lib/calc/pricing";
import type { DocumentSnapshot } from "@/lib/contracts/document";
import { PAYMENT_TERMS, PAYMENT_TERMS_META, ISO_DATE, dueDateFor, isPaymentTerms, todayIso, type PaymentTerms } from "@/lib/invoicing/terms";
import {
  BILLING_TYPES,
  NOTHING_BILLED,
  PAYMENT_METHODS,
  basisTotals,
  canTransition,
  checkOverContract,
  customLine,
  customLineTax,
  depositLines,
  displayStatus,
  fullContractLines,
  invoiceTotals,
  isOverdue,
  itemizeBaseline,
  itemizeEstimate,
  lineAmount,
  paymentProblem,
  progressLines,
  selectedSourceLines,
  statusAfterPayments,
  type BasisSource,
  type BilledToDate,
  type ContractBasis,
  type DraftLine,
  type InvoiceStatus,
  type OverContractCheck,
} from "@/lib/invoicing/math";
import { baselineItems, getContractBaseline } from "./contract";
import { listChangeOrders } from "./change-orders";
import { computeProjectPricing } from "./estimates";
import { acceptedEstimate, pricingOf } from "./estimate-flow";
import { addressLines } from "./documents";
import { membersWith, notify } from "./notifications";
import { afterInvoiceChange, afterPaymentChange } from "@/server/integrations/hooks";
import { expireInvoiceCheckout } from "@/server/payments";

/**
 * Invoices: created from the project's contract (approved / signed Scope of Work, or an accepted
 * estimate when there is no SOW baseline) + approved change orders — as a deposit, a progress
 * (percent complete) bill, the full contract balance, or selected lines; custom lines on any.
 * Later invoices subtract what earlier (non-void) invoices already billed, and billing beyond the
 * contract value needs an explicit confirmation (stored + audited).
 *
 * Money: decimal strings only (src/lib/invoicing/math.ts). Tenancy: invoices / lines / payments are
 * money tables (hidden without pricing.view, see tenancy.ts); every mutation checks a permission
 * (invoices.edit / payments.record / payments.remove) and the plan feature `invoicing`.
 */

export type InvoiceRow = typeof invoices.$inferSelect;
export type InvoiceLineRow = typeof invoiceLines.$inferSelect;
export type InvoicePaymentRow = typeof invoicePayments.$inferSelect;

export interface InvoiceParty {
  name: string;
  company: string | null;
  email: string | null;
  phone: string | null;
  addressLines: string[];
}

export function invoicingEnabled(ctx: Pick<OrgContext, "plan">) {
  return planFor(ctx.plan).features.invoicing;
}
function assertPlan(ctx: OrgContext) {
  if (!invoicingEnabled(ctx)) throw forbidden("Invoicing is available on the Solo, Pro and Business plans.");
}
function assertEdit(ctx: OrgContext) {
  assertCan(ctx, "invoices.edit");
  assertPlan(ctx);
}

export const formatInvoiceNumber = (n: number) => `INV-${String(n).padStart(4, "0")}`;
export const hashInvoiceToken = (token: string) => sha256(`invoice:${token}`);

/* ═══════════════════════ Contract basis ═══════════════════════ */

/**
 * What the project's contract is worth, itemized: the active contract baseline (approved / signed
 * Scope of Work) or — without one — the latest accepted estimate; plus approved change orders
 * (locked totals). Null when the project has neither (only fixed deposits and custom lines then).
 */
export async function getInvoiceBasis(ctx: OrgContext, projectId: string): Promise<ContractBasis | null> {
  const baseline = await getContractBaseline(ctx, projectId);
  let basis: Omit<ContractBasis, "changeOrders" | "amount" | "tax" | "total"> | null = null;
  if (baseline) {
    const base = { amount: money2(dec(baseline.total).minus(dec(baseline.tax))), tax: money2(dec(baseline.tax)) };
    const label = `Scope of Work ${baseline.revisionCode ?? ""}`.trim();
    basis = {
      source: "baseline",
      label,
      documentId: baseline.documentId,
      revisionId: baseline.revisionId,
      revisionCode: baseline.revisionCode,
      currency: baseline.currency,
      base: { sourceType: "contract", sourceId: baseline.id, description: `Contract — ${label}`, detail: baseline.source === "signed" ? "Client-signed scope of work" : "Approved scope of work", quantity: null, unit: null, ...base },
      items: itemizeBaseline(baselineItems(baseline), baseline.settings as PricingSettings, base),
    };
  } else {
    const est = await acceptedEstimate(ctx, projectId);
    const pricing = est ? pricingOf(est.snapshot) : null;
    if (est && pricing) {
      const base = { amount: money2(dec(pricing.total).minus(dec(pricing.tax))), tax: money2(dec(pricing.tax)) };
      const label = `Estimate ${est.revision.revisionCode}`;
      basis = {
        source: "estimate",
        label,
        documentId: est.view.document.id,
        revisionId: est.revision.id,
        revisionCode: est.revision.revisionCode,
        currency: pricing.currency,
        base: { sourceType: "contract", sourceId: est.revision.id, description: `Contract — accepted ${label}`, detail: est.view.document.title, quantity: null, unit: null, ...base },
        items: itemizeEstimate(est.revision.id, snapshotPricedItems(est.snapshot), base),
      };
    }
  }
  if (!basis) return null;
  const cos = (await listChangeOrders(ctx, projectId))
    .filter((x) => x.changeOrder.status === "approved" && x.changeOrder.approvedTotal !== null)
    .sort((a, b) => a.changeOrder.number - b.changeOrder.number)
    .map(({ changeOrder: co }): BasisSource => {
      const tax = dec(co.approvedTax ?? "0");
      return {
        sourceType: "change_order",
        sourceId: co.id,
        description: `${formatCoNumber(co.number)} — ${co.title}`,
        detail: "Approved change order",
        quantity: null,
        unit: null,
        amount: money2(dec(co.approvedTotal).minus(tax)),
        tax: money2(tax),
      };
    });
  return { ...basis, changeOrders: cos, ...basisTotals(basis.base, cos) };
}

/** Priced scope items of a frozen snapshot (for itemizing an accepted estimate). */
function snapshotPricedItems(s: DocumentSnapshot) {
  const out: { ref: string; description: string; location: string | null; quantity: string | null; unitLabel: string | null; total: string }[] = [];
  for (const sec of s.sections ?? [])
    for (const b of sec.blocks ?? [])
      if (b.type === "scope") for (const g of b.groups) for (const i of g.items) if (i.lineTotal) out.push({ ref: i.ref, description: i.proposedAction, location: i.location, quantity: i.quantity, unitLabel: i.unitLabel, total: i.lineTotal });
  return out;
}

/** What the project's non-void invoices (drafts included) already bill. */
export async function billedToDate(ctx: Pick<OrgContext, "orgId" | "role" | "userId" | "actualRole">, projectId: string, opts: { excludeInvoiceId?: string; tx?: DbOrTx } = {}): Promise<BilledToDate> {
  const q = opts.tx ?? db;
  const rows = await q
    .select({ number: invoices.number, subtotal: invoices.subtotal, tax: invoices.taxTotal, total: invoices.total })
    .from(invoices)
    .where(inOrg(ctx, invoices, eq(invoices.projectId, projectId), ne(invoices.status, "void"), opts.excludeInvoiceId ? ne(invoices.id, opts.excludeInvoiceId) : undefined))
    .orderBy(asc(invoices.createdAt));
  if (!rows.length) return NOTHING_BILLED;
  const sum = (k: "subtotal" | "tax" | "total") => money2(rows.reduce((a, r) => a.plus(dec(r[k])), new D(0)));
  return { amount: sum("subtotal"), tax: sum("tax"), total: sum("total"), numbers: rows.map((r) => r.number) };
}

/** Σ billed per contract source ("baseline_item:<id>", "change_order:<id>", …) on non-void invoices. */
export async function billedBySource(ctx: OrgContext, projectId: string, excludeInvoiceId?: string): Promise<Record<string, string>> {
  const rows = await db
    .select({ type: invoiceLines.sourceType, id: invoiceLines.sourceId, amount: invoiceLines.amount, tax: invoiceLines.taxAmount })
    .from(invoiceLines)
    .innerJoin(invoices, and(eq(invoices.id, invoiceLines.invoiceId), eq(invoices.orgId, ctx.orgId)))
    .where(inOrg(ctx, invoiceLines, eq(invoices.projectId, projectId), ne(invoices.status, "void"), excludeInvoiceId ? ne(invoices.id, excludeInvoiceId) : undefined, sql`${invoiceLines.sourceId} is not null`));
  const out: Record<string, Dec> = {};
  for (const r of rows) {
    const k = `${r.type}:${r.id}`;
    out[k] = (out[k] ?? new D(0)).plus(dec(r.amount)).plus(dec(r.tax));
  }
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, money2(v)]));
}

export const sourceKey = (s: Pick<BasisSource, "sourceType" | "sourceId">) => `${s.sourceType}:${s.sourceId}`;

/* ═══════════════════════ Building a new invoice ═══════════════════════ */

const decField = (label: string, rule = MONEY_RULE) =>
  z
    .union([z.string(), z.number()])
    .transform((v, c) => {
      const s = normalizeDecimalInput(String(v));
      const err = s === "" ? `${label} is required` : checkDecimal(s, { ...rule, label });
      if (err) {
        c.addIssue({ code: "custom", message: err });
        return z.NEVER;
      }
      return s;
    });
/** Optional text: "" / null → null (cleared); undefined stays undefined (unchanged in partial updates). */
const optText = (max: number) =>
  z.string().trim().max(max).optional().nullable().transform((v) => (v === undefined ? undefined : v ? v : null));

export const CustomLineInput = z.object({
  description: z.string().trim().min(1, "Describe the line").max(500),
  detail: optText(1000),
  quantity: decField("Quantity", QTY_RULE).default("1"),
  unit: optText(24),
  unitPrice: decField("Price"),
  taxable: z.boolean().default(true),
});
export type CustomLineInputT = z.input<typeof CustomLineInput>;

export const NewInvoiceInput = z
  .object({
    type: z.enum(BILLING_TYPES),
    /** deposit (percent of contract) / progress (percent complete) */
    percent: decField("Percent", PERCENT_RULE).optional().nullable(),
    /** deposit: fixed amount */
    amount: decField("Amount").optional().nullable(),
    /** lines: selected contract sources (sourceKey) */
    sourceKeys: z.array(z.string().max(120)).max(500).default([]),
    customLines: z.array(CustomLineInput).max(100).default([]),
    terms: z.enum(PAYMENT_TERMS).optional(),
    issueDate: z.string().regex(ISO_DATE, "Use YYYY-MM-DD").optional(),
    notes: optText(4000),
    confirmOverContract: z.boolean().default(false),
  })
  .superRefine((d, c) => {
    if (d.type === "deposit" && !d.percent && !d.amount) c.addIssue({ code: "custom", path: ["amount"], message: "Enter a deposit percent or amount" });
    if (d.type === "progress" && !d.percent) c.addIssue({ code: "custom", path: ["percent"], message: "Enter the percent complete" });
  });
export type NewInvoiceInputT = z.input<typeof NewInvoiceInput>;

export interface InvoicePreview {
  lines: DraftLine[];
  totals: { subtotal: string; tax: string; total: string };
  check: OverContractCheck;
  billed: BilledToDate;
  basis: Pick<ContractBasis, "source" | "label" | "total" | "currency"> | null;
  taxRatePct: string;
  currency: string;
}

async function projectTaxRate(ctx: OrgContext, projectId: string) {
  const pc = await computeProjectPricing(ctx, projectId);
  return { taxRatePct: dec(pc.settings.taxRatePct).toString(), currency: pc.currency };
}

function buildLines(d: z.output<typeof NewInvoiceInput>, basis: ContractBasis | null, billed: BilledToDate, taxRatePct: string, currency: string): DraftLine[] {
  const fmt = (v: DecInput) => formatMoney(v, currency);
  const custom = d.customLines.map((l) => customLine(l, taxRatePct));
  try {
    switch (d.type) {
      case "full":
        if (!basis) throw new Error("There is no approved contract to bill yet. Approve the Scope of Work or record the client's acceptance of an estimate first.");
        return [...fullContractLines(basis, billed), ...custom];
      case "deposit":
        return [...depositLines(basis, d.percent ? { percent: d.percent } : { amount: d.amount! }, fmt), ...custom];
      case "progress":
        if (!basis) throw new Error("Progress billing needs an approved contract or accepted estimate.");
        return [...progressLines(basis, d.percent!, billed, fmt), ...custom];
      case "lines": {
        const pool = basis ? [...basis.items, ...basis.changeOrders] : [];
        const byKey = new Map(pool.map((s) => [sourceKey(s), s]));
        const picked = d.sourceKeys.map((k) => {
          const s = byKey.get(k);
          if (!s) throw new Error("A selected contract line no longer exists. Reload and try again.");
          return s;
        });
        const lines = [...selectedSourceLines(picked), ...custom];
        if (!lines.length) throw new Error("Choose at least one line to bill, or add a custom line.");
        return lines;
      }
    }
  } catch (e) {
    if (e instanceof AppError) throw e;
    throw invalid((e as Error).message);
  }
}

/** Computes the lines and totals a new invoice would get (no writes besides contract sync). */
export async function previewInvoice(ctx: OrgContext, projectId: string, input: NewInvoiceInputT): Promise<InvoicePreview> {
  assertEdit(ctx);
  await owned(ctx, projects, projectId, "Project");
  const d = NewInvoiceInput.parse(input);
  const [basis, billed, tax] = await Promise.all([getInvoiceBasis(ctx, projectId), billedToDate(ctx, projectId), projectTaxRate(ctx, projectId)]);
  const currency = basis?.currency ?? tax.currency;
  const lines = buildLines(d, basis, billed, tax.taxRatePct, currency);
  const totals = invoiceTotals(lines);
  return {
    lines,
    totals,
    check: checkOverContract(basis?.total ?? null, billed.total, totals.total),
    billed,
    basis: basis ? { source: basis.source, label: basis.label, total: basis.total, currency: basis.currency } : null,
    taxRatePct: tax.taxRatePct,
    currency,
  };
}

/** Error raised when an invoice would bill beyond the contract value without confirmation. */
export class OverContractError extends AppError {
  constructor(public check: OverContractCheck, currency: string) {
    super("conflict", `This would bill ${formatMoney(check.overBy, currency)} more than the contract value (${formatMoney(check.contractTotal, currency)}). Confirm to bill it anyway.`);
  }
}

function partyOf(c: typeof customers.$inferSelect | null): InvoiceParty | null {
  return c ? { name: c.name, company: c.company, email: c.email, phone: c.phone, addressLines: addressLines(c) } : null;
}

async function orgRow(orgId: string, tx: DbOrTx = db) {
  const [o] = await tx.select().from(organizations).where(eq(organizations.id, orgId)).limit(1);
  if (!o) throw notFound("Organization");
  return o;
}

/** Creates a draft invoice. Serialized per project so two invoices can't both pass the over-billing check. */
export async function createInvoice(ctx: OrgContext, projectId: string, input: NewInvoiceInputT): Promise<InvoiceRow> {
  assertEdit(ctx);
  const project = await owned(ctx, projects, projectId, "Project");
  const d = NewInvoiceInput.parse(input);
  const [basis, tax, org, customer] = await Promise.all([
    getInvoiceBasis(ctx, projectId),
    projectTaxRate(ctx, projectId),
    orgRow(ctx.orgId),
    ownedOrNull(ctx, customers, project.customerId, "Customer"),
  ]);
  const currency = basis?.currency ?? tax.currency;
  const terms: PaymentTerms = d.terms ?? (isPaymentTerms(org.invoiceDefaultTerms) ? org.invoiceDefaultTerms : "net_15");
  const issueDate = d.issueDate ?? todayIso();
  const inv = await db.transaction(async (tx) => {
    await tx.select({ id: projects.id }).from(projects).where(inOrg(ctx, projects, eq(projects.id, projectId))).for("update");
    const billed = await billedToDate(ctx, projectId, { tx });
    const lines = buildLines(d, basis, billed, tax.taxRatePct, currency);
    const totals = invoiceTotals(lines);
    if (!dec(totals.total).greaterThan(0)) throw invalid(d.type === "full" ? "Nothing is left to bill on this contract." : "The invoice total must be more than zero.");
    const check = checkOverContract(basis?.total ?? null, billed.total, totals.total);
    if (check.over && !d.confirmOverContract) throw new OverContractError(check, currency);
    const n = await nextCounter(tx, ctx.orgId, "invoice");
    const number = formatInvoiceNumber(n);
    const [row] = await tx
      .insert(invoices)
      .values({
        orgId: ctx.orgId,
        projectId,
        customerId: customer?.id ?? null,
        number,
        status: "draft",
        billingType: d.type,
        title: d.type === "deposit" ? "Deposit" : d.type === "progress" ? "Progress billing" : d.type === "full" ? (billed.numbers.length ? "Final invoice" : "Contract invoice") : null,
        issueDate,
        terms,
        dueDate: dueDateFor(issueDate, terms),
        currency,
        taxRatePct: tax.taxRatePct,
        subtotal: totals.subtotal,
        taxTotal: totals.tax,
        total: totals.total,
        amountPaid: "0",
        balanceDue: totals.total,
        billTo: partyOf(customer),
        notes: d.notes ?? org.invoiceNotes ?? null,
        basis: {
          type: d.type,
          source: basis?.source ?? null,
          label: basis?.label ?? null,
          documentId: basis?.documentId ?? null,
          revisionId: basis?.revisionId ?? null,
          contractTotal: basis?.total ?? null,
          previouslyInvoiced: billed.total,
          previousNumbers: billed.numbers,
          percent: d.percent ?? null,
          amount: d.amount ?? null,
        },
        ...(check.over ? { overContractAmount: check.overBy, overContractConfirmedAt: new Date(), overContractConfirmedBy: ctx.userId } : {}),
        createdBy: ctx.userId,
      })
      .returning();
    await tx.insert(invoiceLines).values(lines.map((l, i) => ({ ...lineValues(l), orgId: ctx.orgId, invoiceId: row.id, sortOrder: i })));
    await audit(ctx, "invoice.create", { type: "invoice", id: row.id }, {
      projectId, number, type: d.type, total: totals.total, percent: d.percent ?? null, amount: d.amount ?? null,
      contractTotal: basis?.total ?? null, previouslyInvoiced: billed.total, ...(check.over ? { overContractConfirmed: check.overBy } : {}),
    }, tx);
    return row;
  });
  return inv;
}

const lineValues = (l: DraftLine) => ({
  kind: l.kind,
  description: l.description,
  detail: l.detail ?? null,
  quantity: l.quantity,
  unit: l.unit ?? null,
  unitPrice: l.unitPrice,
  amount: l.amount,
  taxable: l.taxable,
  taxAmount: l.taxAmount,
  sourceType: l.sourceType ?? null,
  sourceId: l.sourceId ?? null,
});

/* ═══════════════════════ Editing a draft ═══════════════════════ */

/** Locks the invoice row (FOR UPDATE) and returns it. */
async function lockInvoice(ctx: OrgContext, tx: DbOrTx, id: string): Promise<InvoiceRow> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound("Invoice");
  const [row] = await tx.select().from(invoices).where(inOrg(ctx, invoices, eq(invoices.id, id))).for("update");
  if (!row) throw notFound("Invoice");
  return row;
}
async function lockDraft(ctx: OrgContext, tx: DbOrTx, id: string) {
  const inv = await lockInvoice(ctx, tx, id);
  if (inv.status !== "draft") throw invalid(inv.status === "void" ? "This invoice is void." : "Only a draft can be edited. Move it back to draft first (no payments may be recorded).");
  return inv;
}

/** Recomputes subtotal / tax / total / balance from the lines. */
async function recalcTotals(ctx: OrgContext, tx: DbOrTx, inv: InvoiceRow) {
  const lines = await tx.select().from(invoiceLines).where(inOrg(ctx, invoiceLines, eq(invoiceLines.invoiceId, inv.id)));
  const t = invoiceTotals(lines);
  const [u] = await tx
    .update(invoices)
    .set({ subtotal: t.subtotal, taxTotal: t.tax, total: t.total, balanceDue: money2(dec(t.total).minus(dec(inv.amountPaid))), updatedAt: new Date() })
    .where(inOrg(ctx, invoices, eq(invoices.id, inv.id)))
    .returning();
  return u;
}

const PartyInput = z.object({
  name: z.string().trim().min(1, "Enter who the invoice is for").max(200),
  company: optText(200),
  email: optText(254).pipe(z.string().email("Enter a valid email").nullable().optional()),
  phone: optText(40),
  address: optText(600),
});

export const InvoiceUpdateInput = z
  .object({
    title: optText(200),
    terms: z.enum(PAYMENT_TERMS),
    issueDate: z.string().regex(ISO_DATE, "Use YYYY-MM-DD"),
    dueDate: z.string().regex(ISO_DATE, "Use YYYY-MM-DD"),
    notes: optText(4000),
    taxRatePct: decField("Tax rate", PERCENT_RULE),
    billTo: PartyInput.nullable(),
  })
  .partial();
export type InvoiceUpdateInputT = z.input<typeof InvoiceUpdateInput>;

export async function updateInvoice(ctx: OrgContext, id: string, input: InvoiceUpdateInputT): Promise<InvoiceRow> {
  assertEdit(ctx);
  const d = InvoiceUpdateInput.parse(input);
  return db.transaction(async (tx) => {
    const inv = await lockDraft(ctx, tx, id);
    const patch: Partial<typeof invoices.$inferInsert> = { updatedAt: new Date() };
    if (d.title !== undefined) patch.title = d.title;
    if (d.notes !== undefined) patch.notes = d.notes;
    const issueDate = d.issueDate ?? inv.issueDate;
    if (d.issueDate !== undefined) patch.issueDate = d.issueDate;
    if (d.terms !== undefined) {
      patch.terms = d.terms;
      patch.dueDate = dueDateFor(issueDate, d.terms);
    } else if (d.issueDate !== undefined && isPaymentTerms(inv.terms)) patch.dueDate = dueDateFor(issueDate, inv.terms);
    if (d.dueDate !== undefined) patch.dueDate = d.dueDate;
    if ((patch.dueDate ?? inv.dueDate) < issueDate) throw invalid("The due date can't be before the invoice date.");
    if (d.billTo !== undefined)
      patch.billTo = d.billTo
        ? { name: d.billTo.name, company: d.billTo.company, email: d.billTo.email, phone: d.billTo.phone, addressLines: (d.billTo.address ?? "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean).slice(0, 6) }
        : null;
    let rateChanged = false;
    if (d.taxRatePct !== undefined && d.taxRatePct !== dec(inv.taxRatePct).toString()) {
      patch.taxRatePct = d.taxRatePct;
      rateChanged = true;
    }
    let [u] = await tx.update(invoices).set(patch).where(inOrg(ctx, invoices, eq(invoices.id, inv.id))).returning();
    if (rateChanged) {
      // Re-tax custom lines with the new rate (contract-derived lines keep their contract tax share).
      const custom = await tx.select().from(invoiceLines).where(inOrg(ctx, invoiceLines, eq(invoiceLines.invoiceId, inv.id), eq(invoiceLines.kind, "custom")));
      for (const l of custom) await tx.update(invoiceLines).set({ taxAmount: customLineTax(l.amount, l.taxable, d.taxRatePct!) }).where(inOrg(ctx, invoiceLines, eq(invoiceLines.id, l.id)));
      u = await recalcTotals(ctx, tx, u);
    }
    await audit(ctx, "invoice.update", { type: "invoice", id: inv.id }, { projectId: inv.projectId, number: inv.number, fields: Object.keys(input) }, tx);
    return u;
  }).then(afterDraftChange(ctx));
}

/** Draft edits change what is owed: close any Checkout session still open for the old amount. */
const afterDraftChange = (ctx: OrgContext) => async <T extends InvoiceRow | { invoice: InvoiceRow }>(r: T): Promise<T> => {
  await expireInvoiceCheckout(ctx.orgId, "invoice" in r ? r.invoice.id : r.id);
  return r;
};

export async function addInvoiceLine(ctx: OrgContext, invoiceId: string, input: CustomLineInputT) {
  assertEdit(ctx);
  const d = CustomLineInput.parse(input);
  return db.transaction(async (tx) => {
    const inv = await lockDraft(ctx, tx, invoiceId);
    const [{ max }] = await tx.select({ max: sql<number>`coalesce(max(${invoiceLines.sortOrder}), -1)`.mapWith(Number) }).from(invoiceLines).where(inOrg(ctx, invoiceLines, eq(invoiceLines.invoiceId, inv.id)));
    const line = customLine(d, inv.taxRatePct);
    const [row] = await tx.insert(invoiceLines).values({ ...lineValues(line), orgId: ctx.orgId, invoiceId: inv.id, sortOrder: max + 1 }).returning();
    const u = await recalcTotals(ctx, tx, inv);
    await audit(ctx, "invoice.line_add", { type: "invoice", id: inv.id }, { projectId: inv.projectId, number: inv.number, lineId: row.id, amount: row.amount }, tx);
    return { line: row, invoice: u };
  }).then(afterDraftChange(ctx));
}

/** Partial update: no defaults (a missing field means "unchanged", never "reset to 1 / taxable"). */
export const LineUpdateInput = z.object({
  description: z.string().trim().min(1, "Describe the line").max(500).optional(),
  detail: optText(1000),
  quantity: decField("Quantity", QTY_RULE).optional(),
  unit: optText(24),
  unitPrice: decField("Price").optional(),
  taxable: z.boolean().optional(),
});

/** Custom lines: everything editable. Contract-derived lines: wording only (amounts come from the contract). */
export async function updateInvoiceLine(ctx: OrgContext, lineId: string, input: z.input<typeof LineUpdateInput>) {
  assertEdit(ctx);
  const d = LineUpdateInput.parse(input);
  const line = await owned(ctx, invoiceLines, lineId, "Invoice line");
  return db.transaction(async (tx) => {
    const inv = await lockDraft(ctx, tx, line.invoiceId);
    const patch: Partial<typeof invoiceLines.$inferInsert> = {};
    if (d.description !== undefined) patch.description = d.description;
    if (d.detail !== undefined) patch.detail = d.detail;
    const money = d.quantity !== undefined || d.unitPrice !== undefined || d.taxable !== undefined || d.unit !== undefined;
    if (money) {
      if (line.kind !== "custom") throw invalid("This line's amount comes from the contract. Remove it and add a custom line to bill a different amount.");
      const q = d.quantity ?? line.quantity;
      const p = d.unitPrice ?? line.unitPrice;
      const taxable = d.taxable ?? line.taxable;
      patch.quantity = q;
      patch.unitPrice = money2(dec(p));
      patch.unit = d.unit === undefined ? line.unit : d.unit;
      patch.taxable = taxable;
      patch.amount = lineAmount(q, p);
      patch.taxAmount = customLineTax(patch.amount, taxable, inv.taxRatePct);
    }
    const [row] = await tx.update(invoiceLines).set(patch).where(inOrg(ctx, invoiceLines, eq(invoiceLines.id, line.id))).returning();
    const u = await recalcTotals(ctx, tx, inv);
    await audit(ctx, "invoice.line_update", { type: "invoice", id: inv.id }, { projectId: inv.projectId, number: inv.number, lineId: line.id, fields: Object.keys(input) }, tx);
    return { line: row, invoice: u };
  }).then(afterDraftChange(ctx));
}

export async function removeInvoiceLine(ctx: OrgContext, lineId: string) {
  assertEdit(ctx);
  const line = await owned(ctx, invoiceLines, lineId, "Invoice line");
  return db.transaction(async (tx) => {
    const inv = await lockDraft(ctx, tx, line.invoiceId);
    await tx.delete(invoiceLines).where(inOrg(ctx, invoiceLines, eq(invoiceLines.id, line.id)));
    const u = await recalcTotals(ctx, tx, inv);
    await audit(ctx, "invoice.line_remove", { type: "invoice", id: inv.id }, { projectId: inv.projectId, number: inv.number, description: line.description, amount: line.amount }, tx);
    return u;
  }).then(afterDraftChange(ctx));
}

/* ═══════════════════════ Status ═══════════════════════ */

async function overCheckFor(ctx: OrgContext, tx: DbOrTx, inv: InvoiceRow): Promise<OverContractCheck> {
  const basis = (inv.basis ?? {}) as { contractTotal?: string | null };
  const billed = await billedToDate(ctx, inv.projectId, { excludeInvoiceId: inv.id, tx });
  return checkOverContract(basis.contractTotal ?? null, billed.total, inv.total);
}

/** draft → sent. Re-checks the over-billing guard (lines may have changed since creation). */
export async function markInvoiceSent(ctx: OrgContext, id: string, opts: { confirmOverContract?: boolean } = {}): Promise<InvoiceRow> {
  assertEdit(ctx);
  assertCan(ctx, "documents.send");
  const sent = await db.transaction(async (tx) => {
    const inv = await lockInvoice(ctx, tx, id);
    if (inv.status !== "draft") {
      if (inv.status === "void") throw invalid("This invoice is void.");
      return inv;
    }
    const [{ n }] = await tx.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(invoiceLines).where(inOrg(ctx, invoiceLines, eq(invoiceLines.invoiceId, inv.id)));
    const problem = canTransition("draft", "sent", { paid: inv.amountPaid, lineCount: n, total: inv.total });
    if (problem) throw invalid(problem);
    const check = await overCheckFor(ctx, tx, inv);
    const confirmedEnough = inv.overContractConfirmedAt && inv.overContractAmount && dec(inv.overContractAmount).greaterThanOrEqualTo(dec(check.overBy));
    if (check.over && !confirmedEnough && !opts.confirmOverContract) throw new OverContractError(check, inv.currency);
    const now = new Date();
    const [u] = await tx
      .update(invoices)
      .set({
        status: statusAfterPayments("sent", inv.total, inv.amountPaid),
        sentAt: inv.sentAt ?? now,
        updatedAt: now,
        ...(check.over && !confirmedEnough ? { overContractAmount: check.overBy, overContractConfirmedAt: now, overContractConfirmedBy: ctx.userId } : {}),
      })
      .where(inOrg(ctx, invoices, eq(invoices.id, inv.id)))
      .returning();
    await audit(ctx, "invoice.send", { type: "invoice", id: inv.id }, { projectId: inv.projectId, number: inv.number, total: inv.total, ...(check.over ? { overContract: check.overBy } : {}) }, tx);
    return u;
  });
  if (sent.status !== "draft") await afterInvoiceChange(ctx.orgId, sent.id);
  return sent;
}

/** sent → draft (to correct it). Only without recorded payments. */
export async function reopenInvoice(ctx: OrgContext, id: string): Promise<InvoiceRow> {
  assertEdit(ctx);
  return db.transaction(async (tx) => {
    const inv = await lockInvoice(ctx, tx, id);
    const problem = canTransition(inv.status as InvoiceStatus, "draft", { paid: inv.amountPaid, lineCount: 1, total: inv.total });
    if (problem) throw invalid(problem);
    if (inv.status === "draft") return inv;
    const [u] = await tx.update(invoices).set({ status: "draft", updatedAt: new Date() }).where(inOrg(ctx, invoices, eq(invoices.id, inv.id))).returning();
    await audit(ctx, "invoice.reopen", { type: "invoice", id: inv.id }, { projectId: inv.projectId, number: inv.number, from: inv.status }, tx);
    return u;
  }).then(afterDraftChange(ctx));
}

export async function voidInvoice(ctx: OrgContext, id: string, reason: string): Promise<InvoiceRow> {
  assertEdit(ctx);
  const why = z.string().trim().min(2, "Say why the invoice is void").max(500).parse(reason);
  const voided = await db.transaction(async (tx) => {
    const inv = await lockInvoice(ctx, tx, id);
    const problem = canTransition(inv.status as InvoiceStatus, "void", { paid: inv.amountPaid, lineCount: 1, total: inv.total });
    if (problem) throw invalid(problem);
    const now = new Date();
    const [u] = await tx
      .update(invoices)
      .set({ status: "void", voidedAt: now, voidedBy: ctx.userId, voidReason: why, balanceDue: "0", updatedAt: now })
      .where(inOrg(ctx, invoices, eq(invoices.id, inv.id)))
      .returning();
    await audit(ctx, "invoice.void", { type: "invoice", id: inv.id }, { projectId: inv.projectId, number: inv.number, total: inv.total, reason: why }, tx);
    return u;
  });
  await expireInvoiceCheckout(ctx.orgId, voided.id);
  await afterInvoiceChange(ctx.orgId, voided.id);
  return voided;
}

/* ═══════════════════════ Payments ═══════════════════════ */

export const PaymentInput = z.object({
  amount: decField("Amount"),
  method: z.enum(PAYMENT_METHODS, { message: "Choose how you were paid" }),
  receivedOn: z.string().regex(ISO_DATE, "Use YYYY-MM-DD"),
  reference: optText(120),
  note: optText(1000),
});
export type PaymentInputT = z.input<typeof PaymentInput>;

/**
 * Re-derives amountPaid / balance / status from recorded payments (inside the caller's lock).
 * A draft stays a draft (callers that mean to send it pass status "sent"); a void stays void.
 */
export async function applyPayments(ctx: Pick<OrgContext, "orgId">, tx: DbOrTx, inv: InvoiceRow): Promise<InvoiceRow> {
  const [{ paid }] = await tx
    .select({ paid: sql<string>`coalesce(sum(${invoicePayments.amount}), 0)::text` })
    .from(invoicePayments)
    .where(and(eq(invoicePayments.orgId, ctx.orgId), eq(invoicePayments.invoiceId, inv.id), eq(invoicePayments.status, "recorded")));
  const status = inv.status === "draft" ? "draft" : statusAfterPayments(inv.status as InvoiceStatus, inv.total, paid);
  const now = new Date();
  const [u] = await tx
    .update(invoices)
    .set({
      amountPaid: money2(dec(paid)),
      balanceDue: status === "void" ? "0" : money2(dec(inv.total).minus(dec(paid))),
      status,
      paidAt: status === "paid" ? (inv.paidAt ?? now) : null,
      sentAt: status !== "draft" ? (inv.sentAt ?? now) : inv.sentAt,
      updatedAt: now,
    })
    .where(and(eq(invoices.orgId, ctx.orgId), eq(invoices.id, inv.id)))
    .returning();
  return u;
}

/**
 * Tells the office a payment arrived: the invoice's creator plus owners/admins (people who can see
 * money only), minus the person who recorded it. "Paid in full" when the balance reaches exactly
 * zero, "overpaid by …" when it went below zero, and a review flag for an online payment that landed
 * on a draft or void invoice. Never throws (the payment is already committed).
 */
export async function notifyPaymentReceived(
  target: { orgId: string; userId?: string | null },
  inv: Pick<InvoiceRow, "id" | "number" | "currency" | "createdBy" | "status" | "balanceDue">,
  payment: { id: string; amount: string },
  source: "manual" | "online",
  flag: "draft" | "void" | null = null,
) {
  try {
    const money = new Set(await membersWith(target.orgId, "invoices.view"));
    const admins = await membersWith(target.orgId, "payments.manage");
    const to = [...new Set([...(inv.createdBy ? [inv.createdBy] : []), ...admins])].filter((u) => money.has(u) && u !== target.userId);
    const amount = formatMoney(payment.amount, inv.currency);
    const balance = dec(inv.balanceDue);
    const overpaid = inv.status === "paid" && balance.isNegative();
    const paid = inv.status === "paid";
    const label = source === "online" ? "Online payment" : "Payment";
    const n = flag
      ? { kind: "invoice.payment_review", title: `Review: online payment on ${flag === "void" ? "void" : "draft"} invoice ${inv.number}`, body: `${amount} was paid online while the invoice was ${flag === "void" ? "void" : "a draft"}. Refund it in Stripe or ${flag === "void" ? "keep it as a credit" : "send the invoice"}.` }
      : overpaid
        ? { kind: "invoice.overpaid", title: `Invoice ${inv.number} overpaid by ${formatMoney(balance.abs().toString(), inv.currency)}`, body: `${label} of ${amount} was more than the balance due. Refund the difference or keep it as a credit.` }
        : paid
          ? { kind: "invoice.paid", title: `Invoice ${inv.number} paid in full`, body: `${label} of ${amount} cleared the balance.` }
          : { kind: source === "online" ? "invoice.payment_online" : "invoice.payment", title: source === "online" ? `Online payment received: ${amount}` : `Payment recorded: ${amount}`, body: `${inv.number} · ${formatMoney(inv.balanceDue, inv.currency)} still due` };
    await notify({ orgId: target.orgId, ...(target.userId ? { userId: target.userId } : {}) }, to, {
      kind: n.kind,
      title: n.title,
      body: n.body,
      link: `/app/invoices/${inv.id}`,
      entity: { type: "invoice", id: inv.id },
      dedupeKey: `invoice.payment:${payment.id}`,
    });
  } catch (e) {
    console.error("[invoices] payment notification failed", e);
  }
}

/**
 * Records a manual payment. Can't exceed the balance; a payment on a draft also marks it sent, so it
 * goes through the same over-contract guard as markInvoiceSent (confirm to bill beyond the contract).
 */
export async function recordPayment(ctx: OrgContext, invoiceId: string, input: PaymentInputT, opts: { confirmOverContract?: boolean } = {}) {
  assertCan(ctx, "payments.record");
  assertPlan(ctx);
  const d = PaymentInput.parse(input);
  if (d.receivedOn > todayIso(new Date(Date.now() + 864e5))) throw invalid("The payment date can't be in the future.");
  const res = await db.transaction(async (tx) => {
    let inv = await lockInvoice(ctx, tx, invoiceId);
    if (inv.status === "void") throw invalid("This invoice is void.");
    if (inv.status === "draft") {
      const [{ n }] = await tx.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(invoiceLines).where(inOrg(ctx, invoiceLines, eq(invoiceLines.invoiceId, inv.id)));
      const p = canTransition("draft", "sent", { paid: "0", lineCount: n, total: inv.total });
      if (p) throw invalid(p);
    }
    let overConfirm: Partial<typeof invoices.$inferInsert> = {};
    let overBy: string | null = null;
    if (inv.status === "draft") {
      const check = await overCheckFor(ctx, tx, inv);
      const confirmedEnough = inv.overContractConfirmedAt && inv.overContractAmount && dec(inv.overContractAmount).greaterThanOrEqualTo(dec(check.overBy));
      if (check.over && !confirmedEnough && !opts.confirmOverContract) throw new OverContractError(check, inv.currency);
      if (check.over) overBy = check.overBy;
      if (check.over && !confirmedEnough) overConfirm = { overContractAmount: check.overBy, overContractConfirmedAt: new Date(), overContractConfirmedBy: ctx.userId };
    }
    const problem = paymentProblem(d.amount, inv.balanceDue, (v) => formatMoney(v, inv.currency));
    if (problem) throw invalid(problem);
    const [p] = await tx
      .insert(invoicePayments)
      .values({ orgId: ctx.orgId, invoiceId: inv.id, projectId: inv.projectId, amount: money2(dec(d.amount)), method: d.method, receivedOn: d.receivedOn, reference: d.reference, note: d.note, source: "manual", createdBy: ctx.userId })
      .returning();
    if (inv.status === "draft") {
      if (Object.keys(overConfirm).length) await tx.update(invoices).set(overConfirm).where(inOrg(ctx, invoices, eq(invoices.id, inv.id)));
      inv = { ...inv, ...overConfirm, status: "sent" };
    }
    const u = await applyPayments(ctx, tx, inv);
    await audit(ctx, "invoice.payment_record", { type: "invoice", id: inv.id }, { projectId: inv.projectId, number: inv.number, paymentId: p.id, amount: p.amount, method: p.method, receivedOn: p.receivedOn, status: u.status, balance: u.balanceDue, ...(overBy ? { overContract: overBy } : {}) }, tx);
    return { payment: p, invoice: u };
  });
  await expireInvoiceCheckout(ctx.orgId, res.invoice.id);
  await notifyPaymentReceived(ctx, res.invoice, res.payment, "manual");
  await afterPaymentChange(ctx.orgId, res.payment.id);
  return res;
}

/** Removes (soft-deletes) a recorded payment; kept with who/why for the audit trail. */
export async function removePayment(ctx: OrgContext, paymentId: string, reason: string) {
  assertCan(ctx, "payments.remove");
  const why = z.string().trim().min(2, "Say why the payment is removed").max(500).parse(reason);
  const pay = await owned(ctx, invoicePayments, paymentId, "Payment");
  const after = await db.transaction(async (tx) => {
    const inv = await lockInvoice(ctx, tx, pay.invoiceId);
    const [cur] = await tx.select().from(invoicePayments).where(inOrg(ctx, invoicePayments, eq(invoicePayments.id, pay.id))).for("update");
    if (!cur || cur.status !== "recorded") throw invalid("This payment was already removed.");
    const now = new Date();
    await tx.update(invoicePayments).set({ status: "removed", removedAt: now, removedBy: ctx.userId, removeReason: why }).where(inOrg(ctx, invoicePayments, eq(invoicePayments.id, pay.id)));
    const u = await applyPayments(ctx, tx, inv);
    await audit(ctx, "invoice.payment_remove", { type: "invoice", id: inv.id }, { projectId: inv.projectId, number: inv.number, paymentId: pay.id, amount: pay.amount, method: pay.method, source: pay.source, reason: why, status: u.status }, tx);
    return u;
  });
  await afterPaymentChange(ctx.orgId, pay.id);
  return after;
}

/* ═══════════════════════ Client link ═══════════════════════ */

/**
 * Creates (or replaces) the invoice's client link. The raw token is returned once; only its hash is
 * stored, so creating a new link ends the old one. Creating a link marks a draft as sent.
 */
export async function createInvoiceLink(ctx: OrgContext, id: string, opts: { confirmOverContract?: boolean } = {}) {
  assertEdit(ctx);
  assertCan(ctx, "documents.send");
  let inv = await owned(ctx, invoices, id, "Invoice");
  if (inv.status === "void") throw invalid("This invoice is void.");
  if (inv.status === "draft") inv = await markInvoiceSent(ctx, id, opts);
  const token = randomToken(32);
  const now = new Date();
  await db.update(invoices).set({ publicTokenHash: hashInvoiceToken(token), publicLinkCreatedAt: now, publicLinkRevokedAt: null, updatedAt: now }).where(inOrg(ctx, invoices, eq(invoices.id, inv.id)));
  await audit(ctx, "invoice.link_create", { type: "invoice", id: inv.id }, { projectId: inv.projectId, number: inv.number, replaced: !!inv.publicTokenHash });
  return { token, path: `/invoice/${token}` };
}

export async function revokeInvoiceLink(ctx: OrgContext, id: string) {
  assertCan(ctx, "invoices.edit");
  const inv = await owned(ctx, invoices, id, "Invoice");
  if (!inv.publicTokenHash || inv.publicLinkRevokedAt) return;
  await db.update(invoices).set({ publicLinkRevokedAt: new Date(), updatedAt: new Date() }).where(inOrg(ctx, invoices, eq(invoices.id, inv.id)));
  await audit(ctx, "invoice.link_revoke", { type: "invoice", id: inv.id }, { projectId: inv.projectId, number: inv.number });
}

/* ═══════════════════════ Queries ═══════════════════════ */

export const INVOICE_FILTERS = ["all", "open", "overdue", "paid", "draft", "void"] as const;
export type InvoiceFilter = (typeof INVOICE_FILTERS)[number];

export interface InvoiceListRow {
  invoice: Pick<InvoiceRow, "id" | "number" | "status" | "title" | "billingType" | "issueDate" | "dueDate" | "currency" | "total" | "amountPaid" | "balanceDue" | "projectId" | "createdAt" | "sentAt">;
  projectName: string;
  projectRef: string;
  billToName: string | null;
  display: ReturnType<typeof displayStatus>;
}

export interface InvoiceSummary {
  outstanding: string;
  overdue: string;
  openCount: number;
  overdueCount: number;
  draftCount: number;
  paidThisMonth: string;
  /** All sums are in this (the organization's) currency; invoices in other currencies are left out of them. */
  currency: string;
  /** Open / overdue invoices in another currency (left out of the sums above). */
  otherCurrencyCount: number;
}

/** Org-wide (or one project's) invoices with filters, plus totals. */
export async function listInvoices(ctx: OrgContext, opts: { projectId?: string; filter?: string; q?: string; today?: string } = {}): Promise<{ rows: InvoiceListRow[]; summary: InvoiceSummary }> {
  assertCan(ctx, "invoices.view");
  if (opts.projectId) await owned(ctx, projects, opts.projectId, "Project");
  const today = opts.today ?? todayIso();
  const conds: (SQL | undefined)[] = [];
  if (opts.projectId) conds.push(eq(invoices.projectId, opts.projectId));
  if (opts.q?.trim()) {
    const q = `%${opts.q.trim().slice(0, 100).replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
    conds.push(or(ilike(invoices.number, q), ilike(projects.name, q), ilike(projects.referenceNumber, q), sql`${invoices.billTo}->>'name' ilike ${q}`));
  }
  const rows = await db
    .select({ invoice: invoices, projectName: projects.name, projectRef: projects.referenceNumber })
    .from(invoices)
    .innerJoin(projects, and(eq(projects.id, invoices.projectId), eq(projects.orgId, ctx.orgId)))
    .where(inOrg(ctx, invoices, ...conds))
    .orderBy(desc(invoices.issueDate), desc(invoices.createdAt))
    .limit(500);
  const all: InvoiceListRow[] = rows.map((r) => ({
    invoice: r.invoice,
    projectName: r.projectName,
    projectRef: r.projectRef,
    billToName: (r.invoice.billTo as InvoiceParty | null)?.name ?? null,
    display: displayStatus(r.invoice.status, r.invoice.dueDate, today),
  }));
  const f = (INVOICE_FILTERS as readonly string[]).includes(opts.filter ?? "") ? (opts.filter as InvoiceFilter) : "all";
  const filtered = all.filter((r) => {
    const s = r.invoice.status;
    switch (f) {
      case "open":
        return s === "sent" || s === "partially_paid";
      case "overdue":
        return r.display === "overdue";
      case "paid":
        return s === "paid";
      case "draft":
        return s === "draft";
      case "void":
        return s === "void";
      default:
        return true;
    }
  });
  return { rows: filtered, summary: await summarize(ctx, all, today) };
}

/** Money is only ever added up within one currency: the organization's (others are counted, not summed). */
async function summarize(ctx: OrgContext, all: InvoiceListRow[], today: string): Promise<InvoiceSummary> {
  const [o] = await db.select({ currency: organizations.currency }).from(organizations).where(eq(organizations.id, ctx.orgId)).limit(1);
  const currency = o?.currency ?? "USD";
  const isOpen = (r: InvoiceListRow) => r.invoice.status === "sent" || r.invoice.status === "partially_paid";
  const rows = all.filter((r) => r.invoice.currency === currency);
  const otherCurrencyCount = all.filter((r) => r.invoice.currency !== currency && isOpen(r)).length;
  const open = rows.filter(isOpen);
  const overdue = open.filter((r) => isOverdue(r.invoice.status, r.invoice.dueDate, today));
  const sum = (xs: InvoiceListRow[]) => money2(xs.reduce((a, r) => a.plus(dec(r.invoice.balanceDue)), new D(0)));
  const monthStart = `${today.slice(0, 7)}-01`;
  const ids = rows.map((r) => r.invoice.id);
  const [paid] = ids.length
    ? await db
        .select({ v: sql<string>`coalesce(sum(${invoicePayments.amount}), 0)::text` })
        .from(invoicePayments)
        .where(inOrg(ctx, invoicePayments, inArray(invoicePayments.invoiceId, ids), eq(invoicePayments.status, "recorded"), sql`${invoicePayments.receivedOn} >= ${monthStart}`))
    : [{ v: "0" }];
  return {
    outstanding: sum(open),
    overdue: sum(overdue),
    openCount: open.length,
    overdueCount: overdue.length,
    draftCount: all.filter((r) => r.invoice.status === "draft").length,
    paidThisMonth: money2(dec(paid.v)),
    currency,
    otherCurrencyCount,
  };
}

/** Home dashboard tile. Null for people who can't see money. */
export async function invoiceDashboard(ctx: OrgContext): Promise<(InvoiceSummary & { oldestOverdue: InvoiceListRow[] }) | null> {
  if (!can(ctx, "invoices.view")) return null;
  const today = todayIso();
  const { rows, summary } = await listInvoices(ctx, { filter: "overdue", today });
  return { ...summary, oldestOverdue: rows.sort((a, b) => a.invoice.dueDate.localeCompare(b.invoice.dueDate)).slice(0, 3) };
}

export async function getInvoice(ctx: OrgContext, id: string) {
  assertCan(ctx, "invoices.view");
  const invoice = await owned(ctx, invoices, id, "Invoice");
  const project = await owned(ctx, projects, invoice.projectId, "Project");
  const [lines, payments, property] = await Promise.all([
    db.select().from(invoiceLines).where(inOrg(ctx, invoiceLines, eq(invoiceLines.invoiceId, id))).orderBy(asc(invoiceLines.sortOrder), asc(invoiceLines.createdAt)),
    db
      .select({ payment: invoicePayments, createdByName: users.name })
      .from(invoicePayments)
      .leftJoin(users, eq(users.id, invoicePayments.createdBy))
      .where(inOrg(ctx, invoicePayments, eq(invoicePayments.invoiceId, id)))
      .orderBy(desc(invoicePayments.receivedOn), desc(invoicePayments.createdAt)),
    ownedOrNull(ctx, properties, project.propertyId, "Property"),
  ]);
  const removerIds = [...new Set(payments.map((p) => p.payment.removedBy).filter((x): x is string => !!x))];
  const removers = removerIds.length ? await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, removerIds)) : [];
  const removerName = new Map(removers.map((r) => [r.id, r.name]));
  const today = todayIso();
  const link = invoice.publicTokenHash ? { createdAt: invoice.publicLinkCreatedAt, revokedAt: invoice.publicLinkRevokedAt, active: !invoice.publicLinkRevokedAt, viewCount: invoice.viewCount, lastViewedAt: invoice.lastViewedAt } : null;
  let check: OverContractCheck | null = null;
  if (invoice.status === "draft") check = await overCheckFor(ctx, db, invoice);
  return {
    invoice,
    project,
    property,
    lines,
    payments: payments.map((p) => ({ ...p.payment, createdByName: p.createdByName, removedByName: p.payment.removedBy ? (removerName.get(p.payment.removedBy) ?? null) : null })),
    display: displayStatus(invoice.status, invoice.dueDate, today),
    link,
    check,
    billTo: invoice.billTo as InvoiceParty | null,
  };
}

/** Project tab: contract basis, what's billed, estimates and invoices. */
export async function projectBilling(ctx: OrgContext, projectId: string) {
  assertCan(ctx, "invoices.view");
  await owned(ctx, projects, projectId, "Project");
  const [basis, billed, list] = await Promise.all([getInvoiceBasis(ctx, projectId), billedToDate(ctx, projectId), listInvoices(ctx, { projectId })]);
  const paid = money2(list.rows.filter((r) => r.invoice.status !== "void").reduce((a, r) => a.plus(dec(r.invoice.amountPaid)), new D(0)));
  const remaining = basis ? money2(D.max(dec(basis.total).minus(dec(billed.total)), 0)) : null;
  const bySource = basis ? await billedBySource(ctx, projectId) : {};
  return { basis, billed, paid, remaining, invoices: list.rows, summary: list.summary, billedBySource: bySource };
}

export { PAYMENT_TERMS_META };
