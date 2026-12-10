import { describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { makeTenant } from "../helpers/ctx";
import { pdfPagesText } from "../helpers/pdf-text";
import { db } from "@/server/db";
import { auditEvents, invoicePayments, invoices, memberships, projectMembers, scopeItems, users } from "@/server/db/schema";
import type { OrgContext } from "@/server/context";
import type { Role } from "@/lib/contracts/domain";
import { createProject } from "@/server/services/projects";
import { approveRevision, createDocument } from "@/server/services/documents";
import { updateEstimate } from "@/server/services/estimates";
import {
  OverContractError,
  addInvoiceLine,
  billedToDate,
  createInvoice,
  createInvoiceLink,
  getInvoice,
  getInvoiceBasis,
  invoiceDashboard,
  listInvoices,
  markInvoiceSent,
  previewInvoice,
  projectBilling,
  recordPayment,
  removeInvoiceLine,
  removePayment,
  reopenInvoice,
  revokeInvoiceLink,
  updateInvoice,
  updateInvoiceLine,
  voidInvoice,
} from "@/server/services/invoices";
import { clearEstimateResponse, createEstimate, listProjectEstimates, markEstimateSent, recordEstimateResponse } from "@/server/services/estimate-flow";
import { getInvoicePdf, recordInvoiceView, resolveInvoiceToken } from "@/server/services/invoice-public";
import { paymentsOverview, savePaymentLink } from "@/server/payments";
import { todayIso } from "@/lib/invoicing/terms";

async function joinAs(owner: OrgContext, role: Role): Promise<OrgContext> {
  const tag = randomUUID().slice(0, 8);
  const [u] = await db.insert(users).values({ email: `inv-${tag}@example.test`, name: `${role} ${tag}`, passwordHash: "x" }).returning();
  await db.insert(memberships).values({ orgId: owner.orgId, userId: u.id, role });
  return { orgId: owner.orgId, userId: u.id, role, plan: owner.plan };
}

async function pricedProject(ctx: OrgContext, name = "Maple St bath") {
  const project = await createProject(ctx, { name });
  await updateEstimate(ctx, project.id, { taxRatePct: "10", defaultMarkupPct: "0" });
  const base = { orgId: ctx.orgId, projectId: project.id, quantityStatus: "confirmed", pricingEnabled: true, status: "proposed" } as const;
  await db.insert(scopeItems).values([
    { ...base, trade: "drywall", proposedAction: "Patch drywall", quantity: "40", unit: "sf", materialUnitCost: "2", laborUnitCost: "3", sortOrder: 0 }, // 200
    { ...base, trade: "electrical", proposedAction: "Replace outlets with GFCI", quantity: "3", unit: "ea", laborUnitCost: "50", sortOrder: 1 }, // 150
    { ...base, trade: "paint", proposedAction: "Paint ceiling", quantity: "1", unit: "ls", materialUnitCost: "100", sortOrder: 2 }, // 100
  ]);
  return project;
}

/** Priced project with an approved Scope of Work: $450 + 10 % tax = $495.00 contract. */
async function contracted(ctx: OrgContext) {
  const project = await pricedProject(ctx);
  const { revision } = await createDocument(ctx, project.id, { kind: "scope_of_work", options: { includePricing: true } });
  await approveRevision(ctx, revision.id, { confirmWarnings: true });
  return project;
}

const codeOf = async (p: Promise<unknown>) => p.then(() => "ok", (e: { code?: string }) => e.code ?? String(e));

describe("contract basis + building invoices", () => {
  it("deposit → progress → final add up to the contract; numbering is INV-0001 per org", async () => {
    const ctx = await makeTenant();
    const p = await contracted(ctx);
    const basis = await getInvoiceBasis(ctx, p.id);
    expect(basis).toMatchObject({ source: "baseline", total: "495.00", amount: "450.00", tax: "45.00" });
    expect(basis!.items).toHaveLength(3);

    const prev = await previewInvoice(ctx, p.id, { type: "deposit", percent: "30" });
    expect(prev.totals.total).toBe("148.50");
    const dep = await createInvoice(ctx, p.id, { type: "deposit", percent: "30" });
    expect(dep).toMatchObject({ number: "INV-0001", status: "draft", billingType: "deposit", title: "Deposit" });
    expect(dep.total).toBe("148.5000");

    const prog = await createInvoice(ctx, p.id, { type: "progress", percent: "50" });
    expect(prog.number).toBe("INV-0002");
    expect(prog.total).toBe("99.0000"); // 247.50 − 148.50

    const fin = await createInvoice(ctx, p.id, { type: "full" });
    expect(fin.number).toBe("INV-0003");
    expect(fin.total).toBe("247.5000");
    expect(fin.title).toBe("Final invoice");
    const v = await getInvoice(ctx, fin.id);
    expect(v.lines.find((l) => l.kind === "previous")).toMatchObject({ amount: "-225.0000", taxAmount: "-22.5000" });

    expect((await billedToDate(ctx, p.id)).total).toBe("495.00");
    expect(await codeOf(createInvoice(ctx, p.id, { type: "full" }))).toBe("invalid"); // nothing left
    const billing = await projectBilling(ctx, p.id);
    expect(billing.remaining).toBe("0.00");

    const other = await makeTenant();
    const op = await createProject(other, { name: "Other" });
    expect((await createInvoice(other, op.id, { type: "deposit", amount: "100" })).number).toBe("INV-0001");
  });

  it("selected lines + custom lines; over-contract needs explicit confirmation (stored + audited)", async () => {
    const ctx = await makeTenant();
    const p = await contracted(ctx);
    const basis = (await getInvoiceBasis(ctx, p.id))!;
    const key = `baseline_item:${basis.items[0].sourceId}`;
    const sel = await createInvoice(ctx, p.id, { type: "lines", sourceKeys: [key], customLines: [{ description: "Dumpster", quantity: "1", unitPrice: "80", taxable: false }] });
    expect(sel.total).toBe("300.0000"); // 220 (drywall + tax) + 80
    expect(await codeOf(createInvoice(ctx, p.id, { type: "lines", sourceKeys: ["baseline_item:nope"] }))).toBe("invalid");

    await expect(createInvoice(ctx, p.id, { type: "full", customLines: [{ description: "Extra", unitPrice: "200", taxable: false }] })).rejects.toBeInstanceOf(OverContractError);
    const over = await createInvoice(ctx, p.id, { type: "full", customLines: [{ description: "Extra", unitPrice: "200", taxable: false }], confirmOverContract: true });
    expect(over.overContractAmount).toBe("200.0000");
    expect(over.overContractConfirmedBy).toBe(ctx.userId);
    const [a] = await db.select().from(auditEvents).where(and(eq(auditEvents.entityId, over.id), eq(auditEvents.action, "invoice.create")));
    expect((a.metadata as Record<string, unknown>).overContractConfirmed).toBe("200.00");
  });

  it("re-checks the guard when a draft grows before sending", async () => {
    const ctx = await makeTenant();
    const p = await contracted(ctx);
    const inv = await createInvoice(ctx, p.id, { type: "full" });
    await addInvoiceLine(ctx, inv.id, { description: "Unbudgeted extra", unitPrice: "50", taxable: false });
    await expect(markInvoiceSent(ctx, inv.id)).rejects.toBeInstanceOf(OverContractError);
    const sent = await markInvoiceSent(ctx, inv.id, { confirmOverContract: true });
    expect(sent.status).toBe("sent");
    expect(sent.overContractAmount).toBe("50.0000");
  });

  it("recording a payment on a draft runs the same over-contract guard as sending", async () => {
    const ctx = await makeTenant();
    const p = await contracted(ctx);
    const inv = await createInvoice(ctx, p.id, { type: "full" });
    await addInvoiceLine(ctx, inv.id, { description: "Unbudgeted extra", unitPrice: "50", taxable: false });
    const pay = { amount: "100", method: "check" as const, receivedOn: "2026-12-01" };
    await expect(recordPayment(ctx, inv.id, pay)).rejects.toBeInstanceOf(OverContractError);
    expect((await db.select().from(invoicePayments).where(eq(invoicePayments.invoiceId, inv.id)))).toHaveLength(0);
    expect((await db.select().from(invoices).where(eq(invoices.id, inv.id)))[0].status).toBe("draft");
    const r = await recordPayment(ctx, inv.id, pay, { confirmOverContract: true });
    expect(r.invoice).toMatchObject({ status: "partially_paid", overContractAmount: "50.0000", overContractConfirmedBy: ctx.userId });
    const [a] = await db.select().from(auditEvents).where(and(eq(auditEvents.entityId, inv.id), eq(auditEvents.action, "invoice.payment_record")));
    expect((a.metadata as Record<string, unknown>).overContract).toBe("50.00");
  });

  it("works without a contract (fixed deposit / own lines only)", async () => {
    const ctx = await makeTenant();
    const p = await createProject(ctx, { name: "No contract" });
    expect(await getInvoiceBasis(ctx, p.id)).toBeNull();
    expect(await codeOf(createInvoice(ctx, p.id, { type: "deposit", percent: "20" }))).toBe("invalid");
    expect(await codeOf(createInvoice(ctx, p.id, { type: "progress", percent: "20" }))).toBe("invalid");
    const inv = await createInvoice(ctx, p.id, { type: "deposit", amount: "1,250.50" });
    expect(inv.total).toBe("1250.5000");
  });
});

describe("editing drafts", () => {
  it("custom lines are fully editable, contract lines only in wording, re-taxed on rate change", async () => {
    const ctx = await makeTenant();
    const p = await contracted(ctx);
    const inv = await createInvoice(ctx, p.id, { type: "deposit", percent: "10" });
    const { line } = await addInvoiceLine(ctx, inv.id, { description: "Permit", quantity: "2", unitPrice: "12.50", taxable: true });
    expect(line.amount).toBe("25.0000");
    expect(line.taxAmount).toBe("2.5000"); // 10 % project rate
    await updateInvoice(ctx, inv.id, { taxRatePct: "8.25", terms: "net_30", issueDate: "2026-12-01", notes: "Thanks!" });
    let v = await getInvoice(ctx, inv.id);
    expect(v.invoice.title).toBe("Deposit"); // untouched fields stay as they were
    await updateInvoice(ctx, inv.id, { billTo: { name: "Pat Client", email: "", address: "1 Main St\nSpringfield" } });
    v = await getInvoice(ctx, inv.id);
    expect(v.billTo).toMatchObject({ name: "Pat Client", email: null, addressLines: ["1 Main St", "Springfield"] });
    expect(v.invoice.notes).toBe("Thanks!");
    expect(v.invoice.dueDate).toBe("2026-12-31");
    expect(v.lines.find((l) => l.id === line.id)!.taxAmount).toBe("2.0600");
    expect(v.invoice.total).toBe("76.5600"); // 49.50 deposit + 25 + 2.06
    const dep = v.lines.find((l) => l.kind === "deposit")!;
    expect(await codeOf(updateInvoiceLine(ctx, dep.id, { unitPrice: "1" }))).toBe("invalid");
    await updateInvoiceLine(ctx, dep.id, { description: "Deposit to book the job" });
    const { line: edited } = await updateInvoiceLine(ctx, line.id, { description: "Permit fee" });
    expect(edited).toMatchObject({ description: "Permit fee", quantity: "2.0000", taxable: true }); // partial edit keeps qty / tax
    await removeInvoiceLine(ctx, line.id);
    expect((await getInvoice(ctx, inv.id)).invoice.total).toBe("49.5000");
    expect(await codeOf(updateInvoice(ctx, inv.id, { issueDate: "2026-12-10", dueDate: "2026-12-01" }))).toBe("invalid");
    await markInvoiceSent(ctx, inv.id);
    expect(await codeOf(addInvoiceLine(ctx, inv.id, { description: "Late", unitPrice: "1" }))).toBe("invalid");
  });
});

describe("payments, status, void", () => {
  it("sent → partially paid → paid; can't exceed the balance; removal is soft and audited", async () => {
    const ctx = await makeTenant();
    const p = await contracted(ctx);
    const inv = await createInvoice(ctx, p.id, { type: "deposit", percent: "30" }); // 148.50
    await markInvoiceSent(ctx, inv.id);
    const r1 = await recordPayment(ctx, inv.id, { amount: "100", method: "check", receivedOn: "2026-12-01", reference: "1042" });
    expect(r1.invoice).toMatchObject({ status: "partially_paid", amountPaid: "100.0000", balanceDue: "48.5000" });
    expect(await codeOf(recordPayment(ctx, inv.id, { amount: "48.51", method: "cash", receivedOn: "2026-12-01" }))).toBe("invalid");
    expect(await codeOf(recordPayment(ctx, inv.id, { amount: "1.005", method: "cash", receivedOn: "2026-12-01" }))).toBe("invalid");
    expect(await codeOf(recordPayment(ctx, inv.id, { amount: "1", method: "cash", receivedOn: "2099-01-01" }))).toBe("invalid");
    const r2 = await recordPayment(ctx, inv.id, { amount: "48.50", method: "ach", receivedOn: "2026-12-02" });
    expect(r2.invoice.status).toBe("paid");
    expect(r2.invoice.paidAt).not.toBeNull();
    expect(await codeOf(recordPayment(ctx, inv.id, { amount: "0.01", method: "cash", receivedOn: "2026-12-02" }))).toBe("invalid");

    // can't void or reopen with payments
    expect(await codeOf(voidInvoice(ctx, inv.id, "mistake"))).toBe("invalid");
    expect(await codeOf(reopenInvoice(ctx, inv.id))).toBe("invalid");

    const member = await joinAs(ctx, "member");
    expect(await codeOf(removePayment(member, r1.payment.id, "typo"))).toBe("forbidden");
    const u = await removePayment(ctx, r1.payment.id, "Check bounced");
    expect(u).toMatchObject({ status: "partially_paid", amountPaid: "48.5000", balanceDue: "100.0000" });
    expect(u.paidAt).toBeNull();
    const [pay] = await db.select().from(invoicePayments).where(eq(invoicePayments.id, r1.payment.id));
    expect(pay).toMatchObject({ status: "removed", removeReason: "Check bounced", removedBy: ctx.userId });
    expect(await codeOf(removePayment(ctx, r1.payment.id, "again"))).toBe("invalid");
    const audits = await db.select().from(auditEvents).where(eq(auditEvents.entityId, inv.id));
    expect(audits.map((a) => a.action)).toEqual(expect.arrayContaining(["invoice.create", "invoice.send", "invoice.payment_record", "invoice.payment_remove"]));
  });

  it("a payment on a draft marks it sent; void releases the billed amount", async () => {
    const ctx = await makeTenant();
    const p = await contracted(ctx);
    const inv = await createInvoice(ctx, p.id, { type: "deposit", amount: "100" });
    const r = await recordPayment(ctx, inv.id, { amount: "40", method: "card", receivedOn: "2026-12-01" });
    expect(r.invoice.status).toBe("partially_paid");
    expect(r.invoice.sentAt).not.toBeNull();

    const inv2 = await createInvoice(ctx, p.id, { type: "deposit", amount: "50" });
    expect((await billedToDate(ctx, p.id)).total).toBe("150.00");
    const v = await voidInvoice(ctx, inv2.id, "Duplicate");
    expect(v).toMatchObject({ status: "void", voidReason: "Duplicate", balanceDue: "0.0000" });
    expect((await billedToDate(ctx, p.id)).total).toBe("100.00");
    expect(await codeOf(recordPayment(ctx, inv2.id, { amount: "1", method: "cash", receivedOn: "2026-12-01" }))).toBe("invalid");
    expect(await codeOf(markInvoiceSent(ctx, inv2.id))).toBe("invalid");
  });

  it("summary totals only add up invoices in the organization's currency", async () => {
    const ctx = await makeTenant();
    const p = await createProject(ctx, { name: "Two currencies" });
    const a = await createInvoice(ctx, p.id, { type: "deposit", amount: "100" });
    const b = await createInvoice(ctx, p.id, { type: "deposit", amount: "70" });
    await markInvoiceSent(ctx, a.id);
    await markInvoiceSent(ctx, b.id);
    await db.update(invoices).set({ currency: "EUR" }).where(eq(invoices.id, b.id));
    await recordPayment(ctx, b.id, { amount: "20", method: "cash", receivedOn: todayIso() });
    const { summary, rows } = await listInvoices(ctx, {});
    expect(rows).toHaveLength(2);
    expect(summary).toMatchObject({ currency: "USD", outstanding: "100.00", openCount: 1, paidThisMonth: "0.00", otherCurrencyCount: 1 });
  });

  it("lists with filters, totals and a derived overdue status", async () => {
    const ctx = await makeTenant();
    const p = await contracted(ctx);
    const a = await createInvoice(ctx, p.id, { type: "deposit", amount: "100", issueDate: "2026-01-01", terms: "net_15" });
    await markInvoiceSent(ctx, a.id); // due 2026-01-16 → overdue
    const b = await createInvoice(ctx, p.id, { type: "deposit", amount: "50" });
    await markInvoiceSent(ctx, b.id);
    await recordPayment(ctx, b.id, { amount: "50", method: "cash", receivedOn: "2026-12-05" });
    await createInvoice(ctx, p.id, { type: "deposit", amount: "25" }); // draft
    const today = "2026-12-10";
    const all = await listInvoices(ctx, { today });
    expect(all.rows).toHaveLength(3);
    expect(all.summary).toMatchObject({ outstanding: "100.00", overdue: "100.00", openCount: 1, overdueCount: 1, draftCount: 1, paidThisMonth: "50.00" });
    expect((await listInvoices(ctx, { filter: "overdue", today })).rows.map((r) => r.invoice.number)).toEqual([a.number]);
    expect((await listInvoices(ctx, { filter: "paid", today })).rows).toHaveLength(1);
    expect((await listInvoices(ctx, { filter: "draft", today })).rows).toHaveLength(1);
    expect((await listInvoices(ctx, { q: a.number, today })).rows).toHaveLength(1);
    expect((await listInvoices(ctx, { q: "%", today })).rows).toHaveLength(0);
    const dash = await invoiceDashboard(ctx);
    expect(dash!.overdueCount).toBe(1);
  });
});

describe("client link /invoice/[token]", () => {
  it("only the hash is stored; revocable; a new link ends the old; drafts aren't shown", async () => {
    const ctx = await makeTenant();
    const p = await contracted(ctx);
    const inv = await createInvoice(ctx, p.id, { type: "deposit", percent: "30" });
    const { token, path } = await createInvoiceLink(ctx, inv.id);
    expect(path).toBe(`/invoice/${token}`);
    const [row] = await db.select().from(invoices).where(eq(invoices.id, inv.id));
    expect(row.status).toBe("sent");
    expect(row.publicTokenHash).not.toContain(token);
    const r = await recordInvoiceView(token, { ip: "203.0.113.9" });
    expect(r.state).toBe("ok");
    if (r.state === "ok") expect(r.document).toMatchObject({ number: "INV-0001", total: "148.50", balanceDue: "148.50", payOnline: { kind: "none" } });
    expect((await getInvoice(ctx, inv.id)).link).toMatchObject({ active: true, viewCount: 1 });

    expect((await resolveInvoiceToken("x".repeat(43))).state).toBe("not_found");
    expect((await resolveInvoiceToken("../../etc")).state).toBe("not_found");

    await savePaymentLink(ctx, "pay.example.com/acme");
    const withLink = await resolveInvoiceToken(token);
    expect(withLink.state === "ok" && withLink.document.payOnline).toEqual({ kind: "link", url: "https://pay.example.com/acme" });

    await revokeInvoiceLink(ctx, inv.id);
    expect((await resolveInvoiceToken(token)).state).toBe("revoked");
    const second = await createInvoiceLink(ctx, inv.id);
    expect((await resolveInvoiceToken(token)).state).toBe("not_found");
    expect((await resolveInvoiceToken(second.token)).state).toBe("ok");
    await reopenInvoice(ctx, inv.id);
    expect((await resolveInvoiceToken(second.token)).state).toBe("unavailable");
  });
});

describe("estimate flow", () => {
  it("draft → sent → accepted (recorded); an accepted estimate becomes the contract without a SOW", async () => {
    const ctx = await makeTenant();
    const p = await pricedProject(ctx, "Estimate only");
    const { document, revision } = await createEstimate(ctx, p.id);
    expect(document.kind).toBe("estimate");
    let [e] = await listProjectEstimates(ctx, p.id);
    expect(e.state.status).toBe("draft");
    expect(e.state.readyToSend).toBe(false);
    expect(await codeOf(markEstimateSent(ctx, document.id))).toBe("invalid"); // not approved yet

    await approveRevision(ctx, revision.id, { confirmWarnings: true });
    [e] = await listProjectEstimates(ctx, p.id);
    expect(e.state).toMatchObject({ status: "draft", readyToSend: true });
    expect(e.pricing?.total).toBe("495.00");

    await markEstimateSent(ctx, document.id);
    [e] = await listProjectEstimates(ctx, p.id);
    expect(e.state.status).toBe("sent");
    expect(e.state.validUntil).not.toBeNull();
    expect(await getInvoiceBasis(ctx, p.id)).toBeNull();

    await recordEstimateResponse(ctx, document.id, { response: "accepted", method: "paper", note: "Signed copy in the truck" });
    [e] = await listProjectEstimates(ctx, p.id);
    expect(e.state).toMatchObject({ status: "accepted", responseMethod: "paper" });
    const basis = await getInvoiceBasis(ctx, p.id);
    expect(basis).toMatchObject({ source: "estimate", total: "495.00" });
    expect(basis!.items.length).toBeGreaterThan(0);
    const dep = await createInvoice(ctx, p.id, { type: "deposit", percent: "50" });
    expect(dep.total).toBe("247.5000");

    await clearEstimateResponse(ctx, document.id);
    [e] = await listProjectEstimates(ctx, p.id);
    expect(e.state.status).toBe("sent");
    await recordEstimateResponse(ctx, document.id, { response: "declined", method: "phone" });
    [e] = await listProjectEstimates(ctx, p.id);
    expect(e.state.status).toBe("declined");
    const audits = await db.select({ action: auditEvents.action }).from(auditEvents).where(eq(auditEvents.entityId, document.id));
    expect(audits.map((a) => a.action)).toEqual(expect.arrayContaining(["estimate.create", "estimate.mark_sent", "estimate.accept", "estimate.response_clear", "estimate.decline"]));
  });
});

describe("tenant isolation, roles and plans", () => {
  it("another org gets not found everywhere", async () => {
    const a = await makeTenant();
    const b = await makeTenant();
    const p = await contracted(a);
    const inv = await createInvoice(a, p.id, { type: "deposit", amount: "100" });
    await markInvoiceSent(a, inv.id);
    const { payment } = await recordPayment(a, inv.id, { amount: "10", method: "cash", receivedOn: "2026-12-01" });
    expect(await codeOf(getInvoice(b, inv.id))).toBe("not_found");
    expect(await codeOf(recordPayment(b, inv.id, { amount: "1", method: "cash", receivedOn: "2026-12-01" }))).toBe("not_found");
    expect(await codeOf(removePayment(b, payment.id, "nope"))).toBe("not_found");
    expect(await codeOf(voidInvoice(b, inv.id, "nope"))).toBe("not_found");
    expect(await codeOf(createInvoice(b, p.id, { type: "deposit", amount: "1" }))).toBe("not_found");
    expect(await codeOf(createInvoiceLink(b, inv.id))).toBe("not_found");
    expect(await codeOf(getInvoicePdf(b, inv.id))).toBe("not_found");
    expect(await codeOf(listProjectEstimates(b, p.id))).toBe("not_found");
    expect((await listInvoices(b)).rows).toHaveLength(0);
    expect(await codeOf(getInvoice(a, "not-a-uuid"))).toBe("not_found");
  });

  it("field techs never see invoices; viewers read only; estimators can't remove payments", async () => {
    const owner = await makeTenant({ plan: "business" });
    const p = await contracted(owner);
    const inv = await createInvoice(owner, p.id, { type: "deposit", amount: "100" });
    const [tech, viewer, est] = [await joinAs(owner, "field_tech"), await joinAs(owner, "viewer"), await joinAs(owner, "member")];
    await db.insert(projectMembers).values({ orgId: owner.orgId, projectId: p.id, userId: tech.userId });

    expect(await codeOf(listInvoices(tech))).toBe("forbidden");
    expect(await codeOf(getInvoice(tech, inv.id))).toBe("forbidden");
    expect(await codeOf(projectBilling(tech, p.id))).toBe("forbidden");
    expect(await codeOf(recordPayment(tech, inv.id, { amount: "1", method: "cash", receivedOn: "2026-12-01" }))).toBe("forbidden");
    expect(await invoiceDashboard(tech)).toBeNull();
    expect((await db.select().from(invoices).where(eq(invoices.id, inv.id))).length).toBe(1); // still there

    expect((await getInvoice(viewer, inv.id)).invoice.number).toBe(inv.number);
    expect((await listInvoices(viewer)).rows).toHaveLength(1);
    expect(await codeOf(createInvoice(viewer, p.id, { type: "deposit", amount: "1" }))).toBe("forbidden");
    expect(await codeOf(recordPayment(viewer, inv.id, { amount: "1", method: "cash", receivedOn: "2026-12-01" }))).toBe("forbidden");
    expect(await codeOf(createInvoiceLink(viewer, inv.id))).toBe("forbidden");
    expect(await codeOf(voidInvoice(viewer, inv.id, "nope"))).toBe("forbidden");
    expect(await codeOf(savePaymentLink(viewer, "https://pay.example.com"))).toBe("forbidden");

    const { payment } = await recordPayment(est, inv.id, { amount: "10", method: "cash", receivedOn: "2026-12-01" });
    expect(await codeOf(removePayment(est, payment.id, "oops"))).toBe("forbidden");
    expect(await codeOf(savePaymentLink(est, "https://pay.example.com"))).toBe("forbidden");
    expect((await paymentsOverview(est)).canManage).toBe(false);
    expect((await paymentsOverview(owner)).canManage).toBe(true);
  });

  it("Free plan: no new invoices or payments (existing ones stay viewable)", async () => {
    const ctx = await makeTenant({ plan: "free" });
    const p = await createProject(ctx, { name: "Free job" });
    expect(await codeOf(createInvoice(ctx, p.id, { type: "deposit", amount: "100" }))).toBe("forbidden");
    expect(await codeOf(previewInvoice(ctx, p.id, { type: "deposit", amount: "100" }))).toBe("forbidden");
    expect((await listInvoices(ctx)).rows).toHaveLength(0);
    const solo = await makeTenant({ plan: "solo" });
    const sp = await createProject(solo, { name: "Solo job" });
    expect((await createInvoice(solo, sp.id, { type: "deposit", amount: "100" })).number).toBe("INV-0001");
    expect((await paymentsOverview(solo)).planAllows).toBe(false); // online payments: Pro+
  });
});

describe("invoice PDF", () => {
  it("renders a branded PDF with the number, lines and balance", async () => {
    const ctx = await makeTenant();
    const p = await contracted(ctx);
    const inv = await createInvoice(ctx, p.id, { type: "deposit", percent: "30" });
    const draft = await getInvoicePdf(ctx, inv.id);
    expect(draft.filename).toBe("INV-0001-DRAFT.pdf");
    await markInvoiceSent(ctx, inv.id);
    await recordPayment(ctx, inv.id, { amount: "48.50", method: "check", receivedOn: "2026-12-01", reference: "1042" });
    const { pdf, filename } = await getInvoicePdf(ctx, inv.id);
    expect(filename).toBe("INV-0001.pdf");
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    const text = (await pdfPagesText(pdf)).join("\n");
    expect(text).toContain("INV-0001");
    expect(text).toContain("Deposit");
    expect(text).toContain("$148.50");
    expect(text).toContain("$100.00"); // balance due
  });

  it("a voided invoice tells the client only that it was voided (the reason is internal)", async () => {
    const ctx = await makeTenant();
    const p = await contracted(ctx);
    const inv = await createInvoice(ctx, p.id, { type: "deposit", amount: "100" });
    const { token } = await createInvoiceLink(ctx, inv.id);
    await voidInvoice(ctx, inv.id, "Client is slow to pay, rebill later");
    const r = await resolveInvoiceToken(token);
    expect(r.state).toBe("ok");
    if (r.state !== "ok") return;
    expect(JSON.stringify(r.document)).not.toContain("slow to pay");
    const text = (await pdfPagesText((await getInvoicePdf(ctx, inv.id)).pdf)).join("\n");
    expect(text).toContain("This invoice was voided");
    expect(text).not.toContain("slow to pay");
  });
});
