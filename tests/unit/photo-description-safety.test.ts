import { describe, it, expect } from "vitest";
import { sanitizePhotoDescription, sanitizeDescriptionResult, detectUnsafeLanguage, PROFESSIONAL_CAVEAT } from "@/server/media/description-safety";

const BANNED = /\b(mou?ld|mildew|asbestos|lead[- ]based|lead paint|structural (failure|damage)|code violation|not up to code|hidden damage|collapse|toxic|hazardous)\b/i;

describe("AI photo description safety filter", () => {
  it("passes neutral visible-condition text through unchanged", () => {
    const t = "Kitchen with white shaker cabinets and a stainless steel sink. One cabinet door is missing its handle.";
    const r = sanitizePhotoDescription(t);
    expect(r.flagged).toBe(false);
    expect(r.text).toBe(t);
    expect(r.text).not.toContain(PROFESSIONAL_CAVEAT);
  });

  it.each([
    ["Black mold growth on the ceiling near the bathroom vent.", "biological"],
    ["Mildew visible along the shower caulk.", "biological"],
    ["Possible asbestos-containing floor tiles in a 9x9 pattern.", "asbestos"],
    ["Peeling lead-based paint on the window trim.", "lead"],
    ["The beam shows structural failure.", "structural"],
    ["Structural damage to the foundation wall.", "structural"],
    ["The sagging joist could collapse.", "structural"],
    ["The outlet installation is a code violation.", "code"],
    ["The handrail is not up to code.", "code"],
    ["Staining suggests hidden damage behind the drywall.", "hidden"],
    ["The wiring is a fire hazard and unsafe.", "hazard"],
  ])("rewrites %s", (input, category) => {
    const r = sanitizePhotoDescription(input);
    expect(r.flagged).toBe(true);
    expect(r.categories).toContain(category);
    expect(r.text).not.toMatch(BANNED);
    expect(r.text.endsWith(PROFESSIONAL_CAVEAT)).toBe(true);
    expect(r.text.split(PROFESSIONAL_CAVEAT).length - 1).toBe(1);
  });

  it("keeps visible-condition detail while removing diagnoses and causes", () => {
    const r = sanitizePhotoDescription("Brown water damage on the ceiling caused by a roof leak, clearly indicating mold. The paint is peeling near the corner.");
    expect(r.text).toMatch(/staining/i);
    expect(r.text).not.toMatch(/roof leak|mold|clearly|indicating/i);
    expect(r.text).toContain("The paint is peeling near the corner.");
    expect(r.text.endsWith(PROFESSIONAL_CAVEAT)).toBe(true);
  });

  it("does not trip on harmless uses of 'lead'", () => {
    expect(detectUnsafeLanguage("The hallway leads to the kitchen.")).toEqual([]);
    expect(detectUnsafeLanguage("The steps lead up to the porch.")).toEqual([]);
  });

  it("does not duplicate the caveat if the model already wrote it", () => {
    const r = sanitizePhotoDescription(`Dark mold spots near the window. ${PROFESSIONAL_CAVEAT}`);
    expect(r.text.split(PROFESSIONAL_CAVEAT).length - 1).toBe(1);
  });

  it("filters tags and caveats of a full provider result", () => {
    const r = sanitizeDescriptionResult({ description: "Asbestos insulation on the pipe.", tags: ["Pipe", "asbestos", "insulation", "pipe"], caveats: ["Could be mold"] });
    expect(r.flagged).toBe(true);
    expect(r.tags).toEqual(["pipe", "insulation"]);
    expect(r.caveats.join(" ")).not.toMatch(BANNED);
    expect(r.caveats).toContain(PROFESSIONAL_CAVEAT);
    expect(r.description).not.toMatch(BANNED);
  });
});
