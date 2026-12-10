import { describe, it, expect } from "vitest";
import { db } from "@/server/db";
import { scopeItems } from "@/server/db/schema";
import type { OrgContext } from "@/server/context";
import { makeTenant } from "../helpers/ctx";
import { createProject, createArea } from "@/server/services/projects";
import { updateScopeItemPricing } from "@/server/services/estimates";
import {
  addChangeOrderLine,
  copyScopeItemsToChangeOrder,
  createChangeOrder,
  deleteChangeOrder,
  getChangeOrder,
  listChangeOrders,
  markChangeOrderStatus,
  removeChangeOrderLine,
  updateChangeOrder,
} from "@/server/services/change-orders";
import {
  createPunchItem,
  createPunchItemsFromScopeItems,
  deletePunchItem,
  getPunchItem,
  listPunchItems,
  punchProgress,
  quickAddPunchItem,
  reorderPunchItems,
  setPunchStatus,
  togglePunchDone,
  updatePunchItem,
} from "@/server/services/punch";

async function item(ctx: OrgContext, projectId: string, v: Partial<typeof scopeItems.$inferInsert> = {}) {
  const [r] = await db.insert(scopeItems).values({ orgId: ctx.orgId, projectId, proposedAction: "Paint walls", ...v }).returning();
  return r;
}

