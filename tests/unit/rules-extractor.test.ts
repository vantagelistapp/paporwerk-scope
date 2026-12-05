import { describe, it, expect } from "vitest";
import { extractRules, rulesProvider, parseNumber, tokenize, findQuantities, RULES_ENGINE_ID } from "@/server/ai/rules";
import { ExtractionResultSchema, type ExtractionInput, type ExtractionResult } from "@/lib/contracts/extraction";

function run(text: string, opts: Omit<ExtractionInput, "text"> = {}): ExtractionResult {
  const r = extractRules({ text, ...opts });
  assertIntegrity(text, r);
  return r;
}

/** Every span must index the ORIGINAL text; quantities must be quoted from inside their span. */
function assertIntegrity(text: string, r: ExtractionResult) {
  ExtractionResultSchema.parse(r);
  for (const it of r.items) {
    expect(it.span.start).toBeGreaterThanOrEqual(0);
    expect(it.span.end).toBeLessThanOrEqual(text.length);
    expect(text.slice(it.span.start, it.span.end)).toBe(it.requestedWork);
    if (it.quantity) expect(it.requestedWork).toContain(it.quantity.spokenText);
    expect(it.quantity?.value ?? "0").toMatch(/^\d+(\.\d+)?$/);
  }
  for (const o of r.observations) expect(text.slice(o.span.start, o.span.end)).toBe(o.text);
  for (const c of r.clarifications) if (c.itemIndex !== null) expect(r.items[c.itemIndex]).toBeDefined();
}
const num = (s: string) => parseNumber(tokenize(s), 0)?.value ?? null;
const qty = (s: string) => findQuantities(s, tokenize(s)).quantities;
const codes = (it: { flags: { code: string }[] }) => it.flags.map((f) => f.code);

describe("number normalization", () => {
  it.each([
    ["twelve", "12"], ["twenty-five", "25"], ["twenty five", "25"], ["one hundred and twenty", "120"], ["a dozen", "12"], ["two dozen", "24"],
    ["half a dozen", "6"], ["one and a half", "1.5"], ["two and a quarter", "2.25"], ["3/4", "0.75"], ["1 1/2", "1.5"], ["1-1/2", "1.5"],
    ["1,200", "1200"], ["2.5", "2.5"], ["two point five", "2.5"], ["a hundred", "100"], ["three thousand", "3000"],
  ])("%s -> %s", (s, v) => expect(num(s)).toBe(v));
  it("does not treat a bare article as a number", () => expect(num("a vanity")).toBeNull());
  it("recognizes -ish", () => {
    const n = parseNumber(tokenize("twelve-ish"), 0)!;
    expect(n.value).toBe("12");
    expect(n.ish).toBe(true);
  });
});

