import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { makeTenant } from "../helpers/ctx";
import { db } from "@/server/db";
import { areas, memberships, scopeItems, templates, users } from "@/server/db/schema";
import { asCapture, type OrgContext } from "@/server/context";
import type { Role } from "@/lib/contracts/domain";
import { SYSTEM_TEMPLATES } from "@/lib/templates/system";
import { createProject } from "@/server/services/projects";
import {
  applyTemplate, createOrgTemplate, createTemplateFromItems, deleteOrgTemplate, duplicateTemplate, ensureSystemTemplates, getTemplate, listTemplates,
  startProjectFromTemplate, updateOrgTemplate,
} from "@/server/services/templates";

async function joinAs(owner: OrgContext, role: Role): Promise<OrgContext> {
  const tag = randomUUID().slice(0, 8);
  const [u] = await db.insert(users).values({ email: `tl-${tag}@example.test`, name: `${role} ${tag}`, passwordHash: "x" }).returning();
  await db.insert(memberships).values({ orgId: owner.orgId, userId: u.id, role });
  return { orgId: owner.orgId, userId: u.id, role, plan: owner.plan };
}
const sys = async (ctx: OrgContext, key: string) => (await listTemplates(ctx)).system.find((t) => t.systemKey === key)!;
const itemsOf = (projectId: string) => db.select().from(scopeItems).where(eq(scopeItems.projectId, projectId)).orderBy(scopeItems.sortOrder);

