import { describe, it, expect } from "vitest";
import { priceDocument, priceLine } from "@/lib/calc/pricing";
import { evaluateFormula, parseLengthToFeet, withWaste } from "@/lib/calc/measure";
import { formatMoney } from "@/lib/calc/decimal";

describe("pricing engine", () => {
  it("avoids float error (0.1 + 0.2 class bugs)", () => {
    const r = priceDocument([{ id: "a", quantity: "3", materialUnitCost: "0.10" }, { id: "b", quantity: "1", materialUnitCost: "0.20" }], { taxRatePct: 0 });
    expect(r.subtotal).toBe("0.50");
  });
  it("computes material + waste + labor + equipment + markup", () => {
    const l = priceLine({ id: "x", quantity: "120", unit: "sf", materialUnitCost: "2.35", wastePct: "10", laborUnitCost: "1.50", equipmentCost: "75", markupPct: "20" }, { taxRatePct: 0 });
    // material 120*2.35=282 +10% = 310.20 ; labor 180 ; equip 75 ; direct 565.20 ; markup 113.04 ; total 678.24
    expect(l.material).toBe("310.20");
    expect(l.labor).toBe("180.00");
    expect(l.direct).toBe("565.20");
    expect(l.markup).toBe("113.04");
    expect(l.total).toBe("678.24");
  });
  it("uses hours × rate when no labor unit cost", () => {
    expect(priceLine({ id: "x", quantity: "1", unit: "ea", laborHours: "2.5", laborRate: "65" }, { taxRatePct: 0 }).labor).toBe("162.50");
  });
  it("lump sum without quantity counts as 1", () => {
    expect(priceLine({ id: "x", quantity: null, unit: "ls", materialUnitCost: "400" }, { taxRatePct: 0 }).total).toBe("400.00");
  });
  it("warns on missing quantity", () => {
    const l = priceLine({ id: "x", quantity: null, unit: "sf", materialUnitCost: "4" }, { taxRatePct: 0 });
    expect(l.total).toBe("0.00");
    expect(l.warnings.length).toBe(1);
  });
  it("applies defaults, discount then tax on taxable lines only", () => {
    const r = priceDocument(
      [
        { id: "a", quantity: "10", materialUnitCost: "10" }, // 100 → +10% markup = 110
        { id: "b", quantity: "1", laborUnitCost: "90", taxable: false }, // 90 → 99
      ],
      { taxRatePct: "8.25", defaultMarkupPct: "10", discountType: "percent", discountValue: "10" },
    );
    expect(r.subtotal).toBe("209.00");
    expect(r.discount).toBe("20.90");
    expect(r.taxableBase).toBe("99.00"); // 110 × 0.9
    expect(r.tax).toBe("8.17"); // 8.1675 → 8.17
    expect(r.total).toBe("196.27");
  });
  it("amount discount cannot exceed subtotal", () => {
    const r = priceDocument([{ id: "a", quantity: "1", materialUnitCost: "50" }], { taxRatePct: 0, discountType: "amount", discountValue: "80" });
    expect(r.total).toBe("0.00");
  });
  it("rows always sum to subtotal", () => {
    const lines = Array.from({ length: 37 }, (_, i) => ({ id: String(i), quantity: "3", materialUnitCost: "0.333", markupPct: "17.5" }));
    const r = priceDocument(lines, { taxRatePct: 0 });
    const sum = r.lines.reduce((a, l) => a + Math.round(Number(l.total) * 100), 0);
    expect((sum / 100).toFixed(2)).toBe(r.subtotal);
  });
  it("rejects negative quantity", () => {
    expect(() => priceLine({ id: "x", quantity: "-1" }, { taxRatePct: 0 })).toThrow();
  });
  it("formats money", () => {
    expect(formatMoney("1234567.005")).toBe("$1,234,567.01");
  });
});

describe("measurement", () => {
  it("parses feet-inches", () => {
    expect(parseLengthToFeet(`12' 6"`)!.toString()).toBe("12.5");
    expect(parseLengthToFeet("150 in")!.toString()).toBe("12.5");
    expect(parseLengthToFeet("12 ft 6 in")!.toString()).toBe("12.5");
  });
  it("computes wall area less openings", () => {
    expect(evaluateFormula("wall_area", { length: "12", width: "10", height: "8", openings_sf: "21" }).value.toString()).toBe("331");
  });
  it("concrete slab cubic yards", () => {
    // 20×10×4in = 66.666.. cf = 2.4691 cy
    expect(evaluateFormula("slab_cy", { length: "20", width: "10", thickness_in: "4" }).value.toString()).toBe("2.4691");
  });
  it("waste and round up", () => {
    expect(withWaste("100", "10", "32").toString()).toBe("128");
  });
});
