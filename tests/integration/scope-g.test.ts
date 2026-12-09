import { SYSTEM_TEMPLATES } from "@/lib/templates/system";
import { describe, it, expect, beforeAll } from "vitest";
import { and, eq } from "drizzle-orm";
import { makeTenant } from "../helpers/ctx";
import { db } from "@/server/db";
import { areas, auditEvents, measurements, observations, scopeItems, transcripts } from "@/server/db/schema";
import { createArea, createProject } from "@/server/services/projects";
import { processTranscript } from "@/server/services/scope-extraction";
import {
  bulkUpdateScopeItems,
  confirmScopeItem,
  createManualScopeItem,
  deleteScopeItem,
  duplicateScopeItem,
  getScopeItem,
  listScopeItems,
  reorderScopeItems,
  resolveScopeItemFlag,
  updateScopeItem,
} from "@/server/services/scope-items";
import {
  addSavedPhrase,
  applyTemplate,
  createTemplateFromItems,
  deleteOrgTemplate,
  deleteSavedPhrase,
  getTemplate,
  listSavedPhrases,
  listTemplates,
  recordSavedPhraseUse,
  updateOrgTemplate,
} from "@/server/services/templates";
import type { OrgContext } from "@/server/context";
import type { ReviewFlag, TraceRef } from "@/lib/contracts/trace";

const EXAMPLE = "Master bathroom, replace the vanity, repair the drywall behind it, paint the entire bathroom, and replace approximately twelve feet of baseboard.";

async function newTranscript(ctx: OrgContext, projectId: string, text: string) {
  const [t] = await db.insert(transcripts).values({ orgId: ctx.orgId, projectId, provider: "manual", originalText: text }).returning();
  return t;
}
const flagsOf = (v: unknown) => (v ?? []) as ReviewFlag[];

describe("processTranscript", () => {
  let ctx: OrgContext;
  let projectId: string;
  beforeAll(async () => {
    ctx = await makeTenant();
    projectId = (await createProject(ctx, { name: "Bath remodel", mode: "walkthrough" })).id;
  });

  it("turns the directive example into 4 traced items, an area, observations and a spoken measurement", async () => {
    const t = await newTranscript(ctx, projectId, EXAMPLE);
    const res = await processTranscript(ctx, t.id);
    expect(res.engine).toBe("rules@1");
    expect(res.scopeItemIds).toHaveLength(4);
    expect(res.createdAreaIds).toHaveLength(1);
    const [area] = await db.select().from(areas).where(eq(areas.id, res.createdAreaIds[0]));
    expect(area.name).toBe("Master bathroom");

    const rows = await listScopeItems(ctx, projectId);
    expect(rows.map((r) => r.item.proposedAction)).toEqual(["Replace vanity", "Repair drywall behind vanity", "Paint entire bathroom", "Replace baseboard"]);
    for (const r of rows) {
      expect(r.item.areaId).toBe(area.id);
      expect(r.item.origin).toBe("rules");
      const tr = (r.item.trace as TraceRef[]).find((x) => x.kind === "transcript");
      expect(tr && tr.kind === "transcript" && EXAMPLE.slice(tr.start, tr.end) === tr.quote).toBe(true);
    }
    const paint = rows[2].item;
    expect(paint.quantity).toBeNull();
    expect(paint.quantityStatus).toBe("missing");
    expect(paint.needsReview).toBe(true);
    expect(flagsOf(paint.reviewFlags).map((f) => f.code)).toContain("quantity_missing");
    const base = rows[3].item;
    expect(base.quantity).toBe("12.0000");
    expect(base.unit).toBe("lf");
    expect(base.quantityStatus).toBe("approximate");
    expect(base.quantityNote).toBe("approximately twelve feet");

    const ms = await db.select().from(measurements).where(eq(measurements.scopeItemId, base.id));
    expect(ms).toHaveLength(1);
    expect(ms[0]).toMatchObject({ source: "spoken", status: "approximate", unit: "lf" });
    const obs = await db.select().from(observations).where(eq(observations.transcriptId, t.id));
    expect(obs).toHaveLength(4);
    expect(res.clarifications.some((c) => c.scopeItemId === paint.id)).toBe(true);

    const [a] = await db.select().from(auditEvents).where(and(eq(auditEvents.orgId, ctx.orgId), eq(auditEvents.action, "transcript.process")));
    expect(a?.projectId).toBe(projectId);

    // Detail resolves the transcript evidence
    const d = await getScopeItem(ctx, base.id);
    expect(d.transcripts[0].quote).toContain("twelve feet of baseboard");
    expect(d.measurements).toHaveLength(1);
  });

  it("re-running is idempotent and keeps confirmed / edited items", async () => {
    const p = (await createProject(ctx, { name: "Rerun" })).id;
    const t = await newTranscript(ctx, p, EXAMPLE);
    const first = await processTranscript(ctx, t.id);
    const [vanityId, drywallId] = first.scopeItemIds;
    await updateScopeItem(ctx, vanityId, { proposedAction: "Replace vanity with 36 in. unit" });
    await confirmScopeItem(ctx, vanityId);

    const second = await processTranscript(ctx, t.id);
    const rows = await listScopeItems(ctx, p);
    expect(rows).toHaveLength(4);
    const kept = rows.find((r) => r.item.id === vanityId);
    expect(kept?.item.proposedAction).toBe("Replace vanity with 36 in. unit");
    expect(kept?.item.userConfirmedAt).not.toBeNull();
    expect(rows.some((r) => r.item.id === drywallId)).toBe(false); // unconfirmed rules item replaced
    expect(second.scopeItemIds).toHaveLength(3);
    expect(second.createdAreaIds).toHaveLength(0); // area reused
    const ms = await db.select().from(measurements).where(eq(measurements.projectId, p));
    expect(ms).toHaveLength(1);
    const obs = await db.select().from(observations).where(eq(observations.transcriptId, t.id));
    expect(obs.length).toBeLessThanOrEqual(4);
  });

  it("uses the transcript's edited text and the area the user was standing in", async () => {
    const p = (await createProject(ctx, { name: "Edited" })).id;
    const kitchen = await createArea(ctx, p, { name: "Kitchen" });
    const t = await newTranscript(ctx, p, "Replace the faucet.");
    await db.update(transcripts).set({ editedText: "Replace the faucet and the garbage disposal." }).where(eq(transcripts.id, t.id));
    const res = await processTranscript(ctx, t.id, { areaId: kitchen.id });
    const rows = await listScopeItems(ctx, p);
    expect(res.scopeItemIds.length).toBeGreaterThanOrEqual(1);
    expect(rows.every((r) => r.item.areaId === kitchen.id)).toBe(true);
    expect(rows.map((r) => r.item.proposedAction).join(" ")).toMatch(/disposal/i);
  });

  it("never invents a quantity", async () => {
    const p = (await createProject(ctx, { name: "No qty" })).id;
    const t = await newTranscript(ctx, p, "Living room, replace the carpet and patch the nail pops.");
    await processTranscript(ctx, t.id);
    const rows = await listScopeItems(ctx, p);
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect(r.item.quantity).toBeNull();
  });
});

