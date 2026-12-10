import { describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { makeTenant } from "../helpers/ctx";
import { db } from "@/server/db";
import {
  auditEvents, changeOrders, contractBaselines, documentRevisions, documents, invoicePayments, invoices, measurements, memberships, organizations, photos, projects, recordings,
  scheduleEventAssignees, scheduleEvents, scopeItems, signatureRequests, transcripts, users,
} from "@/server/db/schema";
import type { OrgContext } from "@/server/context";
import type { Role } from "@/lib/contracts/domain";
import { changeOrderReport, crewReport, getReports, moneyReport, reportCsv, reportScope, salesReport } from "@/server/services/reports";
import { createProject } from "@/server/services/projects";
import { approveRevision } from "@/server/services/documents";
import { updateEstimate } from "@/server/services/estimates";
import { createEstimate, markEstimateSent, recordEstimateResponse } from "@/server/services/estimate-flow";

/** Fixed "now": Thursday Dec 10, 2026, 11:00 in Denver. */
const NOW = new Date("2026-12-10T18:00:00Z");
const TZ = "America/Denver";
const at = (iso: string) => new Date(iso);

async function joinAs(owner: OrgContext, role: Role, name: string = role): Promise<OrgContext> {
  const tag = randomUUID().slice(0, 8);
  const [u] = await db.insert(users).values({ email: `rep-${tag}@example.test`, name: `${name} ${tag}`, passwordHash: "x" }).returning();
  await db.insert(memberships).values({ orgId: owner.orgId, userId: u.id, role });
  return { orgId: owner.orgId, userId: u.id, role, plan: owner.plan };
}

async function org(plan: OrgContext["plan"] = "pro") {
  const ctx = await makeTenant({ plan });
  await db.update(organizations).set({ timeZone: TZ }).where(eq(organizations.id, ctx.orgId));
  return ctx;
}

async function project(ctx: OrgContext, name = "Job", mode = "quick_scope") {
  const [p] = await db.insert(projects).values({ orgId: ctx.orgId, name, mode, referenceNumber: `P-${randomUUID().slice(0, 8)}` }).returning();
  return p;
}

let docSeq = 0;
/** An estimate / SOW with one approved revision priced at `total`. */
async function proposal(
  ctx: OrgContext,
  projectId: string,
  o: { kind?: "estimate" | "scope_of_work"; approvedAt: string; sentAt?: string | null; total?: string | null; validDays?: number | null; response?: { kind: "accepted" | "declined"; at: string; revision?: "current" | "old" }; signedAt?: string; declinedSigAt?: string; createdBy?: string; title?: string },
) {
  const kind = o.kind ?? "estimate";
  const [d] = await db.insert(documents).values({ orgId: ctx.orgId, projectId, kind, number: `${kind === "estimate" ? "EST" : "SOW"}-${String(++docSeq).padStart(4, "0")}-${randomUUID().slice(0, 4)}`, title: o.title ?? "Proposal", sentAt: o.sentAt ? at(o.sentAt) : null, createdBy: o.createdBy ?? ctx.userId }).returning();
  const snap = (total: string | null) => ({ sections: total === null ? [] : [{ id: "pricing", title: "Pricing", blocks: [{ type: "pricing", pricing: { total, validDays: o.validDays ?? 30, currency: "USD" } }] }] });
  const total = o.total === undefined ? "1000.00" : o.total;
  let oldRevId: string | null = null;
  if (o.response?.revision === "old") {
    const [old] = await db.insert(documentRevisions).values({ orgId: ctx.orgId, documentId: d.id, revision: 1, revisionCode: "Rev 1", snapshot: snap(total), snapshotSha256: "x", status: "superseded", approvedAt: at(o.approvedAt) }).returning();
    oldRevId = old.id;
  }
  const [rev] = await db
    .insert(documentRevisions)
    .values({ orgId: ctx.orgId, documentId: d.id, revision: oldRevId ? 2 : 1, revisionCode: "Rev", snapshot: snap(total), snapshotSha256: "x", status: "approved", approvedAt: at(o.approvedAt), clientSignedAt: o.signedAt ? at(o.signedAt) : null })
    .returning();
  if (o.response) {
    await db.update(documents).set({ clientResponse: o.response.kind, clientResponseAt: at(o.response.at), clientResponseMethod: "email", clientResponseRevisionId: o.response.revision === "old" ? oldRevId : rev.id }).where(eq(documents.id, d.id));
  }
  if (o.signedAt || o.declinedSigAt) {
    await db.insert(signatureRequests).values({
      orgId: ctx.orgId, projectId, documentId: d.id, revisionId: rev.id, tokenHash: randomUUID(), signerName: "Client", status: o.signedAt ? "signed" : "declined",
      snapshotSha256: "x", createdAt: at(o.approvedAt), signedAt: o.signedAt ? at(o.signedAt) : null, declinedAt: o.declinedSigAt ? at(o.declinedSigAt) : null,
    } as typeof signatureRequests.$inferInsert);
  }
  return { doc: d, rev };
}

describe("sales: win rate, job value, pipeline", () => {
  it("counts proposals sent in the range with their status today; win rate ÷ decided and ÷ sent; avg job value incl. approved COs", async () => {
    const ctx = await org();
    const a = await project(ctx, "Accepted A");
    const b = await project(ctx, "Revised B");
    const c = await project(ctx, "Declined C");
    const d = await project(ctx, "Expired D");
    const e = await project(ctx, "Pending E");
    const f = await project(ctx, "Signed SOW F");
    // A: accepted estimate $1,000 + approved CO +$200 and credit −$50 → job value $1,150
    await proposal(ctx, a.id, { approvedAt: "2026-12-01T16:00:00Z", sentAt: "2026-12-01T17:00:00Z", total: "1000.00", response: { kind: "accepted", at: "2026-12-03T17:00:00Z" } });
    await db.insert(changeOrders).values([
      { orgId: ctx.orgId, projectId: a.id, number: 1, title: "Extra outlet", status: "approved", approvedTotal: "200.00", approvedAt: at("2026-12-05T17:00:00Z") },
      { orgId: ctx.orgId, projectId: a.id, number: 2, title: "Credit trim", status: "approved", approvedTotal: "-50.00", approvedAt: at("2026-12-06T17:00:00Z") },
    ]);
    // B: declined Rev 1, then Rev 2 approved (current) and accepted → ONE accepted proposal; job uses the SOW baseline $3,000
    const rb = await proposal(ctx, b.id, { approvedAt: "2026-12-02T16:00:00Z", sentAt: "2026-12-02T17:00:00Z", total: "2500.00", response: { kind: "declined", at: "2026-12-02T20:00:00Z", revision: "old" } });
    await db.update(documents).set({ clientResponse: "accepted", clientResponseAt: at("2026-12-04T17:00:00Z"), clientResponseRevisionId: rb.rev.id }).where(eq(documents.id, rb.doc.id));
    await db.insert(contractBaselines).values({ orgId: ctx.orgId, projectId: b.id, items: [], settings: {}, total: "3000.00", status: "active" });
    // C: declined
    await proposal(ctx, c.id, { approvedAt: "2026-12-02T16:00:00Z", sentAt: "2026-12-02T17:00:00Z", total: "700.00", response: { kind: "declined", at: "2026-12-04T17:00:00Z" } });
    // D: sent Nov 1, valid 7 days, never answered → expired (sent in November: not in December's cohort)
    await proposal(ctx, d.id, { approvedAt: "2026-11-01T16:00:00Z", sentAt: "2026-11-01T17:00:00Z", total: "400.00", validDays: 7 });
    // D2: sent Dec 1, valid 3 days → expired in December's cohort
    await proposal(ctx, d.id, { approvedAt: "2026-12-01T16:00:00Z", sentAt: "2026-12-01T17:00:00Z", total: "600.00", validDays: 3 });
    // E: pending (30 days valid) → pipeline
    await proposal(ctx, e.id, { approvedAt: "2026-12-08T16:00:00Z", sentAt: "2026-12-08T17:00:00Z", total: "900.00" });
    // E2: approved but never sent → draft-ready, not a proposal
    await proposal(ctx, e.id, { approvedAt: "2026-12-08T16:00:00Z", sentAt: null, total: "123.00" });
    // F: SOW e-signed (accepted by signature), no price → counted, no value
    await proposal(ctx, f.id, { kind: "scope_of_work", approvedAt: "2026-12-09T16:00:00Z", total: null, signedAt: "2026-12-09T20:00:00Z" });

    const s = await reportScope(ctx, { preset: "this_month" }, NOW);
    expect(s.range).toMatchObject({ from: "2026-12-01", to: "2026-12-10" });
    const r = (await salesReport(ctx, s, NOW))!;
    expect(r.summary).toMatchObject({ sent: 6, accepted: 3, declined: 1, expired: 1, pending: 1, unpriced: 1 });
    expect(r.summary.winRateDecided).toBe("60.0"); // 3 ÷ (3 + 1 + 1)
    expect(r.summary.winRateSent).toBe("50.0"); // 3 ÷ 6
    expect(r.summary.acceptedValue).toBe("3500.00"); // 1000 + 2500 (+ unpriced SOW)
    expect(r.pipeline).toEqual({ count: 1, value: "900.00" });
    // A: 1000 + 150 = 1150; B: baseline 3000; F: no contract value (unpriced SOW, no baseline) → left out
    expect(r.jobsWon).toBe(3);
    expect(r.jobsWithoutPrice).toBe(1);
    expect(r.avgJobValue).toBe("2075.00");
    // previous period (Nov 1–10): one expired proposal → decided win rate 0 %
    expect(r.prev).toMatchObject({ sent: 1, expired: 1, winRateDecided: "0.0" });
    expect(r.deltas.winRate).toEqual({ text: "+60 pts", direction: "up" });
    expect(r.trend.reduce((a, t) => a + t.sent, 0)).toBe(6);
  });

  it("zero decided → no win rate (not 0 %); empty org → zeros and no average", async () => {
    const ctx = await org();
    const p = await project(ctx);
    let r = (await salesReport(ctx, await reportScope(ctx, {}, NOW), NOW))!;
    expect(r.summary).toMatchObject({ sent: 0, winRateDecided: null, winRateSent: null });
    expect(r.avgJobValue).toBeNull();
    await proposal(ctx, p.id, { approvedAt: "2026-12-08T16:00:00Z", sentAt: "2026-12-08T17:00:00Z" });
    r = (await salesReport(ctx, await reportScope(ctx, {}, NOW), NOW))!;
    expect(r.summary).toMatchObject({ sent: 1, pending: 1, winRateDecided: null, winRateSent: "0.0" });
  });

  it("buckets by the org's time zone: 9 pm Nov 30 in Denver is November, not December", async () => {
    const ctx = await org();
    const p = await project(ctx);
    await proposal(ctx, p.id, { approvedAt: "2026-12-01T03:00:00Z", sentAt: "2026-12-01T04:00:00Z" }); // Nov 30, 21:00 MST
    await proposal(ctx, p.id, { approvedAt: "2026-12-01T07:00:00Z", sentAt: "2026-12-01T07:30:00Z" }); // Dec 1, 00:30 MST
    const dec = (await salesReport(ctx, await reportScope(ctx, { preset: "this_month" }, NOW), NOW))!;
    const nov = (await salesReport(ctx, await reportScope(ctx, { preset: "last_month" }, NOW), NOW))!;
    expect(dec.summary.sent).toBe(1);
    expect(nov.summary.sent).toBe(1);
  });

  it("reads real estimates made with the app's flow (pricing from the frozen snapshot)", async () => {
    const ctx = await org();
    const p = await createProject(ctx, { name: "Real flow" });
    await updateEstimate(ctx, p.id, { taxRatePct: "10", defaultMarkupPct: "0" });
    await db.insert(scopeItems).values({ orgId: ctx.orgId, projectId: p.id, quantityStatus: "confirmed", pricingEnabled: true, status: "proposed", trade: "drywall", proposedAction: "Patch", quantity: "10", unit: "sf", materialUnitCost: "10" });
    const { document, revision } = await createEstimate(ctx, p.id);
    await approveRevision(ctx, revision.id, { confirmWarnings: true });
    await markEstimateSent(ctx, document.id);
    await recordEstimateResponse(ctx, document.id, { response: "accepted", method: "email" });
    const r = (await salesReport(ctx, await reportScope(ctx, {}), new Date()))!;
    expect(r.summary).toMatchObject({ sent: 1, accepted: 1, acceptedValue: "110.00" });
    expect(r.avgJobValue).toBe("110.00");
  });
});

describe("change orders", () => {
  it("net = adds − credits from locked totals; pending/declined counted; % of the original contract", async () => {
    const ctx = await org();
    const a = await project(ctx, "Kitchen");
    const b = await project(ctx, "Bath");
    await db.insert(contractBaselines).values([
      { orgId: ctx.orgId, projectId: a.id, items: [], settings: {}, total: "10000.00", status: "active" },
      { orgId: ctx.orgId, projectId: b.id, items: [], settings: {}, total: "5000.00", status: "active" },
    ]);
    await db.insert(changeOrders).values([
      { orgId: ctx.orgId, projectId: a.id, number: 1, title: "Add island", status: "approved", approvedTotal: "1500.00", approvedAt: at("2026-12-02T17:00:00Z") },
      { orgId: ctx.orgId, projectId: a.id, number: 2, title: "Credit tile", status: "approved", approvedTotal: "-500.00", approvedAt: at("2026-12-03T17:00:00Z") },
      { orgId: ctx.orgId, projectId: b.id, number: 1, title: "Vanity upgrade", status: "approved", approvedTotal: "250.00", approvedAt: at("2026-12-04T17:00:00Z") },
      { orgId: ctx.orgId, projectId: b.id, number: 2, title: "Old approval", status: "approved", approvedTotal: "999.00", approvedAt: at("2026-11-04T17:00:00Z") },
      { orgId: ctx.orgId, projectId: b.id, number: 3, title: "Pending", status: "issued", sentAt: at("2026-12-05T17:00:00Z") },
      { orgId: ctx.orgId, projectId: b.id, number: 4, title: "Declined", status: "declined", declinedAt: at("2026-12-06T17:00:00Z") },
      { orgId: ctx.orgId, projectId: b.id, number: 5, title: "Draft", status: "draft" },
      { orgId: ctx.orgId, projectId: b.id, number: 6, title: "Void", status: "void", voidedAt: at("2026-12-06T17:00:00Z") },
    ]);
    const r = (await changeOrderReport(ctx, await reportScope(ctx, {}, NOW), NOW))!;
    expect(r.summary).toMatchObject({ approvedCount: 3, pendingCount: 1, declinedCount: 1, adds: "1750.00", credits: "-500.00", net: "1250.00" });
    expect(r.contractBase).toBe("15000.00");
    expect(r.pctOfContract).toBe("8.3"); // 1250 ÷ 15000
    expect(r.topProjects[0]).toMatchObject({ name: "Kitchen", count: 2, net: "1000.00", pct: "10.0" });
    expect(r.prevNet).toBe("999.00");
    expect(r.rows).toHaveLength(5);
  });
});

describe("money", () => {
  it("invoiced / collected by local date, outstanding + overdue, AR aging boundaries", async () => {
    const ctx = await org();
    const p = await project(ctx);
    const inv = async (n: string, issueDate: string, dueDate: string, total: string, balance: string, status = "sent") =>
      (await db.insert(invoices).values({ orgId: ctx.orgId, projectId: p.id, number: n, status, issueDate, dueDate, total, amountPaid: (Number(total) - Number(balance)).toFixed(2), balanceDue: balance }).returning())[0];
    // today (Denver) = 2026-12-10
    const i1 = await inv("INV-1", "2026-12-01", "2026-12-10", "100.00", "100.00"); // due today → current
    await inv("INV-2", "2026-11-01", "2026-12-09", "200.00", "200.00"); // 1 day late
    await inv("INV-3", "2026-10-01", "2026-11-10", "300.00", "300.00"); // 30 days
    await inv("INV-4", "2026-10-01", "2026-11-09", "400.00", "400.00"); // 31 days
    await inv("INV-5", "2026-08-01", "2026-09-11", "500.00", "500.00"); // 90 days
    await inv("INV-6", "2026-08-01", "2026-09-10", "600.00", "250.50", "partially_paid"); // 91 days
    await inv("INV-7", "2026-12-02", "2026-12-20", "50.00", "0.00", "paid");
    await inv("INV-8", "2026-12-03", "2026-12-20", "75.00", "75.00", "draft");
    await inv("INV-9", "2026-12-03", "2026-12-20", "80.00", "80.00", "void");
    await db.insert(invoicePayments).values([
      { orgId: ctx.orgId, invoiceId: i1.id, projectId: p.id, amount: "10.10", method: "check", receivedOn: "2026-12-01" },
      { orgId: ctx.orgId, invoiceId: i1.id, projectId: p.id, amount: "20.20", method: "check", receivedOn: "2026-11-10" }, // last day of the previous period (Nov 1–10)
      { orgId: ctx.orgId, invoiceId: i1.id, projectId: p.id, amount: "7.00", method: "check", receivedOn: "2026-11-11" }, // in neither
      { orgId: ctx.orgId, invoiceId: i1.id, projectId: p.id, amount: "5.00", method: "cash", receivedOn: "2026-12-05", status: "removed" },
    ]);
    const r = (await moneyReport(ctx, await reportScope(ctx, {}, NOW)))!;
    expect(r).toMatchObject({ invoiced: "150.00", invoicedCount: 2, collected: "10.10", collectedCount: 1, prevInvoiced: "200.00", prevCollected: "20.20" });
    expect(r.outstanding).toBe("1750.50");
    expect(r.openCount).toBe(6);
    expect(r.overdue).toBe("1650.50");
    expect(Object.fromEntries(r.aging.map((x) => [x.bucket, x.amount]))).toEqual({ current: "100.00", "1_30": "500.00", "31_60": "400.00", "61_90": "500.00", "90_plus": "250.50" });
    expect(r.trend.reduce((a, t) => a + Number(t.invoiced), 0)).toBe(150);
    expect(r.otherCurrencies).toEqual([]);
  });

  it("never adds up invoices in another currency: they're counted separately", async () => {
    const ctx = await org();
    const p = await project(ctx);
    const usd = (await db.insert(invoices).values({ orgId: ctx.orgId, projectId: p.id, number: "INV-1", status: "sent", issueDate: "2026-12-01", dueDate: "2026-12-20", total: "100.00", amountPaid: "0", balanceDue: "100.00" }).returning())[0];
    const eur = (await db.insert(invoices).values({ orgId: ctx.orgId, projectId: p.id, number: "INV-2", status: "partially_paid", currency: "EUR", issueDate: "2026-12-02", dueDate: "2026-12-20", total: "900.00", amountPaid: "400.00", balanceDue: "500.00" }).returning())[0];
    await db.insert(invoicePayments).values([
      { orgId: ctx.orgId, invoiceId: usd.id, projectId: p.id, amount: "10.00", method: "check", receivedOn: "2026-12-03" },
      { orgId: ctx.orgId, invoiceId: eur.id, projectId: p.id, amount: "400.00", method: "check", receivedOn: "2026-12-03" },
    ]);
    const r = (await moneyReport(ctx, await reportScope(ctx, {}, NOW)))!;
    expect(r).toMatchObject({ invoiced: "100.00", invoicedCount: 1, collected: "10.00", outstanding: "100.00", openCount: 1 });
    expect(r.otherCurrencies).toEqual([{ currency: "EUR", count: 1 }]);
  });
});

describe("crew activity", () => {
  it("counts captures, visits, hours and closed punch items per person", async () => {
    const ctx = await org();
    const tech = await joinAs(ctx, "field_tech", "Tech");
    const p = await project(ctx);
    const media = { orgId: ctx.orgId, projectId: p.id, mimeType: "image/jpeg", sizeBytes: 1, sha256: "x" };
    await db.insert(photos).values([
      { ...media, originalKey: "a", displayKey: "a", thumbKey: "a", createdBy: tech.userId, capturedAt: at("2026-12-02T17:00:00Z") },
      { ...media, originalKey: "b", displayKey: "b", thumbKey: "b", createdBy: tech.userId, capturedAt: at("2026-12-03T17:00:00Z") },
      { ...media, originalKey: "c", displayKey: "c", thumbKey: "c", createdBy: tech.userId, capturedAt: at("2026-11-03T17:00:00Z") }, // previous period
    ]);
    const [rec] = await db.insert(recordings).values({ orgId: ctx.orgId, projectId: p.id, storageKey: "r", mimeType: "audio/webm", sizeBytes: 1, sha256: "x", createdBy: tech.userId, recordedAt: at("2026-12-04T17:00:00Z") }).returning();
    await db.insert(transcripts).values([
      { orgId: ctx.orgId, projectId: p.id, recordingId: rec.id, provider: "browser_speech", originalText: "voice", createdBy: tech.userId, createdAt: at("2026-12-04T17:00:00Z") }, // voice transcript: not a typed note
      { orgId: ctx.orgId, projectId: p.id, provider: "manual", originalText: "typed", createdBy: ctx.userId, createdAt: at("2026-12-04T17:00:00Z") },
    ]);
    await db.insert(measurements).values({ orgId: ctx.orgId, projectId: p.id, label: "Wall", value: "10", unit: "lf", createdBy: tech.userId, createdAt: at("2026-12-05T17:00:00Z") });
    const ev = await db.insert(scheduleEvents).values([
      { orgId: ctx.orgId, projectId: p.id, title: "Visit 1", startsAt: at("2026-12-07T15:00:00Z"), endsAt: at("2026-12-07T17:30:00Z"), status: "completed" },
      { orgId: ctx.orgId, projectId: p.id, title: "Visit 2", startsAt: at("2026-12-08T15:00:00Z"), endsAt: at("2026-12-08T16:00:00Z") },
      { orgId: ctx.orgId, projectId: p.id, title: "Work day", startsAt: at("2026-12-09T07:00:00Z"), endsAt: at("2026-12-10T07:00:00Z"), allDay: true },
      { orgId: ctx.orgId, projectId: p.id, title: "Cancelled", startsAt: at("2026-12-09T15:00:00Z"), endsAt: at("2026-12-09T16:00:00Z"), status: "cancelled" },
    ]).returning();
    await db.insert(scheduleEventAssignees).values(ev.map((e) => ({ orgId: ctx.orgId, eventId: e.id, userId: tech.userId })));
    const punch = (action: string, id: string, from: string) => ({ orgId: ctx.orgId, userId: tech.userId, projectId: p.id, action, entityType: "punch_item", entityId: id, metadata: { from }, createdAt: at("2026-12-08T17:00:00Z") });
    await db.insert(auditEvents).values([punch("punch_item.done", "p1", "open"), punch("punch_item.done", "p1", "open"), punch("punch_item.verified", "p2", "in_progress"), punch("punch_item.verified", "p3", "done")]);

    const s = await reportScope(ctx, {}, NOW);
    const r = await crewReport(ctx, s);
    const t = r.rows.find((x) => x.userId === tech.userId)!;
    expect(t).toMatchObject({ photos: 2, voiceNotes: 1, notes: 0, measurements: 1, visitsScheduled: 3, visitsCompleted: 1, hours: "3.5", allDayVisits: 1, punchClosed: 2 });
    expect(r.rows.find((x) => x.userId === ctx.userId)).toMatchObject({ notes: 1, photos: 0 });
    expect(r.rows[0].userId).toBe(tech.userId); // most active first
    expect(r.prevCaptures).toBe(1);
    expect(r.totals.photos).toBe(2);
    // filtered to one member
    const only = await crewReport(ctx, await reportScope(ctx, { member: ctx.userId }, NOW));
    expect(only.rows.map((x) => x.userId)).toEqual([ctx.userId]);
  });
});

describe("access, plans, tenancy, CSV", () => {
  it("field techs can't open reports; viewers can; Free/Solo get a plan error", async () => {
    const ctx = await org();
    const tech = await joinAs(ctx, "field_tech");
    const viewer = await joinAs(ctx, "viewer");
    const estimator = await joinAs(ctx, "member");
    await expect(reportScope(tech, {}, NOW)).rejects.toMatchObject({ code: "forbidden" });
    await expect(reportCsv(tech, "crew", {}, NOW)).rejects.toMatchObject({ code: "forbidden" });
    for (const c of [viewer, estimator]) {
      const r = await getReports(c, {}, NOW);
      expect(r.sales).not.toBeNull();
      expect(r.money).not.toBeNull();
    }
    for (const plan of ["free", "solo"] as const) {
      const low = await org(plan);
      await expect(reportScope(low, {}, NOW)).rejects.toMatchObject({ code: "limit" });
    }
  });

  it("another org's data never shows; a foreign member id is ignored", async () => {
    const mine = await org();
    const other = await org();
    const op = await project(other, "Other org job");
    await proposal(other, op.id, { approvedAt: "2026-12-02T16:00:00Z", sentAt: "2026-12-02T17:00:00Z", response: { kind: "accepted", at: "2026-12-03T17:00:00Z" } });
    await db.insert(invoices).values({ orgId: other.orgId, projectId: op.id, number: "INV-X", status: "sent", issueDate: "2026-12-02", dueDate: "2026-12-03", total: "999.00", balanceDue: "999.00" });
    await db.insert(changeOrders).values({ orgId: other.orgId, projectId: op.id, number: 1, title: "X", status: "approved", approvedTotal: "50.00", approvedAt: at("2026-12-02T17:00:00Z") });
    const r = await getReports(mine, { member: other.userId }, NOW);
    expect(r.scope.member).toBeNull();
    expect(r.sales!.summary.sent).toBe(0);
    expect(r.money!).toMatchObject({ invoiced: "0.00", outstanding: "0.00" });
    expect(r.changeOrders!.summary.approvedCount).toBe(0);
    expect(r.crew.rows.map((x) => x.userId)).toEqual([mine.userId]);
    const theirs = await getReports(other, {}, NOW);
    expect(theirs.sales!.summary.sent).toBe(1);
  });

  it("CSV export escapes formula injection and quotes; unknown sections are rejected; audited", async () => {
    const ctx = await org();
    const p = await project(ctx, '=HYPERLINK("http://x","click")');
    await proposal(ctx, p.id, { approvedAt: "2026-12-02T16:00:00Z", sentAt: "2026-12-02T17:00:00Z", title: "+cmd, \"quoted\"" });
    const { csv, filename } = await reportCsv(ctx, "sales", {}, NOW);
    expect(filename).toBe("sales-2026-12-01_to_2026-12-10.csv");
    expect(csv.startsWith("﻿Number,Type,Title,Project")).toBe(true);
    expect(csv).toContain(`"'+cmd, ""quoted"""`);
    expect(csv).toContain(`"'=HYPERLINK(""http://x"",""click"")"`);
    expect(csv).toContain(",Pending,,1000.00");
    for (const section of ["change-orders", "money", "crew"]) expect((await reportCsv(ctx, section, {}, NOW)).csv.length).toBeGreaterThan(10);
    await expect(reportCsv(ctx, "secrets", {}, NOW)).rejects.toMatchObject({ code: "invalid" });
    const logged = await db.select().from(auditEvents).where(eq(auditEvents.orgId, ctx.orgId));
    expect(logged.filter((a) => a.action === "report.export")).toHaveLength(4);
  });

  it("project-type filter narrows every section", async () => {
    const ctx = await org();
    const walk = await project(ctx, "Walk", "walkthrough");
    const quick = await project(ctx, "Quick", "quick_scope");
    await proposal(ctx, walk.id, { approvedAt: "2026-12-02T16:00:00Z", sentAt: "2026-12-02T17:00:00Z" });
    await proposal(ctx, quick.id, { approvedAt: "2026-12-02T16:00:00Z", sentAt: "2026-12-02T17:00:00Z" });
    await db.insert(invoices).values({ orgId: ctx.orgId, projectId: quick.id, number: "INV-Q", status: "sent", issueDate: "2026-12-02", dueDate: "2026-12-30", total: "10.00", balanceDue: "10.00" });
    const r = await getReports(ctx, { type: "walkthrough" }, NOW);
    expect(r.scope.projectType).toBe("walkthrough");
    expect(r.sales!.summary.sent).toBe(1);
    expect(r.money!.invoiced).toBe("0.00");
    expect((await getReports(ctx, { type: "bogus" }, NOW)).scope.projectType).toBeNull();
  });
});
