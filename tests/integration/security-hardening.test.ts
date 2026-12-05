import { describe, it, expect } from "vitest";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { eq } from "drizzle-orm";

process.env.STORAGE_LOCAL_DIR ??= path.join(os.tmpdir(), "scope-test-storage-security");

import { makeTenant } from "../helpers/ctx";
import { db } from "@/server/db";
import { changeOrders, scopeItemPhotos, scopeItems } from "@/server/db/schema";
import type { OrgContext } from "@/server/context";
import { createProject } from "@/server/services/projects";
import { addChangeOrderLine, createChangeOrder, markChangeOrderStatus } from "@/server/services/change-orders";
import { bulkUpdateScopeItems, createManualScopeItem, deleteScopeItem, duplicateScopeItem, updateScopeItem } from "@/server/services/scope-items";
import { linkPhotoToScopeItem, uploadPhoto } from "@/server/services/photos";
import { csvCell } from "@/server/services/exports";
import { ipFromHeaders } from "@/server/auth/ip";
import { readBodyLimited, readFormDataLimited } from "@/server/auth/api";

const hdrs = (o: Record<string, string>) => new Headers(o);

describe("security: change-order status requires member role", () => {
  it("viewer cannot record acknowledged/declined through the status action path", async () => {
    const a = await makeTenant({ plan: "pro" });
    const p = await createProject(a, { name: "Job" });
    const co = await createChangeOrder(a, p.id, { title: "Extra" });
    await addChangeOrderLine(a, co.id, { proposedAction: "Add outlet" });
    const viewer: OrgContext = { ...a, role: "viewer" };
    await expect(markChangeOrderStatus(viewer, co.id, "acknowledged")).rejects.toThrow(/permission/i);
    await expect(markChangeOrderStatus(viewer, co.id, "declined")).rejects.toThrow(/permission/i);
    const [row] = await db.select().from(changeOrders).where(eq(changeOrders.id, co.id));
    expect(row.status).toBe("draft");
  });
});

describe("security: issued change-order lines are frozen in the scope service too", () => {
  it("blocks create/update/delete/duplicate/bulk on lines of a non-draft change order", async () => {
    const a = await makeTenant({ plan: "pro" });
    const p = await createProject(a, { name: "Job" });
    const co = await createChangeOrder(a, p.id, { title: "Extra" });
    const line = await addChangeOrderLine(a, co.id, { proposedAction: "Add outlet" });
    await markChangeOrderStatus(a, co.id, "issued");

    await expect(createManualScopeItem(a, p.id, { proposedAction: "Sneaky add", changeOrderId: co.id })).rejects.toThrow(/issued/i);
    await expect(updateScopeItem(a, line.id, { proposedAction: "Changed after issue" })).rejects.toThrow(/issued/i);
    await expect(deleteScopeItem(a, line.id)).rejects.toThrow(/issued/i);
    await expect(duplicateScopeItem(a, line.id)).rejects.toThrow(/issued/i);
    await expect(bulkUpdateScopeItems(a, p.id, [line.id], { priority: "high" })).rejects.toThrow(/issued/i);

    const lines = await db.select().from(scopeItems).where(eq(scopeItems.changeOrderId, co.id));
    expect(lines.map((l) => l.proposedAction)).toEqual(["Add outlet"]);

    // Base-scope items are unaffected.
    const base = await createManualScopeItem(a, p.id, { proposedAction: "Paint walls" });
    expect((await updateScopeItem(a, base.id, { proposedAction: "Paint all walls" })).proposedAction).toBe("Paint all walls");
  });

  it("plan gate: a plan without change orders cannot attach scope items to a change order", async () => {
    const a = await makeTenant({ plan: "pro" });
    const p = await createProject(a, { name: "Job" });
    const co = await createChangeOrder(a, p.id, { title: "Extra" });
    const downgraded: OrgContext = { ...a, plan: "free" };
    await expect(createManualScopeItem(downgraded, p.id, { proposedAction: "x", changeOrderId: co.id })).rejects.toThrow(/not included/i);
  });
});