describe("scope items service", () => {
  it("creates, edits, confirms, bulk-updates, duplicates, reorders and deletes", async () => {
    const ctx = await makeTenant();
    const p = (await createProject(ctx, { name: "Manual" })).id;
    const area = await createArea(ctx, p, { name: "Garage" });
    const a = await createManualScopeItem(ctx, p, { proposedAction: "Replace garage door opener", trade: "doors_windows", unit: "ea" });
    expect(a.origin).toBe("manual");
    expect(a.quantity).toBeNull();
    expect(a.quantityStatus).toBe("missing");
    expect((a.trace as TraceRef[])[0].kind).toBe("user_instruction");

    await expect(updateScopeItem(ctx, a.id, { quantity: "1.5.2" })).rejects.toThrow();
    const u = await updateScopeItem(ctx, a.id, { quantity: "1", quantityStatus: "confirmed", areaId: area.id });
    expect(u.quantity).toBe("1.0000");
    expect(u.areaId).toBe(area.id);
    expect(flagsOf(u.reviewFlags).some((f) => f.code === "quantity_missing")).toBe(false);

    const b = await createManualScopeItem(ctx, p, { proposedAction: "Paint garage walls", trade: "painting" });
    const n = await bulkUpdateScopeItems(ctx, p, [a.id, b.id], { priority: "high" });
    expect(n).toBe(2);
    const dup = await duplicateScopeItem(ctx, b.id);
    expect(dup.proposedAction).toBe("Paint garage walls");
    expect(dup.id).not.toBe(b.id);

    await reorderScopeItems(ctx, p, [dup.id, b.id, a.id]);
    const order = (await listScopeItems(ctx, p)).map((r) => r.item.id);
    expect(order).toEqual([dup.id, b.id, a.id]);

    const c = await confirmScopeItem(ctx, b.id);
    expect(c.userConfirmedAt).not.toBeNull();
    expect(c.needsReview).toBe(false);

    await deleteScopeItem(ctx, dup.id);
    expect(await listScopeItems(ctx, p)).toHaveLength(2);
  });

  it("resolves a single review flag", async () => {
    const ctx = await makeTenant();
    const p = (await createProject(ctx, { name: "Flags" })).id;
    const t = await newTranscript(ctx, p, EXAMPLE);
    const res = await processTranscript(ctx, t.id);
    const paintId = res.scopeItemIds[2];
    const r = await resolveScopeItemFlag(ctx, paintId, "quantity_missing");
    expect(flagsOf(r.reviewFlags).some((f) => f.code === "quantity_missing")).toBe(false);
  });

  it("viewers cannot mutate", async () => {
    const owner = await makeTenant();
    const p = (await createProject(owner, { name: "RO" })).id;
    const viewer = { ...owner, role: "viewer" as const };
    await expect(createManualScopeItem(viewer, p, { proposedAction: "x" })).rejects.toThrow(/permission/i);
  });

  it("tenant isolation: another org gets not found", async () => {
    const a = await makeTenant();
    const b = await makeTenant();
    const p = (await createProject(a, { name: "A job" })).id;
    const item = await createManualScopeItem(a, p, { proposedAction: "Replace toilet", trade: "plumbing" });
    const t = await newTranscript(a, p, EXAMPLE);
    await expect(listScopeItems(b, p)).rejects.toThrow(/not found/i);
    await expect(getScopeItem(b, item.id)).rejects.toThrow(/not found/i);
    await expect(updateScopeItem(b, item.id, { proposedAction: "hijack" })).rejects.toThrow(/not found/i);
    await expect(confirmScopeItem(b, item.id)).rejects.toThrow(/not found/i);
    await expect(duplicateScopeItem(b, item.id)).rejects.toThrow(/not found/i);
    await expect(deleteScopeItem(b, item.id)).rejects.toThrow(/not found/i);
    await expect(createManualScopeItem(b, p, { proposedAction: "x" })).rejects.toThrow(/not found/i);
    await expect(bulkUpdateScopeItems(b, p, [item.id], { status: "approved" })).rejects.toThrow(/not found/i);
    await expect(processTranscript(b, t.id)).rejects.toThrow(/not found/i);
    // b's own project cannot reference a's item either
    const pb = (await createProject(b, { name: "B job" })).id;
    await expect(bulkUpdateScopeItems(b, pb, [item.id], { status: "approved" })).rejects.toThrow(/not found/i);
    const [still] = await db.select().from(scopeItems).where(eq(scopeItems.id, item.id));
    expect(still.proposedAction).toBe("Replace toilet");
  });
});

