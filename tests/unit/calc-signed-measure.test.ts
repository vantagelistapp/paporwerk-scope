import { describe, it, expect } from "vitest";
import { priceDocument } from "@/lib/calc/pricing";
import { priceSignedDocument, negatePricedLine } from "@/lib/calc/signed";
import { checkDecimal, normalizeDecimalInput, PERCENT_RULE, MARKUP_RULE, MONEY_RULE } from "@/lib/calc/validate";
import { applyWasteAndRounding, describeMeasurementApplication, isFormulaId, inputLabel } from "@/lib/calc/measure-apply";

describe("signed (change order) pricing", () => {
  const s = { taxRatePct: "10", defaultMarkupPct: "0" };
  it("is identical to priceDocument without credits", () => {
    const lines = [{ id: "a", quantity: "2", materialUnitCost: "10" }, { id: "b", quantity: "1", laborUnitCost: "5", taxable: false }];
    const a = priceDocument(lines, s);
    const b = priceSignedDocument(lines, s);
    expect(b.total).toBe(a.total);
    expect(b.lines).toEqual(a.lines);
    expect(b.hasCredits).toBe(false);
    expect(b.creditsSubtotal).toBe("0.00");
  });
  it("subtracts credit lines including their tax", () => {
    const r = priceSignedDocument(
      [
        { id: "add", quantity: "10", materialUnitCost: "20" }, // 200, tax 20
        { id: "cr", quantity: "5", materialUnitCost: "10", isCredit: true }, // 50, tax 5
      ],
      s,
    );
    expect(r.addsSubtotal).toBe("200.00");
    expect(r.creditsSubtotal).toBe("50.00");
    expect(r.creditsTotal).toBe("55.00");
    expect(r.subtotal).toBe("150.00");
    expect(r.tax).toBe("15.00");
    expect(r.total).toBe("165.00");
    expect(r.lines.map((l) => l.total)).toEqual(["200.00", "-50.00"]);
    expect(r.materialTotal).toBe("150.00");
  });
  it("can produce a net credit and never applies discount to credits", () => {
    const r = priceSignedDocument(
      [
        { id: "add", quantity: "1", materialUnitCost: "100" },
        { id: "cr", quantity: "1", materialUnitCost: "300", isCredit: true },
      ],
      { taxRatePct: 0, discountType: "percent", discountValue: "10" },
    );
    expect(r.discount).toBe("10.00");
    expect(r.total).toBe("-210.00"); // 100 − 10 − 300
    expect(r.subtotal).toBe("-200.00");
  });
  it("rows add up to the signed subtotal", () => {
    const lines = Array.from({ length: 9 }, (_, i) => ({ id: String(i), quantity: "3", materialUnitCost: "0.333", markupPct: "17.5", isCredit: i % 3 === 0 }));
    const r = priceSignedDocument(lines, { taxRatePct: 0 });
    const sum = r.lines.reduce((a, l) => a + Math.round(Number(l.total) * 100), 0);
    expect((sum / 100).toFixed(2)).toBe(r.subtotal);
  });
  it("negates a priced line without touching quantity", () => {
    const n = negatePricedLine({ id: "x", quantity: "2", material: "1.00", waste: "0.00", labor: "2.00", equipment: "0.00", direct: "3.00", markup: "0.00", total: "3.00", unitPrice: "1.50", warnings: [] });
    expect(n.total).toBe("-3.00");
    expect(n.waste).toBe("0.00");
    expect(n.quantity).toBe("2");
    expect(n.unitPrice).toBe("-1.50");
  });
});

describe("decimal validation", () => {
  it("accepts valid percentages and rejects out-of-range", () => {
    expect(checkDecimal("8.25", PERCENT_RULE)).toBeNull();
    expect(checkDecimal("100", PERCENT_RULE)).toBeNull();
    expect(checkDecimal("100.01", PERCENT_RULE)).toMatch(/at most 100/);
    expect(checkDecimal("-1", PERCENT_RULE)).toMatch(/negative/);
    expect(checkDecimal("250", MARKUP_RULE)).toBeNull();
    expect(checkDecimal("500.5", MARKUP_RULE)).toMatch(/at most 500/);
  });
  it("limits decimal places and rejects junk", () => {
    expect(checkDecimal("1.23456", MONEY_RULE)).toMatch(/4 decimal/);
    expect(checkDecimal("1.2345", MONEY_RULE)).toBeNull();
    expect(checkDecimal("abc", MONEY_RULE)).toMatch(/number/);
    expect(checkDecimal("", MONEY_RULE)).toBeNull();
  });
  it("normalises typed money", () => {
    expect(normalizeDecimalInput(" $1,250.50 ")).toBe("1250.50");
    expect(normalizeDecimalInput("12%")).toBe("12");
    expect(normalizeDecimalInput(".5")).toBe("0.5");
  });
});

describe("measurement application", () => {
  it("applies waste and rounding", () => {
    expect(applyWasteAndRounding("125", { wastePct: "10" }).toString()).toBe("137.5");
    expect(applyWasteAndRounding("125", { wastePct: "10", roundUpTo: "32" }).toString()).toBe("160");
    expect(applyWasteAndRounding("125", {}).toString()).toBe("125");
    expect(applyWasteAndRounding("125", { wastePct: "", roundUpTo: "0" }).toString()).toBe("125");
  });
  it("describes formula, raw inputs and waste", () => {
    const n = describeMeasurementApplication({ formula: "rect_area", inputs: { length: `12'6"`, width: "10" }, value: "125", unit: "sf", wastePct: "10", roundUpTo: "32", result: "160" });
    expect(n).toContain("Area (L × W)");
    expect(n).toContain(`Length 12'6"`);
    expect(n).toContain("125 SF");
    expect(n).toContain("10% waste");
    expect(n).toContain("160 SF");
  });
  it("describes a direct value", () => {
    expect(describeMeasurementApplication({ label: "Fence run", value: "48", unit: "lf", result: "48", status: "approximate" })).toBe("Measured (approximate): Fence run → 48 LF.");
  });
  it("recognises formula ids", () => {
    expect(isFormulaId("wall_area")).toBe(true);
    expect(isFormulaId("toString")).toBe(false);
    expect(inputLabel("openings_sf")).toBe("Openings (SF)");
  });
});