describe("change orders", () => {
  it("numbers per project and requires the plan feature", async () => {
    const a = await makeTenant();
    const p1 = await createProject(a, { name: "One" });
    const p2 = await createProject(a, { name: "Two" });
    const c1 = await createChangeOrder(a, p1.id, { title: "A" });
    const c2 = await createChangeOrder(a, p1.id, { title: "B" });
    const c3 = await createChangeOrder(a, p2.id, { title: "C" });
    expect([c1.number, c2.number, c3.number]).toEqual([1, 2, 1]);
    const parallel = await Promise.all([1, 2, 3].map((n) => createChangeOrder(a, p2.id, { title: `P${n}` })));
    expect(parallel.map((c) => c.number).sort()).toEqual([2, 3, 4]);
    const free = await makeTenant({ plan: "free" });
    const pf = await createProject(free, { name: "F" });
    await expect(createChangeOrder(free, pf.id, { title: "x" })).rejects.toThrow(/not included/);
  });

  it("copies base items as adds or credits and totals them signed", async () => {
    const a = await makeTenant();
    const p = await createProject(a, { name: "Job" });
    const base = await item(a, p.id, { pricingEnabled: true, quantity: "100", unit: "sf", materialUnitCost: "2" });
    const co = await createChangeOrder(a, p.id, { title: "Swap", reason: "customer_request", scheduleImpactDays: 2 });
    const [credit] = await copyScopeItemsToChangeOrder(a, co.id, [base.id], "credit");
    expect(credit.isCredit).toBe(true);
    expect(credit.changeOrderId).toBe(co.id);
    expect(credit.proposedAction).toMatch(/^Remove from scope:/);
    const add = await addChangeOrderLine(a, co.id, { proposedAction: "Wallpaper", quantity: "100", unit: "sf" });
    await updateScopeItemPricing(a, add.id, { materialUnitCost: "5" });
    const list = await listChangeOrders(a, p.id);
    expect(list[0].total).toBe("300.00"); // 500 − 200
    expect(list[0].lineCount).toBe(2);
    const detail = await getChangeOrder(a, co.id);
    expect(detail.pricing.result.total).toBe("300.00");
    expect(detail.acknowledgments).toEqual([]);
    // base item untouched
    await expect(copyScopeItemsToChangeOrder(a, co.id, [add.id], "add")).rejects.toThrow(/not found/i);
  });

  it("status workflow locks lines once issued", async () => {
    const a = await makeTenant();
    const p = await createProject(a, { name: "Job" });
    const co = await createChangeOrder(a, p.id, { title: "W" });
    await expect(markChangeOrderStatus(a, co.id, "issued")).rejects.toThrow(/at least one line/);
    const l = await addChangeOrderLine(a, co.id, { proposedAction: "Extra outlet", quantity: "1", unit: "ea" });
    await markChangeOrderStatus(a, co.id, "issued");
    await expect(updateChangeOrder(a, co.id, { title: "changed" })).rejects.toThrow(/issued/);
    await expect(updateScopeItemPricing(a, l.id, { materialUnitCost: "10" })).rejects.toThrow(/issued/);
    await expect(removeChangeOrderLine(a, l.id)).rejects.toThrow(/issued/);
    await expect(deleteChangeOrder(a, co.id)).rejects.toThrow(/draft or void/);
    const ack = await markChangeOrderStatus(a, co.id, "acknowledged");
    expect(ack.status).toBe("acknowledged");
    expect((await markChangeOrderStatus(a, co.id, "acknowledged")).status).toBe("acknowledged"); // idempotent
    // Client reviewed (share-link acknowledgment) is not an approval: it can still be reopened.
    await expect(markChangeOrderStatus(a, co.id, "void")).rejects.toThrow(/reason/);
    expect((await markChangeOrderStatus(a, co.id, "void", { reason: "Customer withdrew request" })).status).toBe("void");
    await expect(markChangeOrderStatus(a, co.id, "issued")).rejects.toThrow(/cannot be marked/);
  });

  it("viewer can neither issue nor record a customer response (read-only)", async () => {
    const a = await makeTenant();
    const p = await createProject(a, { name: "Job" });
    const co = await createChangeOrder(a, p.id, { title: "W" });
    await addChangeOrderLine(a, co.id, { proposedAction: "x" });
    const viewer: OrgContext = { ...a, role: "viewer" };
    await expect(markChangeOrderStatus(viewer, co.id, "issued")).rejects.toThrow(/permission/i);
    // Customer responses come only through the share-link flow (member-level system context).
    await expect(markChangeOrderStatus(viewer, co.id, "declined")).rejects.toThrow(/permission/i);
    await expect(markChangeOrderStatus(viewer, co.id, "acknowledged")).rejects.toThrow(/permission/i);
  });

  it("tenant isolation for change orders", async () => {
    const a = await makeTenant();
    const b = await makeTenant();
    const p = await createProject(a, { name: "Job" });
    const co = await createChangeOrder(a, p.id, { title: "W" });
    const l = await addChangeOrderLine(a, co.id, { proposedAction: "x" });
    await expect(createChangeOrder(b, p.id, { title: "x" })).rejects.toThrow(/not found/i);
    await expect(getChangeOrder(b, co.id)).rejects.toThrow(/not found/i);
    await expect(listChangeOrders(b, p.id)).rejects.toThrow(/not found/i);
    await expect(updateChangeOrder(b, co.id, { title: "h" })).rejects.toThrow(/not found/i);
    await expect(markChangeOrderStatus(b, co.id, "void")).rejects.toThrow(/not found/i);
    await expect(addChangeOrderLine(b, co.id, { proposedAction: "h" })).rejects.toThrow(/not found/i);
    await expect(removeChangeOrderLine(b, l.id)).rejects.toThrow(/not found/i);
    const pb = await createProject(b, { name: "B" });
    const ib = await item(b, pb.id);
    await expect(copyScopeItemsToChangeOrder(a, co.id, [ib.id], "add")).rejects.toThrow(/not found/i);
  });
});

