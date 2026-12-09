import { describe, it, expect } from "vitest";
import { SCOPE_CATEGORIES, TRADES, UNITS } from "@/lib/contracts/domain";
import { SYSTEM_TEMPLATES, TEMPLATE_GROUPS, templateGroup, unitNeedsQuantity } from "@/lib/templates/system";

/** Wording a built-in template must never use: no certification, code-compliance or engineering claims. */
const BANNED = [/certif/i, /code[- ]?complian/i, /\bto code\b/i, /\bmeets? (the )?code\b/i, /\bper code\b/i, /engineer/i, /\bwarrant(y|ied)\b/i, /\bguarantee(d|s)?\b(?<!not guaranteed)/i, /\bIICRC\b/i, /\bapproved by\b/i];
const textOf = (o: object) => Object.values(o).filter((v) => typeof v === "string").join(" \n ");

describe("system template catalogue", () => {
  it("has unique, stable system keys and unique item keys per template", () => {
    const keys = SYSTEM_TEMPLATES.map((t) => t.systemKey);
    expect(new Set(keys).size).toBe(keys.length);
    for (const k of keys) expect(k).toMatch(/^[a-z][a-z0-9_]*$/);
    for (const t of SYSTEM_TEMPLATES) {
      const ik = t.items.map((i) => i.key);
      expect(new Set(ik).size, t.systemKey).toBe(ik.length);
    }
    // Keys of the original 15 must never change (they are upserted on live databases).
    for (const k of ["general_remodeling", "drywall", "painting", "flooring", "roofing", "plumbing", "electrical", "hvac", "doors_windows", "fencing", "concrete", "landscaping", "property_maintenance", "restoration", "property_turnover"]) {
      expect(keys).toContain(k);
    }
  });

  it("uses only valid trades, categories, units and library groups", () => {
    const groups = new Set(TEMPLATE_GROUPS.map((g) => g.id));
    for (const t of SYSTEM_TEMPLATES) {
      expect(TRADES).toContain(t.trade);
      expect(groups.has(t.group), t.systemKey).toBe(true);
      expect(t.name.trim().length).toBeGreaterThan(2);
      expect(t.description.trim().length).toBeGreaterThan(10);
      expect(t.items.length).toBeGreaterThanOrEqual(6);
      for (const i of t.items) {
        expect(TRADES, `${t.systemKey}.${i.key}`).toContain(i.trade);
        expect(SCOPE_CATEGORIES).toContain(i.category);
        if (i.unit !== null) expect(UNITS as readonly string[], `${t.systemKey}.${i.key}`).toContain(i.unit);
        expect(i.proposedAction.trim()).toBe(i.proposedAction);
        expect(i.proposedAction.length).toBeGreaterThan(5);
      }
    }
  });

  it("covers every library group the owner asked for", () => {
    const used = new Set(SYSTEM_TEMPLATES.map((t) => t.group));
    for (const g of TEMPLATE_GROUPS) expect(used.has(g.id), g.id).toBe(true);
    const names = SYSTEM_TEMPLATES.map((t) => t.name.toLowerCase()).join("|");
    for (const w of ["roof", "kitchen", "bath", "interior paint", "exterior paint", "flooring", "drywall", "water", "mold", "fire", "plumbing", "electrical", "hvac", "windows", "siding", "gutters", "deck", "fence", "concrete", "landscaping", "make-ready", "punch"]) {
      expect(names, w).toContain(w);
    }
  });

  it("never carries prices or quantities", () => {
    for (const t of SYSTEM_TEMPLATES) {
      for (const i of t.items) {
        const keys = Object.keys(i);
        for (const banned of ["materialUnitCost", "laborUnitCost", "price", "cost", "quantity", "qty", "laborRate", "laborHours"]) expect(keys, `${t.systemKey}.${i.key}`).not.toContain(banned);
        expect(textOf(i)).not.toMatch(/\$\s?\d/);
      }
    }
  });

  it("makes no certification, code-compliance or engineering claims", () => {
    for (const t of SYSTEM_TEMPLATES) {
      const all = [t.name, t.description, ...t.items.map(textOf)].join(" \n ");
      for (const re of BANNED) expect(all, `${t.systemKey} matches ${re}`).not.toMatch(re);
    }
  });

  it("flags measurable units for a quantity; lump sum needs none", () => {
    expect(unitNeedsQuantity("sf")).toBe(true);
    expect(unitNeedsQuantity("ea")).toBe(true);
    expect(unitNeedsQuantity("ls")).toBe(false);
    expect(unitNeedsQuantity(null)).toBe(false);
  });

  it("groups org templates by their source template, else by trade", () => {
    expect(templateGroup({ systemKey: "kitchen_remodel", trade: "general" })).toBe("remodel");
    expect(templateGroup({ sourceSystemKey: "bathroom_remodel", trade: "general" })).toBe("bath");
    expect(templateGroup({ trade: "gutters" })).toBe("exterior");
    expect(templateGroup({ trade: "decking" })).toBe("deck_fence");
    expect(templateGroup({ trade: "not-a-trade" })).toBe("remodel");
  });
});
