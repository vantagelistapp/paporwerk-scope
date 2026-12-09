import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { makeTenant } from "../helpers/ctx";
import { db } from "@/server/db";
import { areas, customers, memberships, projects, scopeItems, templates, users } from "@/server/db/schema";
import { asCapture, type OrgContext } from "@/server/context";
import type { Role } from "@/lib/contracts/domain";
import { CATALOGUE_VERSION, SYSTEM_TEMPLATES } from "@/lib/templates/system";
import { syncSystemTemplates } from "@/server/db/system-templates";
import { setUpNewProject } from "@/server/services/project-setup";
import { createProject } from "@/server/services/projects";
import {
  applyTemplate, createOrgTemplate, createTemplateFromItems, deleteOrgTemplate, duplicateTemplate, ensureSystemTemplates, getTemplate, listTemplates,
  MAX_ORG_TEMPLATES, startProjectFromTemplate, updateOrgTemplate,
} from "@/server/services/templates";

async function joinAs(owner: OrgContext, role: Role): Promise<OrgContext> {
  const tag = randomUUID().slice(0, 8);
  const [u] = await db.insert(users).values({ email: `tl-${tag}@example.test`, name: `${role} ${tag}`, passwordHash: "x" }).returning();
  await db.insert(memberships).values({ orgId: owner.orgId, userId: u.id, role });
  return { orgId: owner.orgId, userId: u.id, role, plan: owner.plan };
}
const sys = async (ctx: OrgContext, key: string) => getTemplate(ctx, (await listTemplates(ctx)).system.find((t) => t.systemKey === key)!.id);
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

    // Field tech: never loads templates (templates.view), can't apply / edit
    await expect(getTemplate(tech, t.id)).rejects.toThrow(/permission/i);
    await expect(listTemplates(tech)).rejects.toThrow(/permission/i);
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

  it("versioned catalogue: no rewrite when current, never rolls back a newer version, upgrades older rows", async () => {
    await ensureSystemTemplates(true);
    const key = "gutters";
    const [before] = await db.select().from(templates).where(eq(templates.systemKey, key));
    expect(before.catalogueVersion).toBe(CATALOGUE_VERSION);
    // jsonb readback has a different key order than the source: must still count as unchanged
    const r1 = await syncSystemTemplates(db);
    expect(r1.written).toEqual([]);
    const [same] = await db.select().from(templates).where(eq(templates.systemKey, key));
    expect(same.updatedAt.getTime()).toBe(before.updatedAt.getTime());
    try {
      // A newer build wrote this row: this (older) build must leave it alone
      await db.update(templates).set({ catalogueVersion: CATALOGUE_VERSION + 1, name: "From the future" }).where(eq(templates.id, before.id));
      const r2 = await syncSystemTemplates(db);
      expect(r2.newer).toContain(key);
      expect((await db.select().from(templates).where(eq(templates.id, before.id)))[0].name).toBe("From the future");
      // Row from before versioning (null) or an older version is upgraded in place
      await db.update(templates).set({ catalogueVersion: null, name: "Old name" }).where(eq(templates.id, before.id));
      await ensureSystemTemplates(true);
      const [up] = await db.select().from(templates).where(eq(templates.id, before.id));
      expect(up.name).toBe(before.name);
      expect(up.catalogueVersion).toBe(CATALOGUE_VERSION);
    } finally {
      await db.update(templates).set({ catalogueVersion: CATALOGUE_VERSION, name: before.name, items: before.items }).where(eq(templates.id, before.id));
    }
  });

  it("library lists send summaries only; full items load per template", async () => {
    const ctx = await makeTenant({ plan: "business" });
    await createOrgTemplate(ctx, { name: "Summ", trade: "general", items: [{ key: "a", proposedAction: "Seal the widget", trade: "general", category: "other", unit: null, materialUnitCost: "5" }] });
    const lib = await listTemplates(ctx);
    for (const t of [...lib.system, ...lib.org]) expect(t).not.toHaveProperty("items");
    const own = lib.org[0];
    expect(own).toMatchObject({ itemCount: 1, hasPricing: true });
    expect(own.searchText).toContain("Seal the widget");
    expect(lib.system.find((t) => t.systemKey === "roofing")!.itemCount).toBe(SYSTEM_TEMPLATES.find((t) => t.systemKey === "roofing")!.items.length);
    expect((await getTemplate(ctx, own.id)).items[0].materialUnitCost).toBe("5");
  });

  it("caps company templates per org (create, from items, duplicate)", async () => {
    const ctx = await makeTenant({ plan: "business" });
    const item = { key: "a", proposedAction: "Do the thing", trade: "general" as const, category: "other" as const, unit: null };
    await db.insert(templates).values(Array.from({ length: MAX_ORG_TEMPLATES - 1 }, (_, i) => ({ orgId: ctx.orgId, name: `T${i}`, trade: "general", items: [item] })));
    const last = await createOrgTemplate(ctx, { name: "Last one", trade: "general", items: [item] });
    await expect(createOrgTemplate(ctx, { name: "Over", trade: "general", items: [item] })).rejects.toThrow(/up to 200/);
    await expect(duplicateTemplate(ctx, last.id)).rejects.toThrow(/up to 200/);
    const p = await createProject(ctx, { name: "Cap" });
    const [si] = await db.insert(scopeItems).values({ orgId: ctx.orgId, projectId: p.id, proposedAction: "Patch wall" }).returning();
    await expect(createTemplateFromItems(ctx, { name: "Over", trade: "general", scopeItemIds: [si.id] })).rejects.toThrow(/up to 200/);
    // concurrent creates can't overshoot the cap
    await deleteOrgTemplate(ctx, last.id);
    const results = await Promise.allSettled([1, 2, 3].map((n) => createOrgTemplate(ctx, { name: `Race ${n}`, trade: "general", items: [item] })));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const [{ n }] = await db.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(templates).where(eq(templates.orgId, ctx.orgId));
    expect(n).toBe(MAX_ORG_TEMPLATES);
  });

  it("concurrent applies get distinct sort orders; a repeated request id adds nothing", async () => {
    const ctx = await makeTenant({ plan: "pro" });
    const p = await createProject(ctx, { name: "Race" });
    const roof = await sys(ctx, "roofing");
    const keys = roof.items.slice(0, 3).map((i) => i.key);
    await Promise.all([1, 2, 3].map(() => applyTemplate(ctx, p.id, roof.id, keys)));
    const orders = (await itemsOf(p.id)).map((r) => r.sortOrder);
    expect(orders).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    const requestId = randomUUID();
    const [a, b] = await Promise.all([applyTemplate(ctx, p.id, roof.id, keys, null, { requestId }), applyTemplate(ctx, p.id, roof.id, keys, null, { requestId })]);
    expect(a).toEqual(b);
    expect(await itemsOf(p.id)).toHaveLength(12);
    // unknown keys are dropped; only unknown → not found
    expect(await applyTemplate(ctx, p.id, roof.id, [keys[0], "gone"])).toHaveLength(1);
  });

  it("new project + template is atomic, validated up front and idempotent per request id", async () => {
    const ctx = await makeTenant({ plan: "pro" });
    const kitchen = await sys(ctx, "kitchen_remodel");
    const tag = randomUUID().slice(0, 8);
    const projectCount = async () => (await db.select().from(projects).where(eq(projects.orgId, ctx.orgId))).length;
    const customerNamed = async (name: string) => db.select().from(customers).where(and(eq(customers.orgId, ctx.orgId), eq(customers.name, name)));

    // Invalid template choice: nothing is created
    await expect(setUpNewProject(ctx, { newCustomer: { name: `C1 ${tag}` }, project: { name: "X" }, template: { templateId: kitchen.id, itemKeys: ["nope"] } })).rejects.toThrow(/not found/i);
    await expect(setUpNewProject(ctx, { newCustomer: { name: `C1 ${tag}` }, project: { name: "X" }, template: { templateId: randomUUID(), itemKeys: ["x"] } })).rejects.toThrow(/not found/i);
    expect(await customerNamed(`C1 ${tag}`)).toHaveLength(0);
    // A failure after the customer was created rolls the customer back too
    await expect(setUpNewProject(ctx, { newCustomer: { name: `C2 ${tag}` }, propertyId: randomUUID(), project: { name: "X" } })).rejects.toThrow(/not found/i);
    expect(await customerNamed(`C2 ${tag}`)).toHaveLength(0);
    expect(await projectCount()).toBe(0);

    // Success: everything at once; a resubmit with the same request id returns the same project
    const requestId = randomUUID();
    const input = {
      requestId, newCustomer: { name: `C3 ${tag}` }, newProperty: { name: "12 Elm St" }, project: { name: "Kitchen" },
      template: { templateId: kitchen.id, itemKeys: [kitchen.items[0].key, kitchen.items[1].key, "removed-since"], areaName: "Kitchen" },
    };
    const [r1, r2] = await Promise.all([setUpNewProject(ctx, input), setUpNewProject(ctx, input)]);
    expect(r1.project.id).toBe(r2.project.id);
    expect([r1.replayed, r2.replayed].sort()).toEqual([false, true]);
    expect(await projectCount()).toBe(1);
    expect(await customerNamed(`C3 ${tag}`)).toHaveLength(1);
    const rows = await itemsOf(r1.project.id);
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.areaId)).toBe(true);
    // Another org can't replay or see it
    const other = await makeTenant({ plan: "pro" });
    const r3 = await setUpNewProject(other, { requestId, project: { name: "Other" } });
    expect(r3.project.id).not.toBe(r1.project.id);
  });
});
