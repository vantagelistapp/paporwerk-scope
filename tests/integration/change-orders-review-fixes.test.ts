import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { and, eq } from "drizzle-orm";
import { makeTenant } from "../helpers/ctx";
import { db } from "@/server/db";
import { auditEvents, changeOrders, documentRevisions, scopeItems, signatureRequests } from "@/server/db/schema";
import type { OrgContext } from "@/server/context";
import { createProject } from "@/server/services/projects";
import { approveRevision, createDocument, regenerate } from "@/server/services/documents";
import { computeProjectPricing, updateEstimate, updateScopeItemPricing } from "@/server/services/estimates";
import { signDocument } from "@/server/services/signatures";
import {
  addBaselineChanges,
  addChangeOrderLine,
  approveChangeOrder,
  createChangeOrder,
  effectiveQuantities,
  listChangeOrders,
  markChangeOrderStatus,
} from "@/server/services/change-orders";
import { baselineItems, getContractBaseline } from "@/server/services/contract";
import { sendChangeOrderForSignature } from "@/server/services/change-order-signoff";
import { confirmScopeItem, reorderScopeItems, resolveScopeItemFlag } from "@/server/services/scope-items";
import { linkPhotoToScopeItem, uploadPhoto } from "@/server/services/photos";
import { ESIGN_CONSENT_VERSION } from "@/lib/contracts/esign";

process.env.STORAGE_LOCAL_DIR = path.join(os.tmpdir(), "scope-test-storage-co-fixes");