describe("template library", () => {
  it("applies picked items with an area, records usage and recently used", async () => {
    const ctx = await makeTenant({ plan: "pro" });
    const p = await createProject(ctx, { name: "Reroof" });
    const [area] = await db.insert(areas).values({ orgId: ctx.orgId, projectId: p.id, name: "Main roof" }).returning();
    const roof = await sys(ctx, "roofing");
    expect(roof.group).toBe("roofing");
    const keys = ["tear_off", "shingles", "cleanup"];
    const ids = await applyTemplate(ctx, p.id, roof.id, keys, area.id);
    expect(ids).toHaveLength(3);
    const rows = await itemsOf(p.id);
    expect(rows.map((r) => r.proposedAction)).toEqual(roof.items.filter((i) => keys.includes(i.key)).map((i) => i.proposedAction));
    for (const r of rows) {
      expect(r.areaId).toBe(area.id);
      expect(r.quantity).toBeNull();
      expect(r.pricingEnabled).toBe(false);
      expect(r.materialUnitCost).toBeNull();
    }
    // ls (cleanup) needs no quantity question; squares do
    expect(rows.find((r) => r.unit === "ls")!.needsReview).toBe(false);
    expect(rows.find((r) => r.unit === "sq")!.needsReview).toBe(true);

    await applyTemplate(ctx, p.id, roof.id, ["leak_repair"]);
    const lib = await listTemplates(ctx);
    expect(lib.recent[0].id).toBe(roof.id);
    expect(lib.system.find((t) => t.id === roof.id)!.useCount).toBe(2);
    await expect(applyTemplate(ctx, p.id, roof.id, ["nope"])).rejects.toThrow(/not found/i);
    await expect(applyTemplate(ctx, p.id, roof.id, [])).rejects.toThrow();
  });

  it("starts a new project from a template: creates the named area and draft items", async () => {
    const ctx = await makeTenant({ plan: "free" });
    const p = await createProject(ctx, { name: "Kitchen job" });
    const kitchen = await sys(ctx, "kitchen_remodel");
    const keys = kitchen.items.slice(0, 5).map((i) => i.key);
    const r = await startProjectFromTemplate(ctx, p.id, { templateId: kitchen.id, itemKeys: keys, areaName: "kitchen" });
    expect(r.itemIds).toHaveLength(5);
    const [a] = await db.select().from(areas).where(eq(areas.id, r.areaId!));
    expect(a.projectId).toBe(p.id);
    const rows = await itemsOf(p.id);
    expect(rows.every((x) => x.status === "draft" && x.origin === "template" && x.areaId === a.id)).toBe(true);
    // Reusing the same room name doesn't create a second area
    const again = await startProjectFromTemplate(ctx, p.id, { templateId: kitchen.id, itemKeys: [keys[0]], areaName: a.name });
    expect(again.areaId).toBe(a.id);
    // No area: items flagged for location
    const p2 = await createProject(ctx, { name: "No room" });
    await startProjectFromTemplate(ctx, p2.id, { templateId: kitchen.id, itemKeys: [keys[1]] });
    expect((await itemsOf(p2.id))[0].areaId).toBeNull();
    await expect(startProjectFromTemplate(ctx, p2.id, { templateId: randomUUID(), itemKeys: ["x"] })).rejects.toThrow(/not found/i);
  });

  it("duplicates a system template into an editable org template (plan-gated)", async () => {
    const ctx = await makeTenant({ plan: "pro" });
    const bath = await sys(ctx, "bathroom_remodel");
    const copy = await duplicateTemplate(ctx, bath.id);
    expect(copy.system).toBe(false);
    expect(copy.name).toBe(`${bath.name} (copy)`);
    expect(copy.group).toBe("bath");
    expect(copy.sourceSystemKey).toBe("bathroom_remodel");
    expect(copy.items.map((i) => i.key)).toEqual(bath.items.map((i) => i.key));
    const renamed = await updateOrgTemplate(ctx, copy.id, { name: "Our bath remodel" });
    expect(renamed.name).toBe("Our bath remodel");
    // The built-in is untouched
    expect((await getTemplate(ctx, bath.id)).name).toBe(bath.name);

    const solo = await makeTenant({ plan: "solo" });
    await expect(duplicateTemplate(solo, bath.id)).rejects.toThrow(/Pro and Business/);
    // ...but solo can still use every built-in
    const p = await createProject(solo, { name: "Solo bath" });
    expect(await applyTemplate(solo, p.id, bath.id, [bath.items[0].key])).toHaveLength(1);
  });

  it("editor CRUD: create, edit items, reorder, remove, validation, delete", async () => {
    const ctx = await makeTenant({ plan: "business" });
    const t = await createOrgTemplate(ctx, {
      name: "Gutter clean & tune", trade: "gutters", description: "Annual visit",
      items: [
        { key: "a", proposedAction: "Clean gutters", trade: "gutters", category: "clean", unit: "lf", notes: "Bag debris" },
        { key: "b", proposedAction: "Flush downspouts", trade: "gutters", category: "clean", unit: "ea" },
        { key: "c", proposedAction: "Reseal seams", trade: "gutters", category: "repair", unit: "ea", exclusions: "Replacing gutters" },
      ],
    });
    expect(t.group).toBe("exterior");
    expect(t.items[0].notes).toBe("Bag debris");
    // reorder c, a, b + edit + remove b
    const reordered = await updateOrgTemplate(ctx, t.id, { items: [t.items[2], { ...t.items[0], proposedAction: "Clean gutters by hand", unit: "ls" }, t.items[1]] });
    expect(reordered.items.map((i) => i.key)).toEqual(["c", "a", "b"]);
    expect(reordered.items[1]).toMatchObject({ proposedAction: "Clean gutters by hand", unit: "ls" });
    const removed = await updateOrgTemplate(ctx, t.id, { items: reordered.items.filter((i) => i.key !== "b"), trade: "maintenance", description: null });
    expect(removed.items).toHaveLength(2);
    expect(removed.trade).toBe("maintenance");
    expect(removed.description).toBeNull();
    // applying keeps the edited order
    const p = await createProject(ctx, { name: "Gutters" });
    await applyTemplate(ctx, p.id, t.id, ["a", "c"]);
    expect((await itemsOf(p.id)).map((r) => r.proposedAction)).toEqual(["Reseal seams", "Clean gutters by hand"]);
    // validation
    await expect(updateOrgTemplate(ctx, t.id, { items: [] })).rejects.toThrow();
    await expect(updateOrgTemplate(ctx, t.id, { items: [removed.items[0], removed.items[0]] })).rejects.toThrow(/unique/i);
    await expect(updateOrgTemplate(ctx, t.id, { name: "  " })).rejects.toThrow();
    await expect(createOrgTemplate(ctx, { name: "Bad", trade: "gutters", items: [{ key: "x", proposedAction: "y", trade: "gutters", category: "clean", unit: "lf", materialUnitCost: "-4" }] })).rejects.toThrow();
    await deleteOrgTemplate(ctx, t.id);
    await expect(getTemplate(ctx, t.id)).rejects.toThrow(/not found/i);
  });

  it("default unit prices are applied when used and hidden from field techs", async () => {
    const owner = await makeTenant({ plan: "business" });
    const [estimator, tech, viewer] = [await joinAs(owner, "member"), await joinAs(owner, "field_tech"), await joinAs(owner, "viewer")];
    const t = await createOrgTemplate(estimator, {
      name: "Priced drywall", trade: "drywall",
      items: [
        { key: "hang", proposedAction: "Hang drywall", trade: "drywall", category: "install", unit: "sf", materialUnitCost: "0.65", laborUnitCost: "1.10" },
        { key: "nopr", proposedAction: "Patch holes", trade: "drywall", category: "repair", unit: "ea" },
      ],
    });
    expect(t.hasPricing).toBe(true);
    expect(t.items[0]).toMatchObject({ materialUnitCost: "0.65", laborUnitCost: "1.10" });

    const p = await createProject(owner, { name: "Priced job" });
    await applyTemplate(estimator, p.id, t.id, ["hang", "nopr"]);
    const [hang, nopr] = await itemsOf(p.id);
    expect(hang.pricingEnabled).toBe(true);
    expect(Number(hang.materialUnitCost)).toBe(0.65);
    expect(Number(hang.laborUnitCost)).toBe(1.1);
    expect(hang.quantity).toBeNull();
    expect(nopr.pricingEnabled).toBe(false);

    // Field tech: no prices in any template view, and can't apply / edit
    const techView = await getTemplate(tech, t.id);
    expect(techView.hasPricing).toBe(false);
    expect(JSON.stringify(techView.items)).not.toMatch(/UnitCost|0\.65|1\.10/);
    expect(JSON.stringify((await listTemplates(tech)).org)).not.toMatch(/UnitCost/);
    await expect(applyTemplate(tech, p.id, t.id, ["hang"])).rejects.toThrow(/permission|forbidden|not allowed/i);
    await expect(applyTemplate(asCapture(tech), p.id, t.id, ["hang"])).rejects.toThrow();
    await expect(updateOrgTemplate(tech, t.id, { name: "x" })).rejects.toThrow();
    // Viewer sees prices (pricing.view) but can't change anything
    expect((await getTemplate(viewer, t.id)).hasPricing).toBe(true);
    await expect(duplicateTemplate(viewer, t.id)).rejects.toThrow();
    await expect(applyTemplate(viewer, p.id, t.id, ["hang"])).rejects.toThrow();
    await expect(deleteOrgTemplate(viewer, t.id)).rejects.toThrow();
    expect((await listTemplates(viewer)).canEdit).toBe(false);
    // Duplicating an own template keeps its default prices
    const dup = await duplicateTemplate(estimator, t.id, "Priced drywall v2");
    expect(dup.items[0].materialUnitCost).toBe("0.65");
    expect(dup.sourceSystemKey).toBeNull();
  });

  it("saving scope as a template never copies prices, quantities or locations", async () => {
    const ctx = await makeTenant({ plan: "pro" });
    const p = await createProject(ctx, { name: "Source" });
    const [i] = await db.insert(scopeItems).values({ orgId: ctx.orgId, projectId: p.id, proposedAction: "Replace vanity", trade: "cabinetry", unit: "ea", quantity: "2", locationLabel: "Hall bath", pricingEnabled: true, materialUnitCost: "400" }).returning();
    const t = await createTemplateFromItems(ctx, { name: "Vanity swap", trade: "cabinetry", scopeItemIds: [i.id] });
    expect(JSON.stringify(t.items)).not.toMatch(/400|Hall bath|"quantity"/);
  });

  it("tenant isolation: other orgs get not found and don't share usage", async () => {
    const a = await makeTenant({ plan: "business" });
    const b = await makeTenant({ plan: "business" });
    const own = await createOrgTemplate(a, { name: "A only", trade: "general", items: [{ key: "k", proposedAction: "Do the thing", trade: "general", category: "other", unit: null }] });
    const pa = await createProject(a, { name: "A job" });
    const pb = await createProject(b, { name: "B job" });
    const roof = await sys(a, "roofing");
    await applyTemplate(a, pa.id, roof.id, ["tear_off"]);
    await expect(getTemplate(b, own.id)).rejects.toThrow(/not found/i);
    await expect(duplicateTemplate(b, own.id)).rejects.toThrow(/not found/i);
    await expect(applyTemplate(b, pb.id, own.id, ["k"])).rejects.toThrow(/not found/i);
    await expect(applyTemplate(b, pa.id, roof.id, ["tear_off"])).rejects.toThrow(/not found/i);
    await expect(startProjectFromTemplate(b, pa.id, { templateId: roof.id, itemKeys: ["tear_off"], areaName: "Roof" })).rejects.toThrow(/not found/i);
    await expect(updateOrgTemplate(b, own.id, { name: "mine" })).rejects.toThrow(/not found/i);
    const libB = await listTemplates(b);
    expect(libB.org).toHaveLength(0);
    expect(libB.recent).toHaveLength(0);
    expect(libB.system.find((t) => t.id === roof.id)!.useCount).toBe(0);
  });

  it("system template seeding is idempotent and self-healing", async () => {
    const before = await db.select({ id: templates.id, key: templates.systemKey }).from(templates).where(isNull(templates.orgId));
    await ensureSystemTemplates(true);
    await ensureSystemTemplates(true);
    const keys = SYSTEM_TEMPLATES.map((t) => t.systemKey);
    const after = await db.select().from(templates).where(and(isNull(templates.orgId), inArray(templates.systemKey, keys)));
    expect(after).toHaveLength(SYSTEM_TEMPLATES.length);
    for (const row of before) if (row.key && keys.includes(row.key)) expect(after.find((r) => r.systemKey === row.key)!.id).toBe(row.id);
    // A drifted row (e.g. older deploy) is repaired in place
    const drywall = after.find((r) => r.systemKey === "drywall")!;
    await db.update(templates).set({ name: "Old name", items: [] }).where(eq(templates.id, drywall.id));
    await ensureSystemTemplates(true);
    const [fixed] = await db.select().from(templates).where(eq(templates.id, drywall.id));
    expect(fixed.name).toBe(SYSTEM_TEMPLATES.find((t) => t.systemKey === "drywall")!.name);
    expect((fixed.items as unknown[]).length).toBeGreaterThan(0);
  });
});
