import { describe, expect, it } from "vitest";
import { bucketLabel, bucketsFor, formatRange, resolveRange, shiftMonthsClamped } from "@/lib/reports/range";
import {
  agingBucket, average, compareValues, deriveProposal, inRange, jobValue, pipeline, ratioPct, summarizeChangeOrders, summarizeSales, type ProposalRaw,
} from "@/lib/reports/metrics";
import { roleCan } from "@/lib/permissions";
import { PLANS } from "@/lib/plans";

describe("date ranges (org-local days) and previous equivalent periods", () => {
  const today = "2026-12-10";
  it("presets", () => {
    expect(resolveRange({ preset: "this_month" }, today)).toMatchObject({ from: "2026-12-01", to: "2026-12-10", prevFrom: "2026-11-01", prevTo: "2026-11-10", days: 10, granularity: "week" });
    expect(resolveRange({ preset: "last_month" }, today)).toMatchObject({ from: "2026-11-01", to: "2026-11-30", prevFrom: "2026-10-01", prevTo: "2026-10-31" });
    expect(resolveRange({ preset: "this_quarter" }, today)).toMatchObject({ from: "2026-10-01", to: "2026-12-10", prevFrom: "2026-07-01", prevTo: "2026-09-09", days: 71 });
    expect(resolveRange({ preset: "ytd" }, today)).toMatchObject({ from: "2026-01-01", to: "2026-12-10", prevFrom: "2025-01-01", prevTo: "2025-12-10", granularity: "month" });
    expect(resolveRange({ preset: "last_12_months" }, today)).toMatchObject({ from: "2026-01-01", to: "2026-12-10", prevFrom: "2025-01-01", prevTo: "2025-12-31" });
    expect(resolveRange({ preset: "nonsense" }, today).preset).toBe("this_month");
  });
  it("clamps month ends and leap days", () => {
    expect(resolveRange({ preset: "this_month" }, "2026-03-31")).toMatchObject({ prevFrom: "2026-02-01", prevTo: "2026-02-28" });
    expect(resolveRange({ preset: "ytd" }, "2028-02-29")).toMatchObject({ prevTo: "2027-02-28" });
    expect(shiftMonthsClamped("2026-05-31", -1)).toBe("2026-04-30");
  });
  it("custom ranges are ordered, never in the future, capped, and compared to the same number of days before", () => {
    expect(resolveRange({ preset: "custom", from: "2026-12-05", to: "2026-11-26" }, today)).toMatchObject({ from: "2026-11-26", to: "2026-12-05", prevFrom: "2026-11-16", prevTo: "2026-11-25", days: 10 });
    expect(resolveRange({ preset: "custom", from: "2026-12-01", to: "2027-05-01" }, today)).toMatchObject({ to: "2026-12-10" });
    expect(resolveRange({ preset: "custom", from: "2000-01-01", to: "2026-12-10" }, today).days).toBe(3 * 366);
    expect(resolveRange({ preset: "custom", from: "bad", to: "2026-12-01" }, today).preset).toBe("this_month");
  });
  it("buckets: Sunday weeks for short ranges, months for long ones", () => {
    expect(bucketsFor(resolveRange({ preset: "this_month" }, today))).toEqual(["2026-11-29", "2026-12-06"]);
    expect(bucketsFor(resolveRange({ preset: "last_12_months" }, today))).toHaveLength(12);
    expect(bucketLabel("2026-01-01", "month", true)).toBe("Jan '26");
    expect(bucketLabel("2026-11-29", "week")).toBe("Nov 29");
    expect(formatRange("2026-12-01", "2026-12-10")).toBe("Dec 1 – 10, 2026");
    expect(formatRange("2025-12-11", "2026-12-10")).toBe("Dec 11, 2025 – Dec 10, 2026");
  });
});

const raw = (o: Partial<ProposalRaw>): ProposalRaw => ({
  id: "d", kind: "estimate", number: "EST-1", title: "T", projectId: "p", projectName: "P", createdBy: null, sentAt: null, clientResponse: null, clientResponseAt: null,
  clientResponseRevisionId: null, clientResponseMethod: null, approvedId: "rev2", approvedAt: new Date("2026-10-01T12:00:00Z"), clientSignedAt: null, total: "100.00", validDays: 30,
  firstSigAt: null, declinedSig: null, firstShareAt: null, ...o,
});
const NOW = new Date("2026-12-10T12:00:00Z");

