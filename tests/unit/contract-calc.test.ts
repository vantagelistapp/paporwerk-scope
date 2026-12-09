import { describe, it, expect } from "vitest";
import { baselineLineInput, csvCell, formatCoNumber, modifiedQuantity, priceChangeOrder, quantityDelta, signedMoney, summarizeContract, type BaselineItem } from "@/lib/calc/contract";
import { formatMoney } from "@/lib/calc/decimal";

const item = (over: Partial<BaselineItem> = {}): BaselineItem => ({
  id: "b1", ref: "1.1", proposedAction: "Patch drywall", location: null, areaId: null, trade: "drywall", category: null, quantity: "40", unit: "sf",
  pricingEnabled: true, materialUnitCost: "2", laborUnitCost: "3", laborHours: null, laborRate: null, equipmentCost: null, wastePct: null, markupPct: null,
  taxable: true, lineTotal: "200.00", ...over,
});

describe("contract summary", () => {
  it("revised total counts only approved change orders; pending is separate", () => {
    const s = summarizeContract("1000.00", [
      { status: "approved", total: "250.00", scheduleImpactDays: 2 },
      { status: "approved", total: "-100.10", scheduleImpactDays: -1 },
      { status: "issued", total: "75.00", scheduleImpactDays: 3 },
      { status: "acknowledged", total: "25.00" },
      { status: "draft", total: "999.00" },
      { status: "declined", total: "500.00" },
      { status: "void", total: "300.00" },
    ]);
    expect(s.original).toBe("1000.00");
    expect(s.approvedAdds).toBe("250.00");
    expect(s.approvedCredits).toBe("-100.10");
    expect(s.approvedNet).toBe("149.90");
    expect(s.revised).toBe("1149.90");
    expect(s.pending).toBe("100.00");
    expect(s.revisedWithPending).toBe("1249.90");
    expect([s.approvedCount, s.pendingCount, s.draftCount, s.declinedCount, s.voidCount]).toEqual([2, 2, 1, 1, 1]);
    expect(s.approvedScheduleDays).toBe(1);
    expect(s.pendingScheduleDays).toBe(3);
  });

  it("is decimal-safe (no float drift) and rounds each CO to cents half-up", () => {
    const cos = Array.from({ length: 10 }, () => ({ status: "approved", total: "0.1" }));
    expect(summarizeContract("0.2", cos).revised).toBe("1.20");
    expect(summarizeContract("0", [{ status: "approved", total: "0.005" }]).approvedNet).toBe("0.01");
    expect(summarizeContract(null, []).revised).toBe("0.00");
  });
});

describe("quantity deltas", () => {
  it("adds are positive, reductions are credits with |delta| quantity", () => {
    expect(quantityDelta("40", "50")).toEqual({ delta: "10", quantity: "10", isCredit: false, zero: false });
    expect(quantityDelta("40", "32.5")).toEqual({ delta: "-7.5", quantity: "7.5", isCredit: true, zero: false });
    expect(quantityDelta("3", "3.0000").zero).toBe(true);
    expect(() => quantityDelta("3", "-1")).toThrow();
    expect(modifiedQuantity("40", "7.5", true)).toBe("32.5");
    expect(modifiedQuantity("40", "10", false)).toBe("50");
  });
});

describe("change-order pricing (same engine as estimates)", () => {
  it("prices deltas with baseline unit costs, markup and tax; credits negative", () => {
    const settings = { taxRatePct: "10", defaultMarkupPct: "20", defaultWastePct: "0" };
    const r = priceChangeOrder(
      [
        baselineLineInput("more", item(), "10", false), // 10 sf × $5 = 50 + 20% = 60
        baselineLineInput("less", item({ id: "b2", unit: "ea", materialUnitCost: null, laborUnitCost: "50" }), "3", true), // 150 + 20% = 180 credit
        { id: "new", quantity: "1", unit: "ea", laborUnitCost: "200", markupPct: "0" }, // 200, own markup 0
      ],
      settings,
    );
    expect(r.deltas).toEqual({ more: "60.00", less: "-180.00", new: "200.00" });
    expect(r.subtotal).toBe("80.00");
    expect(r.tax).toBe("8.00");
    expect(r.total).toBe("88.00");
    expect(r.creditsTotal).toBe("198.00");
  });

  it("rounds per line to cents so rows add up", () => {
    const r = priceChangeOrder([{ id: "a", quantity: "3", unit: "ea", materialUnitCost: "0.333" }, { id: "b", quantity: "1", unit: "ea", materialUnitCost: "0.335", isCredit: true }], { taxRatePct: "0" });
    expect(r.deltas).toEqual({ a: "1.00", b: "-0.34" });
    expect(r.total).toBe("0.66");
  });

  it("lump-sum removal with no quantity credits one unit", () => {
    const r = priceChangeOrder([baselineLineInput("ls", item({ unit: "ls", quantity: null, materialUnitCost: "500", laborUnitCost: null }), null, true)], { taxRatePct: "0" });
    expect(r.total).toBe("-500.00");
  });
});

describe("formatting", () => {
  it("numbers, signed money and CSV cells", () => {
    expect(formatCoNumber(1)).toBe("CO-001");
    expect(formatCoNumber(42)).toBe("CO-042");
    expect(formatCoNumber(1234)).toBe("CO-1234");
    expect(signedMoney("12.5", formatMoney)).toBe("+$12.50");
    expect(signedMoney("-1200", formatMoney)).toBe("−$1,200.00");
    expect(signedMoney("0", formatMoney)).toBe("$0.00");
    expect(csvCell('Say "hi", ok')).toBe('"Say ""hi"", ok"');
    expect(csvCell("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
    expect(csvCell("-150.00")).toBe("-150.00");
    expect(csvCell(null)).toBe("");
  });
});