const meta = { ip: "203.0.113.7", userAgent: "vitest" };
async function signInput(snapshotSha256: string) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="200"><path d="M20 150 C 80 20, 160 180, 240 60 S 400 160, 560 40" stroke="#0B141A" stroke-width="6" fill="none"/></svg>`;
  const signature = `data:image/png;base64,${(await sharp(Buffer.from(svg)).png().toBuffer()).toString("base64")}`;
  return { typedName: "Pat Client", consent: true as const, consentVersion: ESIGN_CONSENT_VERSION, signature, snapshotSha256, timezone: "America/Chicago" };
}

/**
 * Contract: 10% tax, no markup/waste.
 *   tile:    10 sf × $2 material + 4 h × $50 labor (flat) + $100 equipment (flat) = $320
 *   outlets: 3 ea × $50 labor = $150
 */
async function contracted(ctx: OrgContext, estimate: Parameters<typeof updateEstimate>[2] = {}) {
  const project = await createProject(ctx, { name: "Review fixes" });
  await updateEstimate(ctx, project.id, { taxRatePct: "10", defaultMarkupPct: "0", defaultWastePct: "0", ...estimate });
  const base = { orgId: ctx.orgId, projectId: project.id, quantityStatus: "confirmed", pricingEnabled: true, status: "proposed" } as const;
  const [tile, outlets] = await db
    .insert(scopeItems)
    .values([
      { ...base, trade: "flooring", proposedAction: "Tile floor", quantity: "10", unit: "sf", materialUnitCost: "2", laborHours: "4", laborRate: "50", equipmentCost: "100", sortOrder: 0 },
      { ...base, trade: "electrical", proposedAction: "Replace outlets with GFCI", quantity: "3", unit: "ea", laborUnitCost: "50", sortOrder: 1 },
    ])
    .returning();
  const { document, revision } = await createDocument(ctx, project.id, { kind: "scope_of_work", options: { includePricing: true } });
  await approveRevision(ctx, revision.id, { confirmWarnings: true });
  return { project, document, revision, tile, outlets };
}

describe("6. modify lines price only the quantity change", () => {
  it("flat labor hours and equipment are not copied into a quantity change", async () => {
    const a = await makeTenant();
    const { project, tile } = await contracted(a);
    const co = await createChangeOrder(a, project.id, { title: "More tile" });
    const [line] = await addBaselineChanges(a, co.id, [{ action: "modify", itemId: tile.id, newQuantity: "15" }]);
    expect([line.laborHours, line.equipmentCost]).toEqual([null, null]);
    const p = await computeProjectPricing(a, project.id, { changeOrderId: co.id });
    // new line total (15×2 + 200 + 100 = 330) − contract line total (320) = 10
    expect(p.result.subtotal).toBe("10.00");
    expect(p.result.total).toBe("11.00");
  });
});

describe("7. baseline comes from the approved revision, not live rows", () => {
  it("uses the revision's quantities, unit costs and items even if scope rows changed before approval", async () => {
    const a = await makeTenant();
    const project = await createProject(a, { name: "Snapshot baseline" });
    await updateEstimate(a, project.id, { taxRatePct: "0", defaultMarkupPct: "0" });
    const base = { orgId: a.orgId, projectId: project.id, quantityStatus: "confirmed", pricingEnabled: true, status: "proposed" } as const;
    const [floor, door] = await db
      .insert(scopeItems)
      .values([
        { ...base, proposedAction: "Refinish floor", quantity: "100", unit: "sf", materialUnitCost: "3", sortOrder: 0 }, // 300
        { ...base, proposedAction: "Replace door", quantity: "1", unit: "ea", laborUnitCost: "250", sortOrder: 1 }, // 250
      ])
      .returning();
    const { revision } = await createDocument(a, project.id, { kind: "scope_of_work" }); // no pricing block shown
    // edits AFTER the revision was generated, BEFORE it is approved
    await db.update(scopeItems).set({ quantity: "200", materialUnitCost: "9" }).where(eq(scopeItems.id, floor.id));
    await db.delete(scopeItems).where(eq(scopeItems.id, door.id));
    await approveRevision(a, revision.id, { confirmWarnings: true });
    const b = await getContractBaseline(a, project.id);
    const items = baselineItems(b);
    expect(items.map((i) => i.id)).toEqual([floor.id, door.id]);
    expect(items[0]).toMatchObject({ quantity: "100", materialUnitCost: "3.0000", lineTotal: "300.00" });
    expect(items[1]).toMatchObject({ lineTotal: "250.00" });
    expect(b?.total).toBe("550.0000");
  });

  it("a client signature records the signed baseline at signing time", async () => {
    const a = await makeTenant();
    const { project, revision } = await contracted(a);
    const { createSignatureRequest } = await import("@/server/services/signatures");
    const { token } = await createSignatureRequest(a, revision.id, { signerName: "Pat Client" });
    await signDocument(token, await signInput(revision.snapshotSha256), meta);
    const events = await db.select({ action: auditEvents.action }).from(auditEvents).where(and(eq(auditEvents.orgId, a.orgId), eq(auditEvents.action, "contract.baseline_signed")));
    expect(events).toHaveLength(1); // written by the signature flow, not by a later read
    expect((await getContractBaseline(a, project.id))?.source).toBe("signed");
  });
});

describe("8. change orders use the contract's pricing settings", () => {
  it("ignores later estimate edits, doesn't re-apply a fixed discount, prorates credits by the contract discount", async () => {
    const a = await makeTenant();
    // contract: subtotal 470, $47 fixed discount (10%), markup default 0
    const { project, outlets } = await contracted(a, { discountType: "amount", discountValue: "47" });
    const b = await getContractBaseline(a, project.id);
    expect([b?.subtotal, b?.discount]).toEqual(["470.0000", "47.0000"]);
    // later estimate edits don't touch change orders
    await updateEstimate(a, project.id, { taxRatePct: "25", defaultMarkupPct: "50" });
    const co = await createChangeOrder(a, project.id, { title: "Changes" });
    const fan = await addChangeOrderLine(a, co.id, { proposedAction: "Install exhaust fan", quantity: "1", unit: "ea" });
    await updateScopeItemPricing(a, fan.id, { laborUnitCost: "100" });
    let p = await computeProjectPricing(a, project.id, { changeOrderId: co.id });
    expect([p.result.subtotal, p.result.discount, p.result.tax, p.result.total]).toEqual(["100.00", "0.00", "10.00", "110.00"]); // 10% tax, no markup, no $47 discount
    // credit of the outlets ($150) at the contract's discounted price: 150 × 0.9 = 135 (+10% tax)
    await addBaselineChanges(a, co.id, [{ action: "remove", itemId: outlets.id }]);
    p = await computeProjectPricing(a, project.id, { changeOrderId: co.id });
    expect(p.result.creditsSubtotal).toBe("135.00");
    expect(p.result.total).toBe("-38.50"); // 110 − 148.50
    const summary = (await listChangeOrders(a, project.id)).find((x) => x.changeOrder.id === co.id)!;
    expect(summary.total).toBe("-38.50");
  });

  it("baseline-derived lines carry the contract's resolved markup and waste", async () => {
    const a = await makeTenant();
    const { project, tile } = await contracted(a, { defaultMarkupPct: "20", defaultWastePct: "5" });
    const co = await createChangeOrder(a, project.id, { title: "More tile" });
    const [line] = await addBaselineChanges(a, co.id, [{ action: "modify", itemId: tile.id, newQuantity: "12" }]);
    expect([Number(line.markupPct), Number(line.wastePct)]).toEqual([20, 5]);
  });
});

describe("9. effective quantities across change orders", () => {
  it("rejects removing the same contract item twice and bases deltas on the effective quantity", async () => {
    const a = await makeTenant();
    const { project, tile, outlets } = await contracted(a);
    const co1 = await createChangeOrder(a, project.id, { title: "CO 1" });
    await addBaselineChanges(a, co1.id, [
      { action: "remove", itemId: outlets.id },
      { action: "modify", itemId: tile.id, newQuantity: "14" },
    ]);
    const co2 = await createChangeOrder(a, project.id, { title: "CO 2" });
    await expect(addBaselineChanges(a, co2.id, [{ action: "remove", itemId: outlets.id }])).rejects.toThrow(/already removed .* CO-001/);
    const [m] = await addBaselineChanges(a, co2.id, [{ action: "modify", itemId: tile.id, newQuantity: "12" }]);
    expect([m.baselineQuantity, m.quantity, m.isCredit]).toEqual(["14.0000", "2.0000", true]); // 14 → 12, not 10 → 12
    // voiding CO-001 gives the quantity back
    await markChangeOrderStatus(a, co1.id, "void", { reason: "Client changed their mind" });
    const eff = await effectiveQuantities(a, project.id, [tile.id, outlets.id]);
    expect(eff.get(outlets.id)).toEqual({ quantity: "3", removedIn: null });
    expect(eff.get(tile.id)?.quantity).toBe("8"); // 10 − 2 (CO-002)
  });
});

describe("10. signature approval uses the signed revision", () => {
  it("locks the signed snapshot's total and ignores signatures on superseded revisions", async () => {
    const a = await makeTenant();
    const { project } = await contracted(a);
    const co = await createChangeOrder(a, project.id, { title: "Fan" });
    const fan = await addChangeOrderLine(a, co.id, { proposedAction: "Install exhaust fan", quantity: "1", unit: "ea" });
    await updateScopeItemPricing(a, fan.id, { laborUnitCost: "100" });
    const sent = await sendChangeOrderForSignature(a, co.id, { signerName: "Pat Client" });
    const [req] = await db.select().from(signatureRequests).where(eq(signatureRequests.id, sent.requestId));
    // the live line changes behind the lock's back (e.g. data repair) — the client signed $110
    await db.update(scopeItems).set({ laborUnitCost: "900" }).where(eq(scopeItems.id, fan.id));
    await signDocument(sent.token, await signInput(req.snapshotSha256), meta);
    const [row] = await db.select().from(changeOrders).where(eq(changeOrders.id, co.id));
    expect([row.status, row.approvalMethod, row.approvedTotal]).toEqual(["approved", "client_signature", "110.0000"]);
  });

  it("a stale signature on an earlier revision does not approve", async () => {
    const a = await makeTenant();
    const { project } = await contracted(a);
    const co = await createChangeOrder(a, project.id, { title: "Fan" });
    await addChangeOrderLine(a, co.id, { proposedAction: "Install exhaust fan", quantity: "1", unit: "ea" });
    const sent = await sendChangeOrderForSignature(a, co.id, { signerName: "Pat Client" });
    const [req] = await db.select().from(signatureRequests).where(eq(signatureRequests.id, sent.requestId));
    // a newer revision is approved, then the OLD request shows up as signed
    const r2 = await regenerate(a, sent.documentId, "Updated");
    await approveRevision(a, r2.id, { confirmWarnings: true });
    await db.update(signatureRequests).set({ status: "signed", signedAt: new Date() }).where(eq(signatureRequests.id, req.id));
    const [old] = await db.select().from(documentRevisions).where(eq(documentRevisions.id, req.revisionId));
    expect(old.status).toBe("superseded");
    const after = await markChangeOrderStatus(a, co.id, "acknowledged");
    expect(after.status).toBe("acknowledged");
    expect(after.approvedTotal).toBeNull();
  });
});

describe("11. the baseline is locked once change orders were issued", () => {
  it("a later SOW approval doesn't replace it until those change orders are voided", async () => {
    const a = await makeTenant();
    const { project, document, revision, tile } = await contracted(a);
    const co = await createChangeOrder(a, project.id, { title: "Fan" });
    await addChangeOrderLine(a, co.id, { proposedAction: "Install exhaust fan", quantity: "1", unit: "ea" });
    await markChangeOrderStatus(a, co.id, "issued");
    await db.update(scopeItems).set({ quantity: "20" }).where(eq(scopeItems.id, tile.id));
    const r2 = await regenerate(a, document.id, "More tile");
    await approveRevision(a, r2.id, { confirmWarnings: true });
    let b = await getContractBaseline(a, project.id);
    expect(b?.revisionId).toBe(revision.id);
    const locked = await db.select().from(auditEvents).where(and(eq(auditEvents.orgId, a.orgId), eq(auditEvents.action, "contract.baseline_locked")));
    expect(locked).toHaveLength(1);
    // explicit path: void the open change order, then approve again → new baseline
    await markChangeOrderStatus(a, co.id, "void", { reason: "Re-baselining the contract" });
    const r3 = await regenerate(a, document.id, "Re-baseline");
    await approveRevision(a, r3.id, { confirmWarnings: true });
    b = await getContractBaseline(a, project.id);
    expect(b?.revisionId).toBe(r3.id);
  });
});

describe("12. approval and line edits are serialized; approved lines are frozen", () => {
  it("the approved total always matches the lines it locked", async () => {
    const a = await makeTenant();
    const { project } = await contracted(a);
    for (let i = 0; i < 3; i++) {
      const co = await createChangeOrder(a, project.id, { title: `Race ${i}` });
      const line = await addChangeOrderLine(a, co.id, { proposedAction: "Install exhaust fan", quantity: "1", unit: "ea" });
      await updateScopeItemPricing(a, line.id, { laborUnitCost: "100" });
      await Promise.allSettled([
        approveChangeOrder(a, co.id, { method: "paper", note: "Signed on site" }),
        updateScopeItemPricing(a, line.id, { laborUnitCost: "900" }),
      ]);
      const [row] = await db.select().from(changeOrders).where(eq(changeOrders.id, co.id));
      const [l] = await db.select().from(scopeItems).where(eq(scopeItems.id, line.id));
      expect(row.approvedTotal).toBe(l.laborUnitCost === "900.0000" ? "990.0000" : "110.0000");
    }
  });

  it("confirm, resolve flag, photo link and reorder respect approved change-order lines", async () => {
    const a = await makeTenant();
    const { project } = await contracted(a);
    const co = await createChangeOrder(a, project.id, { title: "Fan" });
    const line = await addChangeOrderLine(a, co.id, { proposedAction: "Install exhaust fan", quantity: "1", unit: "ea" });
    const img = await sharp({ create: { width: 40, height: 30, channels: 3, background: { r: 10, g: 20, b: 30 } } }).jpeg().toBuffer();
    const photo = (await uploadPhoto(a, { projectId: project.id }, { buffer: img })).photo;
    await approveChangeOrder(a, co.id, { method: "paper", note: "Signed on site" });
    await expect(confirmScopeItem(a, line.id)).rejects.toThrow(/approved/);
    await expect(resolveScopeItemFlag(a, line.id, "low_confidence")).rejects.toThrow(/approved/);
    await expect(linkPhotoToScopeItem(a, photo.id, line.id)).rejects.toThrow(/approved/);
    await expect(reorderScopeItems(a, project.id, [line.id])).rejects.toThrow(/approved/);
  });
});