describe("quantity extraction", () => {
  it("feet and inches marks: 12'6\"", () => {
    const [q] = qty(`replace 12'6" of fascia`);
    expect(q).toMatchObject({ value: "12.5", unit: "lf", status: "confirmed", spokenText: `12'6"` });
  });
  it("12 feet 6 inches", () => expect(qty("12 feet 6 inches of trim")[0]).toMatchObject({ value: "12.5", unit: "lf" }));
  it("square feet abbreviations", () => {
    expect(qty("350 sq ft")[0]).toMatchObject({ value: "350", unit: "sf" });
    expect(qty("350 sq. ft. of tile")[0]).toMatchObject({ value: "350", unit: "sf" });
    expect(qty("40 SF")[0]).toMatchObject({ unit: "sf" });
  });
  it("square yards stay a custom unit (no conversion)", () => expect(qty("30 square yards of carpet")[0]).toMatchObject({ value: "30", unit: "sq yd" }));
  it("cubic yards, gallons, hours, squares", () => {
    expect(qty("3 cubic yards")[0].unit).toBe("cy");
    expect(qty("five gallons")[0]).toMatchObject({ value: "5", unit: "gal" });
    expect(qty("4 hours")[0].unit).toBe("hr");
    expect(qty("25 squares")[0].unit).toBe("sq");
  });
  it("count nouns -> EA", () => expect(qty("install three new GFCI outlets")[0]).toMatchObject({ value: "3", unit: "ea", countNoun: "outlets" }));
  it.each(["about", "approximately", "around", "roughly", "maybe", "probably"])("hedge '%s' -> approximate", (h) => {
    const [q] = qty(`replace ${h} 20 feet of trim`);
    expect(q.status).toBe("approximate");
    expect(q.spokenText).toBe(`${h} 20 feet`);
  });
  it("post-hedges: 'or so', 'give or take', -ish", () => {
    expect(qty("20 feet or so")[0]).toMatchObject({ status: "approximate", spokenText: "20 feet or so" });
    expect(qty("90 sqft give or take")[0]).toMatchObject({ status: "approximate" });
    expect(qty("twelve-ish feet")[0]).toMatchObject({ status: "approximate", value: "12" });
  });
  it("'I think' hedge", () => expect(qty("I think it's about 12 feet")[0]).toMatchObject({ status: "approximate", spokenText: "I think it's about 12 feet" }));
  it("ranges need verification and record what was said", () => expect(qty("10 to 12 feet")[0]).toMatchObject({ value: "12", status: "needs_verification", spokenText: "10 to 12 feet" }));
  it("'two by four' is lumber, not a quantity", () => {
    const r = findQuantities("add two by four blocking", tokenize("add two by four blocking"));
    expect(r.quantities).toHaveLength(0);
    expect(r.dims[0].lumber).toBe(true);
  });
  it("room labels are not quantities", () => expect(qty("bedroom 2 needs paint")).toHaveLength(0));
  it("coats/times are not quantities", () => expect(qty("two coats of paint")).toHaveLength(0));
});

describe("directive example", () => {
  const text = "Master bathroom, replace the vanity, repair the drywall behind it, paint the entire bathroom, and replace approximately twelve feet of baseboard.";
  const r = run(text);
  it("yields exactly four items in Master bathroom", () => {
    expect(r.items).toHaveLength(4);
    expect(r.items.every((i) => i.locationLabel === "Master bathroom")).toBe(true);
    expect(r.locations).toEqual(["Master bathroom"]);
  });
  it("replace vanity", () => expect(r.items[0]).toMatchObject({ proposedAction: "Replace vanity", category: "replace", quantity: null, flags: [] }));
  it("resolves 'it' to the vanity", () => expect(r.items[1]).toMatchObject({ proposedAction: "Repair drywall behind vanity", trade: "drywall", category: "repair", requestedWork: "repair the drywall behind it" }));
  it("paint entire bathroom is missing a quantity with a clarifying question", () => {
    expect(r.items[2]).toMatchObject({ proposedAction: "Paint entire bathroom", trade: "painting", category: "paint", quantity: null });
    expect(r.items[2].flags[0]).toMatchObject({ code: "quantity_missing", question: "How many square feet of wall area should be painted?" });
  });
  it("baseboard 12 LF approximate", () => {
    expect(r.items[3]).toMatchObject({ proposedAction: "Replace baseboard", trade: "carpentry", quantity: { value: "12", unit: "lf", status: "approximate", spokenText: "approximately twelve feet" } });
    expect(codes(r.items[3])).toContain("quantity_uncertain");
  });
  it("one observation per item and clarifications reference items", () => {
    expect(r.observations).toHaveLength(4);
    expect(r.clarifications.some((c) => c.itemIndex === 2)).toBe(true);
    expect(r.engine).toBe(RULES_ENGINE_ID);
  });
});

