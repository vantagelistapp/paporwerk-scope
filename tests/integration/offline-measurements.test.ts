import { describe, it, expect, vi, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { NextRequest } from "next/server";

const session = vi.hoisted(() => ({ ctx: null as null | import("@/server/context").OrgContext }));
vi.mock("@/server/auth/session", () => ({ getSession: async () => (session.ctx ? { ctx: session.ctx } : null) }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

import { db } from "@/server/db";
import { auditEvents, measurements, projects, scopeItems } from "@/server/db/schema";
import type { OrgContext } from "@/server/context";
import { makeTenant } from "../helpers/ctx";
import { createArea, createProject, startWalkthrough } from "@/server/services/projects";
import { captureQueuedMeasurement } from "@/server/services/measurements";
import { assertQueueOwner, offlineBootstrap } from "@/server/services/offline";
import { POST as measurementRoute } from "@/app/api/capture/measurement/route";
import { POST as textRoute } from "@/app/api/capture/text/route";

const rect = { formula: "rect_area" as const, inputs: { length: "12'6\"", width: "10'" } };

async function item(ctx: OrgContext, projectId: string) {
  const [r] = await db
    .insert(scopeItems)
    .values({ orgId: ctx.orgId, projectId, proposedAction: "Replace carpet", trace: [{ kind: "user_instruction", userId: ctx.userId, at: new Date().toISOString() }] })
    .returning();
  return r;
}

function post(url: string, fields: Record<string, string>) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  return new NextRequest(`http://scope.test${url}`, { method: "POST", body: fd, headers: { origin: "http://scope.test", host: "scope.test" } });
}
const call = (handler: typeof measurementRoute, req: NextRequest) => handler(req, { params: Promise.resolve({}) });

describe("queued measurement capture (service)", () => {
  it("is idempotent per clientId: a replay returns the same row and writes nothing", async () => {
    const a = await makeTenant();
    const p = await createProject(a, { name: "Basement" });
    const clientId = randomUUID();
    const first = await captureQueuedMeasurement(a, { projectId: p.id, clientId, measurement: rect });
    expect(first.duplicate).toBe(false);
    expect(first.measurement.clientId).toBe(clientId);
    expect(Number(first.measurement.value)).toBe(125);
    const again = await captureQueuedMeasurement(a, { projectId: p.id, clientId, measurement: rect });
    expect(again.duplicate).toBe(true);
    expect(again.measurement.id).toBe(first.measurement.id);
    const rows = await db.select().from(measurements).where(and(eq(measurements.orgId, a.orgId), eq(measurements.clientId, clientId)));
    expect(rows).toHaveLength(1);
  });

  it("concurrent replays still create exactly one row (unique index)", async () => {
    const a = await makeTenant();
    const p = await createProject(a, { name: "Race" });
    const clientId = randomUUID();
    const out = await Promise.all([0, 1, 2, 3].map(() => captureQueuedMeasurement(a, { projectId: p.id, clientId, measurement: { value: "14", unit: "lf" } })));
    expect(new Set(out.map((o) => o.measurement.id)).size).toBe(1);
    expect(out.filter((o) => !o.duplicate)).toHaveLength(1);
  });

  it("enforces uniqueness in the database per org", async () => {
    const a = await makeTenant();
    const p = await createProject(a, { name: "DB" });
    const clientId = randomUUID();
    await captureQueuedMeasurement(a, { projectId: p.id, clientId, measurement: { value: "1", unit: "ea" } });
    await expect(
      db.insert(measurements).values({ orgId: a.orgId, projectId: p.id, label: "x", value: "1", unit: "ea", clientId }),
    ).rejects.toThrow();
  });

  it("the same clientId in another org is a different capture", async () => {
    const a = await makeTenant();
    const b = await makeTenant();
    const pa = await createProject(a, { name: "A" });
    const pb = await createProject(b, { name: "B" });
    const clientId = randomUUID();
    const ra = await captureQueuedMeasurement(a, { projectId: pa.id, clientId, measurement: { value: "2", unit: "ea" } });
    const rb = await captureQueuedMeasurement(b, { projectId: pb.id, clientId, measurement: { value: "3", unit: "ea" } });
    expect(rb.duplicate).toBe(false);
    expect(rb.measurement.id).not.toBe(ra.measurement.id);
  });

  it("rejects reusing a clientId for a different project", async () => {
    const a = await makeTenant();
    const p1 = await createProject(a, { name: "One" });
    const p2 = await createProject(a, { name: "Two" });
    const clientId = randomUUID();
    await captureQueuedMeasurement(a, { projectId: p1.id, clientId, measurement: { value: "2", unit: "ea" } });
    await expect(captureQueuedMeasurement(a, { projectId: p2.id, clientId, measurement: { value: "2", unit: "ea" } })).rejects.toThrow(/different project/);
  });

  it("validates like createMeasurement", async () => {
    const a = await makeTenant();
    const p = await createProject(a, { name: "V" });
    await expect(captureQueuedMeasurement(a, { projectId: p.id, clientId: "short", measurement: rect })).rejects.toThrow(/client id/i);
    await expect(captureQueuedMeasurement(a, { projectId: p.id, clientId: randomUUID(), measurement: { value: "-3", unit: "lf" } })).rejects.toThrow();
    await expect(captureQueuedMeasurement(a, { projectId: p.id, clientId: randomUUID(), measurement: { formula: "rect_area", inputs: { length: "abc", width: "3" } } })).rejects.toThrow();
  });

  it("tags the area and can apply to a scope item once (not again on replay)", async () => {
    const a = await makeTenant();
    const p = await createProject(a, { name: "Apply" });
    const area = await createArea(a, p.id, { name: "Den" });
    const it1 = await item(a, p.id);
    const tagged = await captureQueuedMeasurement(a, { projectId: p.id, clientId: randomUUID(), areaId: area.id, measurement: { value: "9", unit: "sf" } });
    expect(tagged.measurement.areaId).toBe(area.id);
    const clientId = randomUUID();
    const r = await captureQueuedMeasurement(a, { projectId: p.id, clientId, measurement: rect, applyTo: { itemId: it1.id, wastePct: "10" } });
    expect(r.item?.id).toBe(it1.id);
    expect(Number(r.item?.quantity)).toBe(137.5);
    await db.update(scopeItems).set({ quantity: "1" }).where(eq(scopeItems.id, it1.id));
    const replay = await captureQueuedMeasurement(a, { projectId: p.id, clientId, measurement: rect, applyTo: { itemId: it1.id, wastePct: "10" } });
    expect(replay.duplicate).toBe(true);
    const [after] = await db.select().from(scopeItems).where(eq(scopeItems.id, it1.id));
    expect(Number(after.quantity)).toBe(1);
  });

  it("insert + apply are one transaction: a failed apply leaves nothing, so the retry applies", async () => {
    const a = await makeTenant();
    const p = await createProject(a, { name: "Atomic" });
    const it1 = await item(a, p.id);
    const clientId = randomUUID();
    const big = { value: "9999999999", unit: "sf" };
    // The apply step fails AFTER the insert (waste pushes the quantity over the column limit).
    await expect(captureQueuedMeasurement(a, { projectId: p.id, clientId, measurement: big, applyTo: { itemId: it1.id, wastePct: "50" } })).rejects.toThrow(/too large/);
    expect(await db.select().from(measurements).where(and(eq(measurements.orgId, a.orgId), eq(measurements.clientId, clientId)))).toHaveLength(0);
    // The queue retries the same clientId (here with a fixed waste): not a "duplicate"; the item is updated.
    const retry = await captureQueuedMeasurement(a, { projectId: p.id, clientId, measurement: big, applyTo: { itemId: it1.id, wastePct: "0" } });
    expect(retry.duplicate).toBe(false);
    expect(retry.item?.id).toBe(it1.id);
    const [after] = await db.select().from(scopeItems).where(eq(scopeItems.id, it1.id));
    expect(Number(after.quantity)).toBe(9999999999);
  });

  it("a replay with a different payload is still a duplicate (no second write) but is audited", async () => {
    const a = await makeTenant();
    const p = await createProject(a, { name: "Mismatch" });
    const clientId = randomUUID();
    const first = await captureQueuedMeasurement(a, { projectId: p.id, clientId, measurement: { value: "2", unit: "ea" } });
    const same = await captureQueuedMeasurement(a, { projectId: p.id, clientId, measurement: { value: "2.0", unit: "EA" } });
    expect(same.duplicate).toBe(true);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const other = await captureQueuedMeasurement(a, { projectId: p.id, clientId, measurement: { value: "3", unit: "ea" } });
    warn.mockRestore();
    expect(other.duplicate).toBe(true);
    expect(other.measurement.id).toBe(first.measurement.id);
    expect(Number(other.measurement.value)).toBe(2);
    const ev = await db.select().from(auditEvents).where(and(eq(auditEvents.orgId, a.orgId), eq(auditEvents.action, "measurement.replay_mismatch")));
    expect(ev).toHaveLength(1);
    expect(ev[0].entityId).toBe(first.measurement.id);
    expect(ev[0].metadata).toMatchObject({ clientId, fields: ["value"] });
  });

  it("viewer is rejected", async () => {
    const a = await makeTenant();
    const p = await createProject(a, { name: "View" });
    const v: OrgContext = { ...a, role: "viewer" };
    await expect(captureQueuedMeasurement(v, { projectId: p.id, clientId: randomUUID(), measurement: rect })).rejects.toThrow(/permission/);
  });

  it("tenant isolation: another org's project, area and scope item are not found", async () => {
    const a = await makeTenant();
    const b = await makeTenant();
    const pa = await createProject(a, { name: "A" });
    const pb = await createProject(b, { name: "B" });
    const areaA = await createArea(a, pa.id, { name: "Kitchen" });
    const itemA = await item(a, pa.id);
    await expect(captureQueuedMeasurement(b, { projectId: pa.id, clientId: randomUUID(), measurement: rect })).rejects.toThrow(/not found/i);
    await expect(captureQueuedMeasurement(b, { projectId: pb.id, clientId: randomUUID(), areaId: areaA.id, measurement: rect })).rejects.toThrow(/not found/i);
    await expect(captureQueuedMeasurement(b, { projectId: pb.id, clientId: randomUUID(), measurement: rect, applyTo: { itemId: itemA.id } })).rejects.toThrow(/not found/i);
    const rows = await db.select().from(measurements).where(eq(measurements.orgId, b.orgId));
    expect(rows).toHaveLength(0);
  });
});

describe("POST /api/capture/measurement", () => {
  beforeEach(() => {
    session.ctx = null;
  });

  it("201 on create, 200 duplicate on replay, one row", async () => {
    const a = await makeTenant();
    session.ctx = a;
    const p = await createProject(a, { name: "Route" });
    const clientId = randomUUID();
    const fields = { projectId: p.id, clientId, measurement: JSON.stringify(rect), queueUserId: a.userId, queueOrgId: a.orgId, preview: "125 sf" };
    const r1 = await call(measurementRoute, post("/api/capture/measurement", fields));
    expect(r1.status).toBe(201);
    const b1 = await r1.json();
    expect(b1.duplicate).toBe(false);
    const r2 = await call(measurementRoute, post("/api/capture/measurement", fields));
    expect(r2.status).toBe(200);
    expect((await r2.json()).measurement.id).toBe(b1.measurement.id);
    expect(await db.select().from(measurements).where(eq(measurements.projectId, p.id))).toHaveLength(1);
  });

  it("401 signed out, 400 invalid, 403 viewer, 404 other org", async () => {
    const a = await makeTenant();
    const b = await makeTenant();
    const p = await createProject(a, { name: "Codes" });
    const fields = (extra: Record<string, string> = {}) => ({ projectId: p.id, clientId: randomUUID(), measurement: JSON.stringify(rect), ...extra });
    expect((await call(measurementRoute, post("/api/capture/measurement", fields()))).status).toBe(401);
    session.ctx = a;
    expect((await call(measurementRoute, post("/api/capture/measurement", fields({ measurement: "{not json" })))).status).toBe(400);
    expect((await call(measurementRoute, post("/api/capture/measurement", fields({ measurement: JSON.stringify({ value: "x", unit: "lf" }) })))).status).toBe(400);
    session.ctx = { ...a, role: "viewer" };
    expect((await call(measurementRoute, post("/api/capture/measurement", fields()))).status).toBe(403);
    session.ctx = b;
    expect((await call(measurementRoute, post("/api/capture/measurement", fields()))).status).toBe(404);
    expect(await db.select().from(projects).where(eq(projects.orgId, b.orgId))).toHaveLength(0);
  });

  it("rejects a capture queued by a different user or org on the same device (403)", async () => {
    const a = await makeTenant();
    const other = await makeTenant();
    session.ctx = a;
    const p = await createProject(a, { name: "Shared phone" });
    const base = { projectId: p.id, measurement: JSON.stringify(rect) };
    const wrongUser = await call(measurementRoute, post("/api/capture/measurement", { ...base, clientId: randomUUID(), queueUserId: other.userId, queueOrgId: a.orgId }));
    expect(wrongUser.status).toBe(403);
    const body = await wrongUser.json();
    expect(body.error).toMatch(/different account/);
    // Distinct code: the client holds the item for its owner instead of marking it rejected.
    expect(body.code).toBe("queue_owner");
    const wrongOrg = await call(measurementRoute, post("/api/capture/measurement", { ...base, clientId: randomUUID(), queueUserId: a.userId, queueOrgId: other.orgId }));
    expect(wrongOrg.status).toBe(403);
    expect(await db.select().from(measurements).where(eq(measurements.projectId, p.id))).toHaveLength(0);
  });

  it("typed-note route applies the same owner check", async () => {
    const a = await makeTenant();
    const other = await makeTenant();
    session.ctx = a;
    const p = await createProject(a, { name: "Notes" });
    const res = await call(textRoute, post("/api/capture/text", { projectId: p.id, clientId: randomUUID(), text: "Replace faucet", queueUserId: other.userId, queueOrgId: other.orgId }));
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("queue_owner");
    // A plain permission problem keeps the generic code (rejected client-side).
    session.ctx = { ...a, role: "viewer" };
    const viewer = await call(measurementRoute, post("/api/capture/measurement", { projectId: p.id, clientId: randomUUID(), measurement: JSON.stringify(rect) }));
    expect(viewer.status).toBe(403);
    expect((await viewer.json()).code).toBe("forbidden");
  });
});

describe("offline helpers", () => {
  it("assertQueueOwner accepts unstamped and matching captures", () => {
    const ctx: OrgContext = { orgId: "o1", userId: "u1", role: "member", plan: "pro" };
    expect(() => assertQueueOwner(ctx, {})).not.toThrow();
    expect(() => assertQueueOwner(ctx, { queueUserId: "u1", queueOrgId: "o1" })).not.toThrow();
    expect(() => assertQueueOwner(ctx, { queueUserId: "u2" })).toThrow(/different account/);
    expect(() => assertQueueOwner(ctx, { queueOrgId: "o2" })).toThrow(/different account/);
  });

  it("bootstrap lists only this org's non-archived projects with their areas", async () => {
    const a = await makeTenant();
    const b = await makeTenant();
    const p1 = await createProject(a, { name: "Active job" });
    await createArea(a, p1.id, { name: "Attic" });
    const p2 = await createProject(a, { name: "Old job" });
    await db.update(projects).set({ status: "archived" }).where(eq(projects.id, p2.id));
    await createProject(b, { name: "Other org job" });
    const boot = await offlineBootstrap(a);
    expect(boot.identity).toMatchObject({ userId: a.userId, orgId: a.orgId, canCapture: true });
    expect(boot.projects.map((p) => p.name)).toEqual(["Active job"]);
    expect(boot.projects[0].areas.map((x) => x.name)).toEqual(["Attic"]);
    expect(boot.projects[0].walkthroughId).toBeNull();
    expect((await offlineBootstrap({ ...a, role: "viewer" })).identity.canCapture).toBe(false);
    const wp = await createProject(a, { name: "Walk job", mode: "walkthrough" });
    const w = await startWalkthrough(a, wp.id, {});
    expect((await offlineBootstrap(a)).projects.find((p) => p.id === wp.id)?.walkthroughId).toBe(w.id);
  });
});