describe("templates service", () => {
  it("lists every system template and applies chosen items as template-origin items with quantity flags", async () => {
    const ctx = await makeTenant();
    const p = (await createProject(ctx, { name: "Tpl" })).id;
    const area = await createArea(ctx, p, { name: "Hall bath" });
    const { system, org, canCreate } = await listTemplates(ctx);
    expect(system).toHaveLength(SYSTEM_TEMPLATES.length);
    expect(org).toHaveLength(0);
    expect(canCreate).toBe(true); // pro plan
    for (const t of system) {
      expect(t.itemCount).toBeGreaterThanOrEqual(6);
      expect(t.itemCount).toBeLessThanOrEqual(20);
      expect(t).not.toHaveProperty("items"); // library lists are summaries
    }
    const drywall = await getTemplate(ctx, system.find((t) => t.systemKey === "drywall")!.id);
    const keys = drywall.items.slice(0, 3).map((i) => i.key);
    const ids = await applyTemplate(ctx, p, drywall.id, keys, area.id);
    expect(ids).toHaveLength(3);
    const rows = await listScopeItems(ctx, p);
    for (const r of rows) {
      expect(r.item.origin).toBe("template");
      expect(r.item.areaId).toBe(area.id);
      expect(r.item.quantity).toBeNull();
      expect((r.item.trace as TraceRef[])[0]).toMatchObject({ kind: "template", templateId: drywall.id });
    }
    const withUnit = rows.filter((r) => r.item.unit && r.item.unit !== "ls");
    expect(withUnit.length).toBeGreaterThan(0);
    for (const r of withUnit) expect(r.flags.map((f) => f.code)).toContain("quantity_missing");
    const d = await getScopeItem(ctx, ids[0]);
    expect(d.templates[0].name).toBe(drywall.name);
  });

  it("org templates: create from items, update, apply, delete; gated by plan", async () => {
    const ctx = await makeTenant({ plan: "pro" });
    const p = (await createProject(ctx, { name: "Org tpl" })).id;
    const i1 = await createManualScopeItem(ctx, p, { proposedAction: "Replace GFCI outlet", trade: "electrical", unit: "ea", exclusions: "Panel work" });
    const i2 = await createManualScopeItem(ctx, p, { proposedAction: "Install bath fan", trade: "electrical", unit: "ea" });
    const t = await createTemplateFromItems(ctx, { name: "Bath electrical", trade: "electrical", scopeItemIds: [i1.id, i2.id] });
    expect(t.items).toHaveLength(2);
    expect(t.items[0]).toMatchObject({ proposedAction: "Replace GFCI outlet", exclusions: "Panel work", unit: "ea" });
    expect(JSON.stringify(t.items)).not.toMatch(/quantity/);

    const u = await updateOrgTemplate(ctx, t.id, { name: "Bath electrical v2", items: [...t.items, { key: "x", proposedAction: "Add dedicated circuit", trade: "electrical", category: "install", unit: "ea" }] });
    expect(u.name).toBe("Bath electrical v2");
    expect(u.items).toHaveLength(3);
    const ids = await applyTemplate(ctx, p, t.id, ["x"]);
    expect(ids).toHaveLength(1);
    expect((await listTemplates(ctx)).org.map((x) => x.id)).toContain(t.id);

    await deleteOrgTemplate(ctx, t.id);
    await expect(getTemplate(ctx, t.id)).rejects.toThrow(/not found/i);

    const solo = await makeTenant({ plan: "solo" });
    const ps = (await createProject(solo, { name: "Solo" })).id;
    const si = await createManualScopeItem(solo, ps, { proposedAction: "Patch drywall" });
    await expect(createTemplateFromItems(solo, { name: "Mine", trade: "drywall", scopeItemIds: [si.id] })).rejects.toThrow(/Pro and Business/);
    expect((await listTemplates(solo)).canCreate).toBe(false);
  });

  it("system templates are read-only", async () => {
    const ctx = await makeTenant();
    const sys = (await listTemplates(ctx)).system[0];
    await expect(updateOrgTemplate(ctx, sys.id, { name: "Mine now" })).rejects.toThrow(/not found/i);
    await expect(deleteOrgTemplate(ctx, sys.id)).rejects.toThrow(/not found/i);
  });

  it("saved phrases: add (deduped), list, record use, delete", async () => {
    const ctx = await makeTenant();
    const a = await addSavedPhrase(ctx, { kind: "exclusion", text: "Permit fees are not included." });
    const again = await addSavedPhrase(ctx, { kind: "exclusion", text: "permit fees are not included." });
    expect(again.id).toBe(a.id);
    await addSavedPhrase(ctx, { kind: "assumption", text: "Work area is accessible during business hours." });
    await recordSavedPhraseUse(ctx, a.id);
    await recordSavedPhraseUse(ctx, a.id);
    const ex = await listSavedPhrases(ctx, "exclusion");
    expect(ex).toHaveLength(1);
    expect(ex[0].useCount).toBe(2);
    expect(await listSavedPhrases(ctx)).toHaveLength(2);
    await expect(addSavedPhrase(ctx, { kind: "bogus" as never, text: "x" })).rejects.toThrow();
    await deleteSavedPhrase(ctx, a.id);
    expect(await listSavedPhrases(ctx, "exclusion")).toHaveLength(0);
  });

  it("tenant isolation: another org gets not found for templates and phrases", async () => {
    const a = await makeTenant({ plan: "business" });
    const b = await makeTenant({ plan: "business" });
    const pa = (await createProject(a, { name: "A" })).id;
    const pb = (await createProject(b, { name: "B" })).id;
    const item = await createManualScopeItem(a, pa, { proposedAction: "Replace window", trade: "doors_windows" });
    const t = await createTemplateFromItems(a, { name: "A only", trade: "doors_windows", scopeItemIds: [item.id] });
    const phrase = await addSavedPhrase(a, { kind: "note", text: "A's note" });

    expect((await listTemplates(b)).org).toHaveLength(0);
    await expect(getTemplate(b, t.id)).rejects.toThrow(/not found/i);
    await expect(applyTemplate(b, pb, t.id, [t.items[0].key])).rejects.toThrow(/not found/i);
    await expect(updateOrgTemplate(b, t.id, { name: "x" })).rejects.toThrow(/not found/i);
    await expect(deleteOrgTemplate(b, t.id)).rejects.toThrow(/not found/i);
    await expect(createTemplateFromItems(b, { name: "steal", trade: "general", scopeItemIds: [item.id] })).rejects.toThrow(/not found/i);
    await expect(applyTemplate(b, pa, (await listTemplates(b)).system[0].id, ["x"])).rejects.toThrow(/not found/i);
    expect(await listSavedPhrases(b)).toHaveLength(0);
    await expect(recordSavedPhraseUse(b, phrase.id)).rejects.toThrow(/not found/i);
    await expect(deleteSavedPhrase(b, phrase.id)).rejects.toThrow(/not found/i);
    expect(await listSavedPhrases(a)).toHaveLength(1);
  });
});