describe("segmentation & locations", () => {
  it("multi-room walkthrough carries location forward and switches on headers", () => {
    const t = "Upstairs hall bath: regrout the shower, recaulk the tub. Bedroom 2, replace the carpet, maybe 200 square feet or so. Moving on to the kitchen. Replace the faucet.";
    const r = run(t);
    expect(r.items.map((i) => i.locationLabel)).toEqual(["Upstairs hall bath", "Upstairs hall bath", "Bedroom 2", "Kitchen"]);
    expect(r.items[2].quantity).toMatchObject({ value: "200", unit: "sf", status: "approximate", spokenText: "maybe 200 square feet or so" });
  });
  it("'in the kitchen' sets location and is removed from the action text", () => {
    const r = run("Replace the faucet in the kitchen.");
    expect(r.items[0]).toMatchObject({ locationLabel: "Kitchen", proposedAction: "Replace faucet" });
  });
  it("ordinal rooms: 'second bedroom' -> Bedroom 2", () => expect(run("Second bedroom - paint the walls.").items[0].locationLabel).toBe("Bedroom 2"));
  it("matches known project areas fuzzily (bath~bathroom, plural, primary~master)", () => {
    expect(run("master bathroom replace the toilet", { knownLocations: ["Master Bath"] }).items[0].locationLabel).toBe("Master Bath");
    expect(run("Primary bedroom, replace the ceiling fan.", { knownLocations: ["Master bedroom"] }).items[0].locationLabel).toBe("Master bedroom");
    expect(run("In the kids bathroom replace the mirror.", { knownLocations: ["Kids' Bathroom"] }).items[0].locationLabel).toBe("Kids' Bathroom");
  });
  it("uses the default location when none is spoken", () => {
    const r = run("replace the window screen", { defaultLocation: "Den" });
    expect(r.items[0].locationLabel).toBe("Den");
    expect(codes(r.items[0])).not.toContain("location_unknown");
  });
  it("flags unknown location when there is no default", () => {
    const r = run("Replace the front door.");
    expect(codes(r.items[0])).toContain("location_unknown");
    expect(r.items[0].flags.find((f) => f.code === "location_unknown")?.question).toMatch(/room or area/);
  });
  it("splits 'and then' / 'also' verb phrases but keeps object lists together", () => {
    const r = run("In the bathroom replace the toilet, sink, and faucet and then paint the ceiling. Also install a grab bar.");
    expect(r.items.map((i) => i.proposedAction)).toEqual(["Replace toilet, sink, and faucet", "Paint ceiling", "Install grab bar"]);
  });
  it("does not split 'remove and replace' or 'patch and paint'", () => {
    const r = run("Remove and replace the vanity top. Patch and paint the ceiling.");
    expect(r.items.map((i) => i.proposedAction)).toEqual(["Remove and replace vanity top", "Patch and paint ceiling"]);
    expect(r.items[0].category).toBe("replace");
  });
  it("distributes a verb over several stated quantities", () => {
    const r = run("Bedroom 2, install 3 outlets and 2 switches.");
    expect(r.items.map((i) => [i.proposedAction, i.quantity?.value, i.quantity?.unit])).toEqual([["Install outlets", "3", "ea"], ["Install switches", "2", "ea"]]);
  });
  it("passive requests: 'needs to be repaired', 'wants ... replaced', 'X to replace'", () => {
    const r = run("Exterior: the fence needs to be repaired. The owner wants the gate replaced. About 30 feet of gutter to replace.");
    expect(r.items.map((i) => i.proposedAction)).toEqual(["Repair fence", "Replace gate", "Replace gutter"]);
    expect(r.items[2].quantity).toMatchObject({ value: "30", unit: "lf", status: "approximate" });
  });
});

