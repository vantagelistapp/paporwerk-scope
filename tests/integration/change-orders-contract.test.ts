import { describe, it, expect } from "vitest";
import sharp from "sharp";
import { eq } from "drizzle-orm";
import { makeTenant } from "../helpers/ctx";
import { db } from "@/server/db";
import { auditEvents, changeOrders, contractBaselines, scopeItems, signatureRequests } from "@/server/db/schema";
import type { OrgContext } from "@/server/context";
import { createProject } from "@/server/services/projects";
import { approveRevision, createDocument, regenerate } from "@/server/services/documents";
import { updateEstimate, updateScopeItemPricing } from "@/server/services/estimates";
import { createSignatureRequest, declineSignature, signDocument } from "@/server/services/signatures";
import { submitAcknowledgment, createShareLink } from "@/server/services/sharing";
import {
  addBaselineChanges,
  addChangeOrderLine,
  approveChangeOrder,
  changeOrderLogCsv,
  copyScopeItemsToChangeOrder,
  createChangeOrder,
  deleteChangeOrder,
  getChangeOrder,
  lineMeta,
  listChangeOrders,
  markChangeOrderStatus,
  setModifyLineQuantity,
  updateChangeOrder,
} from "@/server/services/change-orders";
import { getContractBaseline, getContractSummary, listUnbudgetedItems } from "@/server/services/contract";
import { sendChangeOrderForSignature } from "@/server/services/change-order-signoff";
import { ESIGN_CONSENT_VERSION } from "@/lib/contracts/esign";

