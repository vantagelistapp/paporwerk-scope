import { describe, it, expect } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/server/db";
import { organizations, scopeItems } from "@/server/db/schema";
import type { OrgContext } from "@/server/context";
import { makeTenant } from "../helpers/ctx";
import { createProject } from "@/server/services/projects";
import { computeProjectPricing, getOrCreateEstimate, updateEstimate, updateScopeItemPricing } from "@/server/services/estimates";
import { addChangeOrderLine, createChangeOrder } from "@/server/services/change-orders";
import { applyMeasurementToItem, createMeasurement, deleteMeasurement, listMeasurements } from "@/server/services/measurements";
import type { ReviewFlag, TraceRef } from "@/lib/contracts/trace";

async function item(ctx: OrgContext, projectId: string, v: Partial<typeof scopeItems.$inferInsert> = {}) {
  const [r] = await db
    .insert(scopeItems)
    .values({ orgId: ctx.orgId, projectId, proposedAction: "Replace drywall", trace: [{ kind: "user_instruction", userId: ctx.userId, at: new Date().toISOString() }], ...v })
    .returning();
  return r;
}

describe("estimates & pricing", () => {
  it("creates the estimate from organization defaults, once", async () => {
    const a = await makeTenant();
    await db.update(organizations).set({ defaultTaxRatePct: "8.25", defaultMarkupPct: "15", defaultWastePct: "10" }).where(eq(organizations.id, a.orgId));
    const p = await createProject(a, { name: "Job" });
    const e1 = await getOrCreateEstimate(a, p.id);
    const e2 = await getOrCreateEstimate(a, p.id);
    expect(e1.id).toBe(e2.id);
    expect(Number(e1.taxRatePct)).toBe(8.25);
    expect(Number(e1.defaultMarkupPct)).toBe(15);
    expect(Number(e1.defaultWastePct)).toBe(10);
  });

  it("validates percentages and money", async () => {
    const a = await makeTenant();
    const p = await createProject(a, { name: "Job" });
    await expect(updateEstimate(a, p.id, { taxRatePct: "101" })).rejects.toThrow(/at most 100/);
    await expect(updateEstimate(a, p.id, { defaultMarkupPct: "501" })).rejects.toThrow(/at most 500/);
    await expect(updateEstimate(a, p.id, { defaultMarkupPct: "-5" })).rejects.toThrow(/negative/);
    await expect(updateEstimate(a, p.id, { discountType: "percent", discountValue: "120" })).rejects.toThrow(/at most 100/);
    const e = await updateEstimate(a, p.id, { defaultMarkupPct: "250", discountType: "amount", discountValue: "1,500.25" });
    expect(Number(e.defaultMarkupPct)).toBe(250);
    expect(Number(e.discountValue)).toBe(1500.25);
    const i = await item(a, p.id);
    await expect(updateScopeItemPricing(a, i.id, { materialUnitCost: "1.23456" })).rejects.toThrow(/4 decimal/);
    await expect(updateScopeItemPricing(a, i.id, { materialUnitCost: "-1" })).rejects.toThrow(/negative/);
    await expect(updateScopeItemPricing(a, i.id, { wastePct: "150" })).rejects.toThrow(/at most 100/);
  });

  it("prices only enabled, non-excluded base-scope items; credits only on change orders", async () => {
    const a = await makeTenant();
    const p = await createProject(a, { name: "Job" });
    await updateEstimate(a, p.id, { taxRatePct: "10" });
    await item(a, p.id, { pricingEnabled: true, quantity: "10", unit: "sf", materialUnitCost: "5" }); // 50
    await item(a, p.id, { pricingEnabled: true, quantity: "1", unit: "ea", laborUnitCost: "100", status: "excluded" });
    await item(a, p.id, { pricingEnabled: false, quantity: "3", unit: "ea", materialUnitCost: "100" });
    const base = await computeProjectPricing(a, p.id);
    expect(base.items).toHaveLength(1);
    expect(base.result.subtotal).toBe("50.00");
    expect(base.result.total).toBe("55.00");
    expect(base.currency).toBe("USD");
    const all = await computeProjectPricing(a, p.id, { includeUnpriced: true });
    expect(all.items).toHaveLength(3);
    expect(all.items.filter((x) => x.priced === null)).toHaveLength(2);

    const co = await createChangeOrder(a, p.id, { title: "Extra closet" });
    const add = await addChangeOrderLine(a, co.id, { proposedAction: "Add closet shelving", quantity: "4", unit: "lf" });
    await updateScopeItemPricing(a, add.id, { materialUnitCost: "25" }); // 100
    const cr = await addChangeOrderLine(a, co.id, { proposedAction: "Remove: paint hallway", quantity: "1", unit: "ls", isCredit: true });
    await updateScopeItemPricing(a, cr.id, { laborUnitCost: "30" }); // 30 credit
    const coP = await computeProjectPricing(a, p.id, { changeOrderId: co.id });
    expect(coP.items).toHaveLength(2);
    expect(coP.result.subtotal).toBe("70.00");
    expect(coP.result.tax).toBe("7.00");
    expect(coP.result.total).toBe("77.00");
    expect(coP.result.hasCredits).toBe(true);
    // base scope unaffected by CO lines
    expect((await computeProjectPricing(a, p.id)).result.total).toBe("55.00");
    // credit flag refused on base items
    const b = await item(a, p.id);
    await expect(updateScopeItemPricing(a, b.id, { isCredit: true })).rejects.toThrow(/change order/i);
  });

  it("hand-entered quantity confirms and clears quantity_missing", async () => {
    const a = await makeTenant();
    const p = await createProject(a, { name: "Job" });
    const flags: ReviewFlag[] = [{ code: "quantity_missing", message: "?" }];
    const i = await item(a, p.id, { needsReview: true, reviewFlags: flags });
    const u = await updateScopeItemPricing(a, i.id, { quantity: "12.5", unit: "LF", pricingEnabled: true });
    expect(u.quantityStatus).toBe("confirmed");
    expect(u.unit).toBe("lf");
    expect(u.needsReview).toBe(false);
    expect(u.updatedBy).toBe(a.userId);
  });

  it("tenant isolation for estimates & pricing", async () => {
    const a = await makeTenant();
    const b = await makeTenant();
    const p = await createProject(a, { name: "Job" });
    const i = await item(a, p.id);
    await expect(getOrCreateEstimate(b, p.id)).rejects.toThrow(/not found/i);
    await expect(updateEstimate(b, p.id, { taxRatePct: "5" })).rejects.toThrow(/not found/i);
    await expect(computeProjectPricing(b, p.id)).rejects.toThrow(/not found/i);
    await expect(updateScopeItemPricing(b, i.id, { pricingEnabled: true })).rejects.toThrow(/not found/i);
    const v = await makeTenant({ role: "viewer" });
    const pv = await createProject(a, { name: "x" });
    void pv;
    await expect(updateEstimate(v, p.id, {})).rejects.toThrow(/permission/i);
  });
});