describe("security: photo ↔ scope-item join table stays within project and org", () => {
  async function jpeg() {
    return sharp({ create: { width: 64, height: 48, channels: 3, background: { r: Math.floor(Math.random() * 255), g: 90, b: 30 } } }).jpeg().toBuffer();
  }
  it("rejects cross-project and cross-org links", async () => {
    const a = await makeTenant({ plan: "pro" });
    const b = await makeTenant({ plan: "pro" });
    const p1 = await createProject(a, { name: "One" });
    const p2 = await createProject(a, { name: "Two" });
    const pb = await createProject(b, { name: "Other org" });
    const item = await createManualScopeItem(a, p1.id, { proposedAction: "Fix" });
    const otherProjectPhoto = (await uploadPhoto(a, { projectId: p2.id }, { buffer: await jpeg() })).photo;
    const foreignPhoto = (await uploadPhoto(b, { projectId: pb.id }, { buffer: await jpeg() })).photo;
    await expect(linkPhotoToScopeItem(a, otherProjectPhoto.id, item.id)).rejects.toThrow(/same project/i);
    await expect(linkPhotoToScopeItem(a, foreignPhoto.id, item.id)).rejects.toThrow(/not found/i);
    await expect(linkPhotoToScopeItem(b, foreignPhoto.id, item.id)).rejects.toThrow(/not found/i);
    expect(await db.select().from(scopeItemPhotos).where(eq(scopeItemPhotos.scopeItemId, item.id))).toHaveLength(0);
  });
});

describe("security: client IP is not taken from the spoofable left of X-Forwarded-For", () => {
  it("uses the entry appended by the trusted proxy", () => {
    expect(ipFromHeaders(hdrs({ "x-forwarded-for": "1.1.1.1, 203.0.113.7" }), 1)).toBe("203.0.113.7");
    expect(ipFromHeaders(hdrs({ "x-forwarded-for": "6.6.6.6, 198.51.100.2, 10.0.0.1" }), 2)).toBe("198.51.100.2");
    expect(ipFromHeaders(hdrs({ "x-forwarded-for": "203.0.113.7" }), 3)).toBe("203.0.113.7");
    expect(ipFromHeaders(hdrs({ "x-real-ip": "203.0.113.9" }), 1)).toBe("203.0.113.9");
    expect(ipFromHeaders(hdrs({}), 1)).toBeNull();
    // rotating a fake left-most value does not change the identity used for rate limiting
    const a = ipFromHeaders(hdrs({ "x-forwarded-for": "9.9.9.1, 203.0.113.7" }), 1);
    const b = ipFromHeaders(hdrs({ "x-forwarded-for": "9.9.9.2, 203.0.113.7" }), 1);
    expect(a).toBe(b);
  });
});

describe("security: upload bodies are capped while streaming", () => {
  function streamingRequest(totalBytes: number, contentType = "application/octet-stream") {
    let sent = 0;
    const chunk = new Uint8Array(64 * 1024);
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        if (sent >= totalBytes) return c.close();
        sent += chunk.byteLength;
        c.enqueue(chunk);
      },
    });
    // No Content-Length: a chunked upload bypasses a header-only size check.
    return { req: new Request("http://x.test/u", { method: "POST", body, headers: { "content-type": contentType }, duplex: "half" } as RequestInit), sent: () => sent };
  }

  it("aborts a chunked body as soon as it exceeds the cap", async () => {
    const { req, sent } = streamingRequest(50 * 1024 * 1024);
    await expect(readBodyLimited(req, 256 * 1024, "too big")).rejects.toThrow(/too big/);
    expect(sent()).toBeLessThan(2 * 1024 * 1024);
  });

  it("rejects an over-large declared Content-Length without reading", async () => {
    const req = new Request("http://x.test/u", { method: "POST", body: "x", headers: { "content-length": String(10 * 1024 * 1024) } });
    await expect(readBodyLimited(req, 1024, "too big")).rejects.toThrow(/too big/);
  });

  it("still parses multipart bodies under the cap", async () => {
    const fd = new FormData();
    fd.set("projectId", "abc");
    fd.set("file", new Blob([new Uint8Array(1000)]), "a.jpg");
    const req = new Request("http://x.test/u", { method: "POST", body: fd });
    const parsed = await readFormDataLimited(req, 64 * 1024);
    expect(parsed.get("projectId")).toBe("abc");
    expect((parsed.get("file") as File).size).toBe(1000);
  });
});

describe("security: CSV formula injection", () => {
  it("neutralizes formula-leading cells, including a leading line break", () => {
    expect(csvCell("=HYPERLINK(\"http://evil\")")).toBe(`"'=HYPERLINK(""http://evil"")"`);
    expect(csvCell("+1+cmd")).toBe("'+1+cmd");
    expect(csvCell("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(csvCell("-2+3")).toBe("'-2+3");
    expect(csvCell("\n=1+1")).toMatch(/^"'\n=1\+1"$/);
    expect(csvCell("-12.5")).toBe("-12.5");
    expect(csvCell("Plain text")).toBe("Plain text");
  });
});