describe("proposal status (same rules as the estimate screens)", () => {
  it("declined Rev 1 then accepted Rev 2 → accepted; an answer for an old revision doesn't count", () => {
    const sent = { sentAt: new Date("2026-12-02T12:00:00Z") };
    expect(deriveProposal(raw({ ...sent, clientResponse: "accepted", clientResponseRevisionId: "rev2", clientResponseAt: new Date("2026-12-03T12:00:00Z") }), NOW).status).toBe("accepted");
    expect(deriveProposal(raw({ ...sent, clientResponse: "declined", clientResponseRevisionId: "rev1" }), NOW).status).toBe("sent");
  });
  it("expired after validity, not before; never-sent is draft; unapproved is draft", () => {
    const p = raw({ sentAt: new Date("2026-11-01T12:00:00Z"), validDays: 7 });
    expect(deriveProposal(p, NOW).status).toBe("expired");
    expect(deriveProposal(p, new Date("2026-11-07T12:00:00Z")).status).toBe("sent");
    expect(deriveProposal(raw({}), NOW).status).toBe("draft");
    expect(deriveProposal(raw({ approvedId: null }), NOW).status).toBe("draft");
  });
  it("Scopes of Work: issued by share link, accepted by e-signature, declined by a declined signature, never expire", () => {
    const sow = raw({ kind: "scope_of_work", firstShareAt: new Date("2026-01-02T12:00:00Z"), validDays: 7 });
    expect(deriveProposal(sow, NOW).status).toBe("sent");
    expect(deriveProposal({ ...sow, clientSignedAt: new Date("2026-01-05T12:00:00Z") }, NOW).status).toBe("accepted");
    expect(deriveProposal({ ...sow, declinedSig: { issuedAt: new Date("2026-01-02T12:00:00Z"), respondedAt: new Date("2026-01-03T12:00:00Z") } }, NOW).status).toBe("declined");
    // SOWs have no "Mark as sent": documents.sent_at is ignored for them
    expect(deriveProposal(raw({ kind: "scope_of_work", sentAt: new Date("2026-12-02T12:00:00Z") }), NOW).status).toBe("draft");
  });
  it("month membership uses the org time zone", () => {
    const p = deriveProposal(raw({ sentAt: new Date("2026-12-01T04:00:00Z") }), NOW); // Nov 30, 21:00 in Denver
    expect(inRange(p, "2026-12-01", "2026-12-31", "America/Denver")).toBe(false);
    expect(inRange(p, "2026-11-01", "2026-11-30", "America/Denver")).toBe(true);
    expect(inRange(p, "2026-12-01", "2026-12-31", "America/New_York")).toBe(false);
    expect(inRange(p, "2026-12-01", "2026-12-31", "UTC")).toBe(true);
  });
});

describe("metric formulas", () => {
  it("win rate: ÷ decided (accepted + declined + expired) and ÷ sent; zero decided → null", () => {
    const mk = (status: string, total: string | null = "100.00") => ({ id: status, kind: "estimate" as const, number: "", title: "", projectId: "p", projectName: "", createdBy: null, status: status as never, issuedAt: NOW, respondedAt: null, total });
    expect(summarizeSales([mk("sent"), mk("sent")])).toMatchObject({ sent: 2, pending: 2, winRateDecided: null, winRateSent: "0.0" });
    expect(summarizeSales([])).toMatchObject({ winRateDecided: null, winRateSent: null, sentValue: "0.00" });
    const s = summarizeSales([mk("accepted", "1000.10"), mk("accepted", null), mk("declined"), mk("expired"), mk("sent", "0.20")]);
    expect(s).toMatchObject({ accepted: 2, winRateDecided: "50.0", winRateSent: "40.0", acceptedValue: "1000.10", sentValue: "1200.30", unpriced: 1 });
    expect(pipeline([mk("sent", "0.10"), mk("sent", "0.20"), mk("expired")])).toEqual({ count: 2, value: "0.30" });
  });
  it("ratios, deltas, job value and averages are decimal (no float drift)", () => {
    expect(ratioPct(1, 3)).toBe("33.3");
    expect(ratioPct(2, 3)).toBe("66.7");
    expect(ratioPct(5, 0)).toBeNull();
    expect(compareValues("150", "100")).toEqual({ text: "+50%", direction: "up" });
    expect(compareValues("0", "0")).toBeNull();
    expect(compareValues("100", "100")).toEqual({ text: "±0%", direction: "flat" });
    expect(compareValues("5", "0")).toEqual({ text: "New", direction: "up" });
    expect(compareValues("40.0", "52.5", "pts")).toEqual({ text: "−12.5 pts", direction: "down" });
    expect(compareValues(null, "1")).toBeNull();
    expect(jobValue("1000.10", "-0.20")).toBe("999.90");
    expect(jobValue(null, "5")).toBeNull();
    expect(average(["0.10", "0.20"])).toBe("0.15");
    expect(average(["1", "1", "1.01"])).toBe("1.00");
  });
  it("change orders: net = adds + credits from locked totals", () => {
    const s = summarizeChangeOrders([
      { status: "approved", total: "1000.00" },
      { status: "approved", total: "-250.50" },
      { status: "approved", total: "0.00" },
      { status: "issued", total: "300.00" },
      { status: "acknowledged", total: "-20.00" },
      { status: "declined", total: "75.00" },
    ]);
    expect(s).toEqual({ approvedCount: 3, pendingCount: 2, declinedCount: 1, adds: "1000.00", credits: "-250.50", net: "749.50", pendingValue: "280.00", declinedValue: "75.00" });
  });
  it("AR aging boundaries (days past due on the org-local today)", () => {
    const t = "2026-12-10";
    expect(agingBucket("2026-12-11", t)).toBe("current");
    expect(agingBucket("2026-12-10", t)).toBe("current");
    expect(agingBucket("2026-12-09", t)).toBe("1_30");
    expect(agingBucket("2026-11-10", t)).toBe("1_30"); // 30
    expect(agingBucket("2026-11-09", t)).toBe("31_60"); // 31
    expect(agingBucket("2026-10-11", t)).toBe("31_60"); // 60
    expect(agingBucket("2026-10-10", t)).toBe("61_90"); // 61
    expect(agingBucket("2026-09-11", t)).toBe("61_90"); // 90
    expect(agingBucket("2026-09-10", t)).toBe("90_plus"); // 91
  });
});

describe("permission + plan", () => {
  it("reports.view: office roles incl. viewer; never field techs; Pro and Business only", () => {
    for (const r of ["owner", "admin", "member", "viewer"]) expect(roleCan(r, "reports.view")).toBe(true);
    expect(roleCan("field_tech", "reports.view")).toBe(false);
    expect([PLANS.free, PLANS.solo, PLANS.pro, PLANS.business].map((p) => p.features.reports)).toEqual([false, false, true, true]);
  });
});