describe("measurements", () => {
  it("creates from formula preserving raw inputs, and from direct value with custom unit", async () => {
    const a = await makeTenant();
    const p = await createProject(a, { name: "Job" });
    const m = await createMeasurement(a, p.id, { formula: "rect_area", inputs: { length: `12'6"`, width: "10 ft" } });
    expect(Number(m.value)).toBe(125);
    expect(m.unit).toBe("sf");
    expect(m.formula).toBe("rect_area");
    expect(m.inputs).toEqual({ length: `12'6"`, width: "10 ft" });
    const c = await createMeasurement(a, p.id, { value: "14", unit: "Sheets", label: "Drywall sheets" });
    expect(c.unit).toBe("sheets");
    await expect(createMeasurement(a, p.id, { formula: "rect_area", inputs: { length: "abc", width: "3" } })).rejects.toThrow(/Invalid value/);
    await expect(createMeasurement(a, p.id, { formula: "rect_area", inputs: { length: "3" } })).rejects.toThrow(/Missing input/);
    expect(await listMeasurements(a, p.id)).toHaveLength(2);
  });

  it("applies to an item: quantity, waste, note, trace, flags", async () => {
    const a = await makeTenant();
    const p = await createProject(a, { name: "Job" });
    const flags: ReviewFlag[] = [
      { code: "quantity_missing", message: "x" },
      { code: "quantity_uncertain", message: "y" },
      { code: "location_unknown", message: "z" },
    ];
    const i = await item(a, p.id, { needsReview: true, reviewFlags: flags });
    const m = await createMeasurement(a, p.id, { formula: "rect_area", inputs: { length: `12'6"`, width: "10" } });
    const u = await applyMeasurementToItem(a, m.id, i.id, { wastePct: "10", roundUpTo: "32" });
    expect(Number(u.quantity)).toBe(160);
    expect(u.unit).toBe("sf");
    expect(u.quantityStatus).toBe("confirmed");
    expect(u.quantityNote).toContain(`12'6"`);
    expect(u.quantityNote).toContain("10% waste");
    const trace = u.trace as TraceRef[];
    expect(trace.some((t) => t.kind === "measurement" && t.measurementId === m.id)).toBe(true);
    expect(trace.some((t) => t.kind === "user_instruction")).toBe(true);
    expect((u.reviewFlags as ReviewFlag[]).map((f) => f.code)).toEqual(["location_unknown"]);
    expect(u.needsReview).toBe(true);
    // re-applying doesn't duplicate the trace entry
    const u2 = await applyMeasurementToItem(a, m.id, i.id);
    expect((u2.trace as TraceRef[]).filter((t) => t.kind === "measurement")).toHaveLength(1);
    expect(Number(u2.quantity)).toBe(125);

    const ap = await createMeasurement(a, p.id, { value: "40", unit: "lf", status: "approximate" });
    const u3 = await applyMeasurementToItem(a, ap.id, i.id);
    expect(u3.quantityStatus).toBe("approximate");
  });

  it("tenant isolation for measurements", async () => {
    const a = await makeTenant();
    const b = await makeTenant();
    const p = await createProject(a, { name: "Job" });
    const pb = await createProject(b, { name: "B job" });
    const i = await item(a, p.id);
    const m = await createMeasurement(a, p.id, { value: "10", unit: "lf" });
    await expect(createMeasurement(b, p.id, { value: "1", unit: "lf" })).rejects.toThrow(/not found/i);
    await expect(listMeasurements(b, p.id)).rejects.toThrow(/not found/i);
    await expect(applyMeasurementToItem(b, m.id, i.id)).rejects.toThrow(/not found/i);
    await expect(deleteMeasurement(b, m.id)).rejects.toThrow(/not found/i);
    // cross-project inside the same org
    const ib = await item(b, pb.id);
    const mb = await createMeasurement(b, pb.id, { value: "1", unit: "ea" });
    await expect(applyMeasurementToItem(a, mb.id, ib.id)).rejects.toThrow(/not found/i);
    await expect(createMeasurement(b, pb.id, { value: "1", unit: "lf", scopeItemId: i.id })).rejects.toThrow(/not found/i);
  });
});
