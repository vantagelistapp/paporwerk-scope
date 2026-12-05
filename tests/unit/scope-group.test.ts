import { describe, it, expect } from "vitest";
import { groupScopeItems, UNASSIGNED_LOCATION_LABEL } from "@/lib/scope/group";
import { asFlags, flagsAfterConfirm, resolveFlagsForPatch } from "@/lib/scope/review";

const areas = [
  { id: "a2", name: "Kitchen", sortOrder: 2 },
  { id: "a1", name: "Master bathroom", sortOrder: 1 },
];
const mk = (id: string, p: Partial<{ areaId: string | null; locationLabel: string | null; trade: string; sequence: number; sortOrder: number }> = {}) => ({
  id, areaId: null, locationLabel: null, trade: "general", sequence: 0, sortOrder: 0, ...p,
});

describe("groupScopeItems", () => {
  const items = [
    mk("i1", { areaId: "a2", trade: "plumbing", sortOrder: 3 }),
    mk("i2", { areaId: "a1", trade: "painting", sortOrder: 2, sequence: 5 }),
    mk("i3", { locationLabel: "Back porch", trade: "decking", sortOrder: 1 }),
    mk("i4", { trade: "demolition", sortOrder: 0, sequence: 1 }),
    mk("i5", { areaId: "a1", trade: "drywall", sortOrder: 1, sequence: 9 }),
    mk("i6", { areaId: "gone", locationLabel: null, trade: "painting", sortOrder: 4 }),
  ];
  it("by area: area sortOrder, then spoken-only labels, then unassigned", () => {
    const g = groupScopeItems(items, "area", areas);
    expect(g.map((x) => x.label)).toEqual(["Master bathroom", "Kitchen", "Back porch", UNASSIGNED_LOCATION_LABEL]);
    expect(g[0].items.map((i) => i.id)).toEqual(["i5", "i2"]);
    expect(g[3].items.map((i) => i.id)).toEqual(["i4", "i6"]);
  });
  it("by trade: alphabetical by label", () => {
    const g = groupScopeItems(items, "trade", areas);
    const labels = g.map((x) => x.label);
    expect(labels).toEqual([...labels].sort((a, b) => a.localeCompare(b)));
    expect(g.find((x) => x.key === "trade:painting")?.items.map((i) => i.id)).toEqual(["i2", "i6"]);
  });
  it("by sequence: typical work order (demolition first, painting late)", () => {
    const g = groupScopeItems(items, "sequence", areas);
    const keys = g.map((x) => x.key);
    expect(keys[0]).toBe("trade:demolition");
    expect(keys.indexOf("trade:drywall")).toBeLessThan(keys.indexOf("trade:painting"));
    expect(keys.indexOf("trade:plumbing")).toBeLessThan(keys.indexOf("trade:drywall"));
  });
  it("is pure, keeps every item exactly once and handles empty input", () => {
    for (const by of ["area", "trade", "sequence"] as const) {
      const g = groupScopeItems(items, by, areas);
      expect(g.flatMap((x) => x.items.map((i) => i.id)).sort()).toEqual(items.map((i) => i.id).sort());
      expect(g.every((x) => x.items.length > 0)).toBe(true);
    }
    expect(groupScopeItems([], "area", areas)).toEqual([]);
  });
});

describe("review flag helpers", () => {
  const flags = asFlags([
    { code: "quantity_missing", message: "m" },
    { code: "location_unknown", message: "l" },
    { code: "safety_or_specialist", message: "s" },
  ]);
  it("asFlags tolerates junk", () => {
    expect(asFlags(null)).toEqual([]);
    expect(asFlags("x")).toEqual([]);
  });
  it("entering a quantity and area clears the matching flags only", () => {
    const next = resolveFlagsForPatch(flags, { quantity: "10", areaId: "a1" }, "confirmed");
    expect(next.map((f) => f.code)).toEqual(["safety_or_specialist"]);
  });
  it("confirm keeps safety flags", () => {
    expect(flagsAfterConfirm(flags).map((f) => f.code)).toEqual(["safety_or_specialist"]);
  });
});
