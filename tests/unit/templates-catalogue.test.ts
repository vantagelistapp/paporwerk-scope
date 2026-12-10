import { describe, it, expect } from "vitest";
import { SCOPE_CATEGORIES, TRADES, UNITS } from "@/lib/contracts/domain";
import {
  CATALOGUE_VERSION, HAZMAT_EXCLUSION, PERMIT_EXCLUSION, SYSTEM_TEMPLATES, TEMPLATE_GROUPS, UTILITIES_ASSUMPTION, canonicalJson, templateGroup, unitNeedsQuantity,
} from "@/lib/templates/system";

/** Wording a built-in template must never use: no certification, code-compliance or engineering claims. */
const BANNED = [/certif/i, /code[- ]?complian/i, /\bto code\b/i, /\bmeets? (the )?code\b/i, /\bper code\b/i, /engineer/i, /\bwarrant(y|ied)\b/i, /\bguarantee(d|s)?\b(?<!not guaranteed)/i, /\bIICRC\b/i, /\bapproved by\b/i];
/** Requirements placed on the contractor, not claims about the work: allowed despite matching BANNED. */
const REQUIREMENTS = [/RRP-certified firm/g, /IICRC S520 approach/g];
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
      const all = REQUIREMENTS.reduce((txt, re) => txt.replace(re, ""), [t.name, t.description, ...t.items.map(textOf)].join(" \n "));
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

  const sysT = (k: string) => SYSTEM_TEMPLATES.find((t) => t.systemKey === k)!;
  const item = (k: string, i: string) => sysT(k).items.find((x) => x.key === i)!;

  it("keeps item keys stable (traces reference them) and has a positive catalogue version", () => {
    expect(Number.isInteger(CATALOGUE_VERSION) && CATALOGUE_VERSION >= 2).toBe(true);
    const stable: Record<string, string[]> = {
      roofing: ["tear_off", "deck_repair", "underlayment", "ice_water", "drip_edge", "shingles", "flashing", "pipe_boots", "ridge_vent", "leak_repair", "cleanup"],
      mold_remediation: ["visual_review", "moisture_source", "containment", "air_scrubber", "ppe", "remove_drywall", "remove_insulation", "hepa_vac", "clean_framing", "sand_framing", "encapsulant", "dispose", "rebuild"],
      restoration: ["evaluate", "extract", "remove_wet", "remove_flooring", "drying", "clean_treat", "rebuild_drywall", "rebuild_insulation", "paint", "contents"],
    };
    for (const [k, keys] of Object.entries(stable)) for (const i of keys) expect(item(k, i), `${k}.${i}`).toBeDefined();
    expect(item("roofing", "starter_course").unit).toBe("lf");
    expect(item("roofing", "hip_ridge_cap").unit).toBe("lf");
  });

  it("every demolition / removal line excludes hazardous-material testing and abatement", () => {
    let n = 0;
    for (const t of SYSTEM_TEMPLATES) {
      for (const i of t.items) {
        if (i.trade !== "demolition" && !/^(demo|remove_|tear_off)/.test(i.key)) continue;
        n++;
        expect(i.exclusions ?? "", `${t.systemKey}.${i.key}`).toContain(HAZMAT_EXCLUSION);
      }
    }
    expect(n).toBeGreaterThanOrEqual(15);
    for (const [k, i] of [["general_remodeling", "demo_finishes"], ["kitchen_remodel", "demo_cabinets"], ["kitchen_remodel", "demo_backsplash"], ["bathroom_remodel", "demo"], ["tile", "remove_tile"], ["flooring", "remove_existing"], ["restoration", "remove_wet"], ["mold_remediation", "remove_drywall"]]) {
      expect(item(k, i).exclusions, `${k}.${i}`).toContain(HAZMAT_EXCLUSION);
    }
  });

  it("digging lines call for utility locates; permit-relevant lines exclude permit fees", () => {
    for (const [k, i] of [["fencing", "install_fence"], ["fencing", "replace_posts"], ["concrete", "remove_slab"], ["concrete", "grade_compact"], ["deck", "footings"], ["landscaping", "grading"]]) {
      expect(item(k, i).assumptions, `${k}.${i}`).toContain(UTILITIES_ASSUMPTION);
    }
    for (const [k, i] of [["plumbing", "water_heater"], ["electrical", "dedicated_circuit"], ["hvac", "equipment_replace"], ["general_remodeling", "framing_mods"], ["roofing", "shingles"], ["siding", "siding_install"], ["deck", "footings"]]) {
      expect(item(k, i).exclusions, `${k}.${i}`).toContain(PERMIT_EXCLUSION);
    }
  });

  it("uses careful wording for regulated work", () => {
    expect(sysT("condition_walkthrough").description).not.toMatch(/pre-purchase/i);
    const mold = sysT("mold_remediation");
    expect(mold.description).toMatch(/mold licensing may apply/);
    expect(mold.description).toMatch(/IICRC S520 approach/);
    expect(item("mold_remediation", "visual_review").assumptions).toBe("Visual and moisture-meter observations only; no sampling or laboratory testing.");
    expect(item("mold_remediation", "rebuild").proposedAction).toMatch(/after cleaning, once the moisture source is corrected and materials are confirmed dry/);
    expect(item("mold_remediation", "clean_framing").proposedAction).toBe("HEPA vacuum and damp-wipe exposed framing; antimicrobial only where specified");
    expect(item("restoration", "extract").exclusions).toBe("Category 3 (sewage/contaminated) water handling is priced separately.");
    expect(JSON.stringify(sysT("restoration").items)).not.toMatch(/\btreat\b/i);
    expect(item("exterior_painting", "scrape").exclusions).toBe("Pre-1978 homes: lead-safe work practices by an RRP-certified firm are required where applicable and priced separately.");
    expect(item("electrical", "ceiling_fan").assumptions).toBe("Existing box to be verified fan-rated; a fan-rated box is an added cost if needed.");
    expect(item("property_maintenance", "pest").proposedAction).toMatch(/by a licensed pesticide applicator/);
    expect(item("kitchen_remodel", "receptacles").proposedAction).toMatch(/GFCI devices per local code as adopted/);
  });

  it("canonical JSON ignores key order (jsonb readback)", () => {
    expect(canonicalJson({ b: 1, a: [{ y: 2, x: 1 }] })).toBe(canonicalJson({ a: [{ x: 1, y: 2 }], b: 1 }));
    expect(canonicalJson({ a: 1, b: undefined })).toBe(canonicalJson({ a: 1 }));
    expect(canonicalJson([1, 2])).not.toBe(canonicalJson([2, 1]));
  });
});