const meta = { ip: "203.0.113.7", userAgent: "vitest" };
async function signInput(snapshotSha256: string) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="200"><path d="M20 150 C 80 20, 160 180, 240 60 S 400 160, 560 40" stroke="#0B141A" stroke-width="6" fill="none"/></svg>`;
  const signature = `data:image/png;base64,${(await sharp(Buffer.from(svg)).png().toBuffer()).toString("base64")}`;
  return { typedName: "Pat Client", consent: true as const, consentVersion: ESIGN_CONSENT_VERSION, signature, snapshotSha256, timezone: "America/Chicago" };
}

/** Project with 3 priced items, 10% tax, and an approved Scope of Work (with pricing). */
async function contracted(ctx: OrgContext) {
  const project = await createProject(ctx, { name: "Maple St bath" });
  await updateEstimate(ctx, project.id, { taxRatePct: "10", defaultMarkupPct: "0" });
  const base = { orgId: ctx.orgId, projectId: project.id, quantityStatus: "confirmed", pricingEnabled: true, status: "proposed" } as const;
  const [drywall, outlets, paint] = await db
    .insert(scopeItems)
    .values([
      { ...base, trade: "drywall", proposedAction: "Patch drywall", quantity: "40", unit: "sf", materialUnitCost: "2", laborUnitCost: "3", sortOrder: 0 }, // 200
      { ...base, trade: "electrical", proposedAction: "Replace outlets with GFCI", quantity: "3", unit: "ea", laborUnitCost: "50", sortOrder: 1 }, // 150
      { ...base, trade: "paint", proposedAction: "Paint ceiling", quantity: null, unit: "ls", materialUnitCost: "100", sortOrder: 2 }, // 100
    ])
    .returning();
  const { document, revision } = await createDocument(ctx, project.id, { kind: "scope_of_work", options: { includePricing: true } });
  await approveRevision(ctx, revision.id, { confirmWarnings: true });
  return { project, document, revision, drywall, outlets, paint };
}

describe("contract baseline", () => {
  it("is captured when the Scope of Work is approved, with the price snapshot", async () => {
    const a = await makeTenant();
    const { project, revision, drywall } = await contracted(a);
    const b = await getContractBaseline(a, project.id);
    expect(b?.revisionId).toBe(revision.id);
    expect(b?.source).toBe("approved");
    expect(b?.total).toBe("495.0000"); // 450 + 10%
    expect(b?.itemCount).toBe(3);
    expect(b?.pricedCount).toBe(3);
    // Later scope edits don't change the baseline
    await updateScopeItemPricing(a, drywall.id, { materialUnitCost: "9" });
    expect((await getContractSummary(a, project.id)).summary.original).toBe("495.00");
    const [ev] = await db.select().from(auditEvents).where(eq(auditEvents.entityId, b!.id));
    expect(ev.action).toBe("contract.baseline_capture");
  });

  it("client signature locks the baseline; a later SOW approval does not replace it", async () => {
    const a = await makeTenant();
    const { project, document, revision, drywall } = await contracted(a);
    const { token } = await createSignatureRequest(a, revision.id, { signerName: "Pat Client" });
    await signDocument(token, await signInput(revision.snapshotSha256), meta);
    const signed = await getContractBaseline(a, project.id);
    expect(signed?.source).toBe("signed");
    expect(signed?.revisionId).toBe(revision.id);
    await updateScopeItemPricing(a, drywall.id, { quantity: "400" });
    const r2 = await regenerate(a, document.id, "More drywall");
    await approveRevision(a, r2.id, { confirmWarnings: true });
    const after = await getContractBaseline(a, project.id);
    expect(after?.id).toBe(signed?.id);
    expect(after?.total).toBe("495.0000");
    expect(await db.select().from(contractBaselines).where(eq(contractBaselines.projectId, project.id))).toHaveLength(1);
  });

  it("projects without an approved SOW have no baseline (original = 0)", async () => {
    const a = await makeTenant();
    const p = await createProject(a, { name: "No contract" });
    const s = await getContractSummary(a, p.id);
    expect(s.baseline).toBeNull();
    expect(s.summary.revised).toBe("0.00");
    const co = await createChangeOrder(a, p.id, { title: "X" });
    await expect(addBaselineChanges(a, co.id, [{ action: "remove", itemId: "00000000-0000-4000-8000-000000000000" }])).rejects.toThrow(/no approved contract/);
  });
});

describe("change orders against the baseline", () => {
  it("add / remove / modify lines show price deltas; totals use tax; revised total counts only approved", async () => {
    const a = await makeTenant();
    const { project, drywall, outlets, paint } = await contracted(a);
    const co = await createChangeOrder(a, project.id, { title: "Bath changes", reason: "customer_request", scheduleImpactDays: 2 });
    const lines = await addBaselineChanges(a, co.id, [
      { action: "modify", itemId: drywall.id, newQuantity: "50" },
      { action: "remove", itemId: outlets.id },
    ]);
    expect(lines.map((l) => [l.coChange, l.isCredit, l.quantity, l.baselineQuantity])).toEqual([
      ["modify", false, "10.0000", "40.0000"],
      ["remove", true, "3.0000", "3.0000"],
    ]);
    expect(lineMeta(lines[0]).newQuantity).toBe("50");
    const fan = await addChangeOrderLine(a, co.id, { proposedAction: "Install exhaust fan", quantity: "1", unit: "ea" });
    await updateScopeItemPricing(a, fan.id, { laborUnitCost: "200" });
    expect(fan.coChange).toBe("add");

    // duplicates and zero deltas are rejected
    await expect(addBaselineChanges(a, co.id, [{ action: "remove", itemId: drywall.id }])).rejects.toThrow(/already changed/);
    await expect(addBaselineChanges(a, co.id, [{ action: "modify", itemId: paint.id, newQuantity: "2" }])).rejects.toThrow(/no contract quantity/);
    // quantity edits go through the new-quantity field
    await expect(updateScopeItemPricing(a, lines[0].id, { quantity: "3" })).rejects.toThrow(/new quantity/);

    const d = await getChangeOrder(a, co.id);
    const delta = new Map(d.pricing.result.lines.map((l) => [l.id, l.total]));
    expect(delta.get(lines[0].id)).toBe("50.00");
    expect(delta.get(lines[1].id)).toBe("-150.00");
    expect(delta.get(fan.id)).toBe("200.00");
    expect(d.pricing.result.subtotal).toBe("100.00");
    expect(d.pricing.result.tax).toBe("10.00");
    expect(d.pricing.result.total).toBe("110.00");

    // reduce drywall below contract → becomes a credit
    const m = await setModifyLineQuantity(a, lines[0].id, "30");
    expect([m.isCredit, m.quantity]).toEqual([true, "10.0000"]);
    await expect(setModifyLineQuantity(a, lines[0].id, "40")).rejects.toThrow(/same as the contract/);
    await setModifyLineQuantity(a, lines[0].id, "50");

    let s = (await getContractSummary(a, project.id)).summary;
    expect([s.original, s.pending, s.revised, s.draftCount]).toEqual(["495.00", "0.00", "495.00", 1]);

    await markChangeOrderStatus(a, co.id, "issued");
    s = (await getContractSummary(a, project.id)).summary;
    expect([s.pending, s.revised, s.pendingCount]).toEqual(["110.00", "495.00", 1]);

    const ap = await approveChangeOrder(a, co.id, { method: "internal", note: "Owner approved on site walk" });
    expect([ap.status, ap.approvalMethod, ap.approvedTotal]).toEqual(["approved", "internal", "110.0000"]);
    s = (await getContractSummary(a, project.id)).summary;
    expect([s.approvedNet, s.pending, s.revised, s.approvedScheduleDays]).toEqual(["110.00", "0.00", "605.00", 2]);

    // locked after approval: content, status and price
    await expect(updateChangeOrder(a, co.id, { title: "x" })).rejects.toThrow(/approved/);
    await expect(addBaselineChanges(a, co.id, [{ action: "remove", itemId: paint.id }])).rejects.toThrow(/approved/);
    await expect(updateScopeItemPricing(a, fan.id, { laborUnitCost: "999" })).rejects.toThrow(/approved/);
    await expect(markChangeOrderStatus(a, co.id, "draft")).rejects.toThrow(/locked/);
    await expect(deleteChangeOrder(a, co.id)).rejects.toThrow(/draft or void/);
    await updateEstimate(a, project.id, { taxRatePct: "20" });
    expect((await getContractSummary(a, project.id)).summary.revised).toBe("605.00");

    // void requires a reason and removes it from the revised total
    await expect(markChangeOrderStatus(a, co.id, "void")).rejects.toThrow(/reason/);
    const v = await markChangeOrderStatus(a, co.id, "void", { reason: "Client cancelled the fan" });
    expect([v.status, v.voidReason]).toEqual(["void", "Client cancelled the fan"]);
    expect(v.voidedBy).toBe(a.userId);
    s = (await getContractSummary(a, project.id)).summary;
    expect([s.revised, s.voidCount]).toEqual(["495.00", 1]);
    await expect(deleteChangeOrder(a, co.id)).rejects.toThrow(/approved once/);

    const hist = (await getChangeOrder(a, co.id)).history.map((h) => h.label);
    expect(hist).toEqual(expect.arrayContaining(["Created", "Sent", "Approved", "Voided", "Contract items changed"]));

    const { csv, filename } = await changeOrderLogCsv(a, project.id);
    expect(filename).toMatch(/change-order-log\.csv$/);
    expect(csv).toContain("CO-001,Bath changes,Void");
    expect(csv).toContain("Internal approval (no client signature)");
    expect(csv).toContain("Client cancelled the fan");
    expect(csv).toContain("Revised contract total,,,,,,,495.00");
  });

  it("new field captures after the contract can be added as CO work", async () => {
    const a = await makeTenant();
    const { project } = await contracted(a);
    const [extra] = await db.insert(scopeItems).values({ orgId: a.orgId, projectId: project.id, trade: "plumbing", proposedAction: "Replace corroded shutoff valve", quantity: "1", unit: "ea", quantityStatus: "confirmed" }).returning();
    expect((await listUnbudgetedItems(a, project.id)).map((i) => i.id)).toEqual([extra.id]);
    const co = await createChangeOrder(a, project.id, { title: "Hidden valve", reason: "hidden_condition" });
    const [line] = await copyScopeItemsToChangeOrder(a, co.id, [extra.id], "add");
    expect([line.coChange, line.sourceItemId]).toEqual(["add", extra.id]);
    expect(await listUnbudgetedItems(a, project.id)).toEqual([]);
  });
});

describe("sign-off", () => {
  it("send for signature generates the CO document, signing approves + locks the price", async () => {
    const a = await makeTenant();
    const { project, outlets } = await contracted(a);
    const co = await createChangeOrder(a, project.id, { title: "Drop GFCIs" });
    await addBaselineChanges(a, co.id, [{ action: "remove", itemId: outlets.id }]);
    const sent = await sendChangeOrderForSignature(a, co.id, { signerName: "Pat Client", signerEmail: "pat@example.test" });
    expect(sent.path).toBe(`/sign/${sent.token}`);
    let [row] = await db.select().from(changeOrders).where(eq(changeOrders.id, co.id));
    expect(row.status).toBe("issued");
    expect(row.sentAt).not.toBeNull();
    const [req] = await db.select().from(signatureRequests).where(eq(signatureRequests.id, sent.requestId));
    await signDocument(sent.token, await signInput(req.snapshotSha256), meta);
    [row] = await db.select().from(changeOrders).where(eq(changeOrders.id, co.id));
    expect([row.status, row.approvalMethod, row.approvedTotal]).toEqual(["approved", "client_signature", "-165.0000"]);
    const s = (await getContractSummary(a, project.id)).summary;
    expect([s.approvedCredits, s.revised]).toEqual(["-165.00", "330.00"]);
    const d = await getChangeOrder(a, co.id);
    expect(d.signatures[0].state).toBe("signed");
    expect(d.history.map((h) => h.label)).toEqual(expect.arrayContaining(["Sent for client signature", "Signed by client", "Approved"]));
    await expect(sendChangeOrderForSignature(a, co.id, { signerName: "Pat Client" })).rejects.toThrow(/already approved/);
  });

  it("resending regenerates the document and withdraws the old link; client decline → declined", async () => {
    const a = await makeTenant();
    const { project, outlets } = await contracted(a);
    const co = await createChangeOrder(a, project.id, { title: "Drop GFCIs" });
    await addBaselineChanges(a, co.id, [{ action: "remove", itemId: outlets.id }]);
    const first = await sendChangeOrderForSignature(a, co.id, { signerName: "Pat Client" });
    const second = await sendChangeOrderForSignature(a, co.id, { signerName: "Pat Client" });
    expect(second.documentId).toBe(first.documentId);
    expect(second.revisionCode).not.toBe(first.revisionCode);
    const [old] = await db.select().from(signatureRequests).where(eq(signatureRequests.id, first.requestId));
    expect(old.status).toBe("revoked");
    const [req] = await db.select().from(signatureRequests).where(eq(signatureRequests.id, second.requestId));
    await declineSignature(second.token, { reason: "Want to keep GFCIs", snapshotSha256: req.snapshotSha256 }, meta);
    const [row] = await db.select().from(changeOrders).where(eq(changeOrders.id, co.id));
    expect(row.status).toBe("declined");
    expect((await getContractSummary(a, project.id)).summary.revised).toBe("495.00");
  });

  it("reopening to draft withdraws open signature links", async () => {
    const a = await makeTenant();
    const { project, outlets } = await contracted(a);
    const co = await createChangeOrder(a, project.id, { title: "Drop GFCIs" });
    await addBaselineChanges(a, co.id, [{ action: "remove", itemId: outlets.id }]);
    const sent = await sendChangeOrderForSignature(a, co.id, { signerName: "Pat Client" });
    await markChangeOrderStatus(a, co.id, "draft");
    const [req] = await db.select().from(signatureRequests).where(eq(signatureRequests.id, sent.requestId));
    expect(req.status).toBe("revoked");
  });

  it("a share-link acknowledgment is a review, not an approval", async () => {
    const a = await makeTenant();
    const { project, outlets } = await contracted(a);
    const co = await createChangeOrder(a, project.id, { title: "Drop GFCIs" });
    await addBaselineChanges(a, co.id, [{ action: "remove", itemId: outlets.id }]);
    await markChangeOrderStatus(a, co.id, "issued");
    const { revision } = await createDocument(a, project.id, { kind: "change_order", options: { changeOrderId: co.id } });
    await approveRevision(a, revision.id, { confirmWarnings: true });
    const { token } = await createShareLink(a, revision.id);
    await submitAcknowledgment(token, { signerName: "Pat", response: "acknowledged", snapshotSha256: revision.snapshotSha256 }, meta);
    const [row] = await db.select().from(changeOrders).where(eq(changeOrders.id, co.id));
    expect(row.status).toBe("acknowledged");
    const s = (await getContractSummary(a, project.id)).summary;
    expect([s.pending, s.revised]).toEqual(["-165.00", "495.00"]);
    // paper signature can then be recorded by a member
    const member: OrgContext = { ...a, role: "member" };
    await expect(approveChangeOrder(member, co.id, { method: "internal", note: "ok by me" })).rejects.toThrow(/permission/);
    const ap = await approveChangeOrder(member, co.id, { method: "paper", note: "Signed paper copy on file" });
    expect([ap.status, ap.approvalMethod]).toEqual(["approved", "paper"]);
    expect((await listChangeOrders(a, project.id))[0].locked).toBe(true);
  });
});

describe("permissions & tenancy", () => {
  it("viewer can read but not mutate", async () => {
    const a = await makeTenant();
    const { project, outlets } = await contracted(a);
    const co = await createChangeOrder(a, project.id, { title: "W" });
    await addChangeOrderLine(a, co.id, { proposedAction: "x" });
    const viewer: OrgContext = { ...a, role: "viewer" };
    await expect(addBaselineChanges(viewer, co.id, [{ action: "remove", itemId: outlets.id }])).rejects.toThrow(/permission/);
    await expect(approveChangeOrder(viewer, co.id, { method: "paper", note: "signed" })).rejects.toThrow(/permission/);
    await expect(sendChangeOrderForSignature(viewer, co.id, { signerName: "Pat Client" })).rejects.toThrow(/permission/);
    await expect(markChangeOrderStatus(viewer, co.id, "void", { reason: "nope" })).rejects.toThrow(/permission/);
    expect((await getContractSummary(viewer, project.id)).summary.original).toBe("495.00");
    expect((await changeOrderLogCsv(viewer, project.id)).csv).toContain("CO-001");
  });

  it("another org gets not found everywhere", async () => {
    const a = await makeTenant();
    const b = await makeTenant();
    const { project, outlets } = await contracted(a);
    const co = await createChangeOrder(a, project.id, { title: "W" });
    await addChangeOrderLine(a, co.id, { proposedAction: "x" });
    await expect(getContractSummary(b, project.id)).rejects.toThrow(/not found/i);
    await expect(getContractBaseline(b, project.id)).rejects.toThrow(/not found/i);
    await expect(listUnbudgetedItems(b, project.id)).rejects.toThrow(/not found/i);
    await expect(changeOrderLogCsv(b, project.id)).rejects.toThrow(/not found/i);
    await expect(addBaselineChanges(b, co.id, [{ action: "remove", itemId: outlets.id }])).rejects.toThrow(/not found/i);
    await expect(approveChangeOrder(b, co.id, { method: "internal", note: "mine now" })).rejects.toThrow(/not found/i);
    await expect(sendChangeOrderForSignature(b, co.id, { signerName: "Pat Client" })).rejects.toThrow(/not found/i);
    // b's own CO cannot reference a's baseline items
    const pb = await contracted(b);
    const cob = await createChangeOrder(b, pb.project.id, { title: "B" });
    await expect(addBaselineChanges(b, cob.id, [{ action: "remove", itemId: outlets.id }])).rejects.toThrow(/not found/i);
  });
});