describe("trades & categories", () => {
  it.each([
    ["Replace the toilet wax ring.", "plumbing", "replace"],
    ["Install a GFCI outlet.", "electrical", "install"],
    ["Service the furnace.", "hvac", "maintain"],
    ["Fix the flashing around the chimney.", "roofing", "repair"],
    ["Pressure wash the driveway.", "cleaning", "clean"],
    ["Clean the gutters.", "gutters", "clean"],
    ["Demo the old shower surround.", "demolition", "remove"],
    ["Regrout the shower.", "tile", "repair"],
    ["Inspect the attic insulation.", "insulation", "inspect"],
    ["Replace the dishwasher.", "appliances", "replace"],
    ["Rekey all the locks.", "turnover", "maintain"],
    ["Repair the fence gate.", "fencing", "repair"],
    ["Replace three deck boards.", "decking", "replace"],
    ["Prune the shrubs.", "landscaping", "maintain"],
    ["Replace the kitchen countertop.", "countertops", "replace"],
    ["Repair the siding.", "siding", "repair"],
    ["Replace the cabinet doors.", "cabinetry", "replace"],
    ["Tuckpoint the brick.", "masonry", "repair"],
  ])("%s -> %s / %s", (t, trade, category) => {
    const r = run(t, { defaultLocation: "Unit" });
    expect(r.items[0]).toMatchObject({ trade, category });
  });
  it("unknown trade is flagged, not guessed", () => {
    const r = run("Replace the thingamajig.", { defaultLocation: "Kitchen" });
    expect(r.items[0].trade).toBe("general");
    expect(codes(r.items[0])).toContain("trade_uncertain");
  });
});

describe("quantity rules", () => {
  it("never infers a number for a singular item", () => {
    const r = run("Replace the vanity.", { defaultLocation: "Bath" });
    expect(r.items[0].quantity).toBeNull();
    expect(r.items[0].flags).toEqual([]);
  });
  it("plural count nouns without a number ask 'how many'", () => {
    const r = run("Replace a couple of outlets.", { defaultLocation: "Kitchen" });
    expect(r.items[0]).toMatchObject({ proposedAction: "Replace outlets", quantity: null });
    expect(r.items[0].flags[0]).toMatchObject({ code: "quantity_missing", question: "How many outlets should be replaced?" });
  });
  it("flooring without area asks for square feet", () => {
    const r = run("Back bedroom needs new carpet.");
    expect(r.items[0]).toMatchObject({ locationLabel: "Back bedroom", trade: "flooring" });
    expect(r.items[0].flags.find((f) => f.code === "quantity_missing")?.question).toMatch(/square feet of carpet/);
  });
  it("exact quantities are confirmed and unflagged", () => {
    const r = run("Install 1,200 square feet of hardwood in the great room, and 25 linear feet of quarter round.");
    expect(r.items.map((i) => [i.quantity?.value, i.quantity?.unit, i.quantity?.status])).toEqual([["1200", "sf", "confirmed"], ["25", "lf", "confirmed"]]);
    expect(r.items.every((i) => !codes(i).some((c) => c.startsWith("quantity")))).toBe(true);
  });
  it("dimensions are mentioned but not turned into an area", () => {
    const r = run("Replace the carpet in the den, the room is 10 by 12.");
    expect(r.items[0].quantity).toBeNull();
  });
  it("ambiguous 'yards' is flagged", () => {
    const r = run("Spread 4 yards of mulch in the front yard.");
    expect(r.items[0].quantity).toMatchObject({ value: "4", unit: "yd" });
    expect(codes(r.items[0])).toContain("unit_ambiguous");
  });
});

describe("conditions", () => {
  it("attaches a condition to the following action via pronoun", () => {
    const r = run("In the kitchen, the faucet is leaking, replace it.");
    expect(r.items).toHaveLength(1);
    expect(r.items[0]).toMatchObject({ proposedAction: "Replace faucet", existingCondition: "The faucet is leaking", locationLabel: "Kitchen" });
    expect(r.observations[0].kind).toBe("deficiency");
  });
  it("'because it leaks' attaches backwards", () => {
    const r = run("Replace the faucet because it leaks.", { defaultLocation: "Kitchen" });
    expect(r.items[0].existingCondition).toMatch(/leaks/);
    expect(r.items).toHaveLength(1);
  });
  it("condition-report statements become observations, not invented work", () => {
    const r = run("Living room: carpet is stained and worn. Two windows are cracked. Water stain on ceiling.");
    expect(r.items).toHaveLength(0);
    expect(r.observations.map((o) => o.kind)).toEqual(["damage", "damage", "damage"]);
    expect(r.observations[0].locationLabel).toBe("Living room");
    expect(r.clarifications.filter((c) => c.itemIndex === null)).toHaveLength(3);
  });
  it("captures condition adjectives inside the action", () => {
    const r = run("Replace the cracked vanity top.", { defaultLocation: "Bath" });
    expect(r.items[0].existingCondition).toBe("Cracked vanity top");
  });
});