describe("punch list", () => {
  it("status transitions and completedAt", async () => {
    const a = await makeTenant();
    const p = await createProject(a, { name: "Job" });
    const it1 = await quickAddPunchItem(a, p.id, "Touch up paint at door jamb");
    expect(it1.status).toBe("open");
    await expect(setPunchStatus(a, it1.id, "verified")).rejects.toThrow(/cannot be marked/);
    const ip = await setPunchStatus(a, it1.id, "in_progress");
    expect(ip.completedAt).toBeNull();
    const done = await setPunchStatus(a, it1.id, "done");
    expect(done.completedAt).toBeInstanceOf(Date);
    const ver = await setPunchStatus(a, it1.id, "verified");
    expect(ver.completedAt?.getTime()).toBe(done.completedAt?.getTime());
    const re = await togglePunchDone(a, it1.id);
    expect(re.status).toBe("open");
    expect(re.completedAt).toBeNull();
    expect((await togglePunchDone(a, it1.id)).status).toBe("done");
    const prog = await punchProgress(a, p.id);
    expect(prog).toMatchObject({ total: 1, complete: 1, done: 1 });
  });

  it("creates from scope items once, filters, reorders, updates", async () => {
    const a = await makeTenant();
    const p = await createProject(a, { name: "Job" });
    const kitchen = await createArea(a, p.id, { name: "Kitchen" });
    const s1 = await item(a, p.id, { areaId: kitchen.id, trade: "painting", priority: "high" });
    const s2 = await item(a, p.id, { proposedAction: "Replace outlet cover" });
    const made = await createPunchItemsFromScopeItems(a, p.id, [s1.id, s2.id]);
    expect(made).toHaveLength(2);
    expect(made[0].areaId).toBe(kitchen.id);
    expect(made[0].priority).toBe("high");
    expect(await createPunchItemsFromScopeItems(a, p.id, [s1.id])).toHaveLength(0);
    const q = await quickAddPunchItem(a, p.id, "Clean windows");
    let list = await listPunchItems(a, p.id);
    expect(list[0].id).toBe(q.id); // newest on top
    expect((await listPunchItems(a, p.id, { areaId: kitchen.id })).map((x) => x.id)).toEqual([made[0].id]);
    expect(list.find((x) => x.id === made[0].id)?.areaName).toBe("Kitchen");
    await reorderPunchItems(a, p.id, [made[1].id, made[0].id, q.id]);
    list = await listPunchItems(a, p.id);
    expect(list.map((x) => x.id)).toEqual([made[1].id, made[0].id, q.id]);
    const u = await updatePunchItem(a, q.id, { assignee: "Sam", dueDate: "2026-12-24", priority: "urgent" });
    expect(u.assignee).toBe("Sam");
    expect(u.dueDate).toBe("2026-12-24");
    await setPunchStatus(a, q.id, "done");
    expect((await listPunchItems(a, p.id, { status: "active" })).map((x) => x.id)).not.toContain(q.id);
    expect((await getPunchItem(a, q.id)).photos).toEqual([]);
    await deletePunchItem(a, q.id);
    expect(await listPunchItems(a, p.id)).toHaveLength(2);
  });

  it("tenant isolation for punch items", async () => {
    const a = await makeTenant();
    const b = await makeTenant();
    const p = await createProject(a, { name: "Job" });
    const pi = await createPunchItem(a, p.id, { title: "x" });
    await expect(createPunchItem(b, p.id, { title: "x" })).rejects.toThrow(/not found/i);
    await expect(listPunchItems(b, p.id)).rejects.toThrow(/not found/i);
    await expect(getPunchItem(b, pi.id)).rejects.toThrow(/not found/i);
    await expect(updatePunchItem(b, pi.id, { title: "h" })).rejects.toThrow(/not found/i);
    await expect(setPunchStatus(b, pi.id, "done")).rejects.toThrow(/not found/i);
    await expect(deletePunchItem(b, pi.id)).rejects.toThrow(/not found/i);
    const pb = await createProject(b, { name: "B" });
    const kb = await createArea(b, pb.id, { name: "Bath" });
    await expect(updatePunchItem(a, pi.id, { areaId: kb.id })).rejects.toThrow(/not found/i);
    const second = await createPunchItem(a, p.id, { title: "y" });
    expect(second.sortOrder).toBe(-1);
    await reorderPunchItems(b, pb.id, [second.id]); // foreign ids ignored silently
    expect((await getPunchItem(a, second.id)).item.sortOrder).toBe(-1);
  });
});