describe("safety & specialist language", () => {
  it("mold becomes an evaluation recommendation without identifying mold", () => {
    const r = run("There's mold on the ceiling in the basement.");
    const it0 = r.items[0];
    expect(it0.proposedAction).toBe("Evaluate discoloration on ceiling — recommend qualified professional assessment");
    expect(it0.proposedAction).not.toMatch(/mold/i);
    expect(it0.flags[0]).toMatchObject({ code: "safety_or_specialist", message: "Recommend evaluation by a qualified professional" });
    expect(it0.locationLabel).toBe("Basement");
  });
  it.each([
    ["The ceiling is sagging.", /reported sagging/],
    ["Gas smell near the water heater.", /reported gas odor/],
    ["The outlet by the bed is sparking.", /reported sparking/],
    ["Scorch marks on the switch plate.", /scorch/],
    ["Replace the knob and tube wiring in the attic.", /knob-and-tube/],
    ["Asbestos tiles in the basement.", /suspect material/],
    ["There's a foundation crack along the back wall.", /foundation crack/],
    ["Rot in the joists under the bathroom.", /deterioration/],
    ["Remove the load bearing wall between the kitchen and dining room.", /load-bearing status of wall/],
    ["Lead paint on the window trim.", /painted surfaces/],
  ])("%s", (t, re) => {
    const r = run(t, { defaultLocation: "House" });
    expect(r.items).toHaveLength(1);
    expect(r.items[0].proposedAction).toMatch(re);
    expect(r.items[0].proposedAction).toMatch(/^Evaluate .* — recommend qualified professional assessment$/);
    expect(codes(r.items[0])).toContain("safety_or_specialist");
    expect(r.items[0].category).toBe("inspect");
  });
  it("urgent hazards get urgent priority", () => {
    expect(run("Gas smell in the basement.").items[0].priority).toBe("urgent");
    expect(run("Sparking outlet in the kitchen.").items[0].priority).toBe("urgent");
  });
});

describe("ambiguity", () => {
  it("pronoun without antecedent is flagged", () => {
    const r = run("Bathroom. Replace them.");
    expect(codes(r.items[0])).toContain("multiple_interpretations");
    expect(r.items[0].flags.find((f) => f.code === "multiple_interpretations")?.question).toBe('What does "them" refer to?');
  });
  it("tentative work is flagged low confidence", () => {
    const r = run("Kitchen, maybe replace the range hood.");
    expect(r.items[0].proposedAction).toBe("Replace range hood");
    expect(codes(r.items[0])).toContain("low_confidence");
  });
  it("priority words are detected and not left in the action", () => {
    const r = run("Rekey all the locks asap.", { defaultLocation: "Unit" });
    expect(r.items[0]).toMatchObject({ proposedAction: "Rekey all locks", priority: "urgent" });
  });
});

describe("span integrity on messy input", () => {
  it.each([
    "  Kitchen —  replace the faucet;   patch  the wall.\n\nGarage: install 2 lights",
    "uh so in the master bath um replace the vanity and also the mirror, then like 12 ft of trim",
    "Replace 12'6\" of fascia, also 3/4 inch plywood, about 4 sheets.",
    "Water stain on ceiling. The vanity is cracked.",
    "",
    "...",
  ])("%j", (t) => {
    run(t);
  });
  it("provider is free and deterministic", async () => {
    expect(rulesProvider.paid).toBe(false);
    expect(rulesProvider.estimateCostMicros({ text: "x" })).toBe(0);
    const a = await rulesProvider.extract({ text: "Paint the kitchen." });
    const b = await rulesProvider.extract({ text: "Paint the kitchen." });
    expect(a).toEqual(b);
  });
});
