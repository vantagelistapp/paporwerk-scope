/**
 * Lexicons for the deterministic rules engine: action verbs, trade keywords,
 * condition words, hazard (safety/specialist) language, priorities and hedges.
 * Data only — no I/O.
 */
import type { ObservationKind, Priority, ScopeCategory, Trade } from "@/lib/contracts/domain";

/* ───────────── Action verbs ───────────── */

export interface VerbDef {
  /** base form, possibly multiword ("tear out") */
  base: string;
  /** professional display form used to start proposedAction */
  display: string;
  category: ScopeCategory;
  /** canonical key used for trade/quantity heuristics */
  key: string;
  /** allow "-ing" form at the start of a clause ("painting the bedroom") */
  ingAtStart?: boolean;
  /** extra irregular inflections of the first word */
  forms?: string[];
}

const V = (base: string, display: string, category: ScopeCategory, key = base, opts: Partial<VerbDef> = {}): VerbDef => ({ base, display, category, key, ingAtStart: true, ...opts });

export const VERBS: VerbDef[] = [
  // replace
  V("replace", "Replace", "replace"),
  V("swap out", "Replace", "replace", "replace"),
  V("change out", "Replace", "replace", "replace"),
  V("swap", "Replace", "replace", "replace", { ingAtStart: false }),
  V("change", "Replace", "replace", "replace", { ingAtStart: false }),
  V("upgrade", "Upgrade", "replace"),
  V("redo", "Redo", "replace", "redo", { forms: ["redone", "redid"] }),
  V("rebuild", "Rebuild", "replace", "rebuild", { forms: ["rebuilt"] }),
  V("reroof", "Re-roof", "replace", "reroof"),
  V("re-roof", "Re-roof", "replace", "reroof"),
  V("remodel", "Remodel", "replace"),
  V("renovate", "Renovate", "replace"),
  V("update", "Update", "replace", "update", { ingAtStart: false }),
  // repair
  V("repair", "Repair", "repair"),
  V("fix up", "Repair", "repair", "repair"),
  V("fix", "Repair", "repair", "repair"),
  V("patch", "Patch", "repair"),
  V("mend", "Repair", "repair", "repair"),
  V("resecure", "Re-secure", "repair"),
  V("re-secure", "Re-secure", "repair", "resecure"),
  V("secure", "Secure", "repair"),
  V("reattach", "Reattach", "repair"),
  V("tighten", "Tighten", "repair"),
  V("refinish", "Refinish", "repair"),
  V("resurface", "Resurface", "repair"),
  V("regrout", "Regrout", "repair"),
  V("re-grout", "Regrout", "repair", "regrout"),
  V("recaulk", "Recaulk", "repair"),
  V("re-caulk", "Recaulk", "repair", "recaulk"),
  V("caulk", "Caulk", "repair"),
  V("reseal", "Reseal", "repair"),
  V("seal", "Seal", "repair"),
  V("level", "Level", "repair", "level", { ingAtStart: false }),
  V("shim", "Shim", "repair"),
  V("straighten", "Straighten", "repair"),
  V("unclog", "Unclog", "repair"),
  V("snake", "Snake", "repair", "snake", { ingAtStart: false }),
  V("rescreen", "Rescreen", "repair"),
  V("re-screen", "Rescreen", "repair", "rescreen"),
  V("reglaze", "Reglaze", "repair"),
  V("re-glaze", "Reglaze", "repair", "reglaze"),
  V("retexture", "Retexture", "repair"),
  V("texture", "Texture", "repair", "texture", { ingAtStart: false }),
  V("skim coat", "Skim coat", "repair", "skim"),
  V("sand", "Sand", "repair", "sand", { ingAtStart: false }),
  V("tuckpoint", "Tuckpoint", "repair"),
  V("tuck point", "Tuckpoint", "repair", "tuckpoint"),
  V("repoint", "Repoint", "repair"),
  V("restretch", "Re-stretch", "repair"),
  V("re-stretch", "Re-stretch", "repair", "restretch"),
  V("reglue", "Reglue", "repair"),
  V("close up", "Close up", "repair"),
  V("address", "Address", "repair", "address", { ingAtStart: false }),
  V("touch up", "Touch up", "paint", "touchup"),
  // paint
  V("repaint", "Repaint", "paint", "paint"),
  V("paint", "Paint", "paint"),
  V("prime", "Prime", "paint", "paint"),
  V("stain", "Stain", "paint", "stain", { ingAtStart: false }),
  V("whitewash", "Whitewash", "paint", "paint"),
  // install
  V("install", "Install", "install"),
  V("reinstall", "Reinstall", "install"),
  V("re-install", "Reinstall", "install", "reinstall"),
  V("put in", "Install", "install", "install", { forms: ["put"] }),
  V("put up", "Install", "install", "install", { forms: ["put"] }),
  V("put back", "Reinstall", "install", "reinstall", { forms: ["put"] }),
  V("reset", "Reset", "install", "reset", { forms: ["reset"] }),
  V("rehang", "Rehang", "install", "rehang", { forms: ["rehung"] }),
  V("re-hang", "Rehang", "install", "rehang", { forms: ["re-hung"] }),
  V("add", "Add", "install"),
  V("mount", "Mount", "install"),
  V("hang", "Hang", "install", "hang", { forms: ["hung"] }),
  V("build", "Build", "install", "build", { forms: ["built"] }),
  V("frame", "Frame", "install", "frame", { ingAtStart: false }),
  V("run", "Run", "install", "run", { ingAtStart: false, forms: ["ran"] }),
  V("wire", "Wire", "install", "wire", { ingAtStart: false }),
  V("hook up", "Hook up", "install"),
  V("connect", "Connect", "install"),
  V("insulate", "Insulate", "install"),
  V("pour", "Pour", "install"),
  V("lay", "Lay", "install", "lay", { forms: ["laid"] }),
  V("plant", "Plant", "install", "plant", { ingAtStart: false }),
  V("sod", "Sod", "install", "sod", { ingAtStart: false }),
  V("mulch", "Mulch", "install", "mulch", { ingAtStart: false }),
  V("seed", "Seed", "install", "seed", { ingAtStart: false }),
  V("grade", "Grade", "install", "grade", { ingAtStart: false }),
  V("extend", "Extend", "install"),
  V("spread", "Spread", "install", "spread", { forms: ["spread"] }),
  V("lay down", "Lay down", "install", "lay", { forms: ["laid"] }),
  V("place", "Place", "install", "place", { ingAtStart: false }),
  V("rough in", "Rough in", "install"),
  V("tile", "Tile", "install", "tile", { ingAtStart: false }),
  V("enclose", "Enclose", "install"),
  // remove
  V("remove", "Remove", "remove"),
  V("demolish", "Demolish", "remove", "demo"),
  V("demo", "Demolish", "remove", "demo", { forms: ["demoed", "demo'd", "demoing"] }),
  V("tear out", "Remove", "remove", "demo", { forms: ["tore", "torn"] }),
  V("tear off", "Remove", "remove", "demo", { forms: ["tore", "torn"] }),
  V("rip out", "Remove", "remove", "demo"),
  V("gut", "Gut", "remove", "demo", { ingAtStart: false }),
  V("take out", "Remove", "remove", "remove", { forms: ["took", "taken"] }),
  V("take down", "Remove", "remove", "remove", { forms: ["took", "taken"] }),
  V("take off", "Remove", "remove", "remove", { forms: ["took", "taken"] }),
  V("pull out", "Remove", "remove", "remove"),
  V("pull up", "Remove", "remove", "remove"),
  V("pull", "Remove", "remove", "remove", { ingAtStart: false }),
  V("get rid of", "Remove", "remove", "remove", { forms: ["got", "gotten"] }),
  V("dispose of", "Dispose of", "remove"),
  V("haul away", "Haul away", "remove", "haul"),
  V("haul off", "Haul away", "remove", "haul"),
  V("haul out", "Haul away", "remove", "haul"),
  V("strip", "Strip", "remove", "strip", { ingAtStart: false }),
  V("scrape", "Scrape", "remove", "scrape"),
  V("cut down", "Cut down", "remove", "remove", { forms: ["cut"] }),
  V("dig out", "Dig out", "remove", "remove", { forms: ["dug"] }),
  V("open up", "Open up", "remove"),
  // clean
  V("deep clean", "Deep clean", "clean", "clean"),
  V("steam clean", "Steam clean", "clean", "clean"),
  V("clean up", "Clean up", "clean", "clean"),
  V("clean out", "Clean out", "clean", "clean"),
  V("clean", "Clean", "clean"),
  V("pressure wash", "Pressure wash", "clean", "clean"),
  V("power wash", "Power wash", "clean", "clean"),
  V("wash", "Wash", "clean", "clean"),
  V("scrub", "Scrub", "clean", "clean"),
  V("sweep", "Sweep", "clean", "clean", { forms: ["swept"] }),
  V("vacuum", "Vacuum", "clean", "clean"),
  V("shampoo", "Shampoo", "clean", "clean"),
  V("degrease", "Degrease", "clean", "clean"),
  V("sanitize", "Sanitize", "clean", "clean"),
  V("disinfect", "Disinfect", "clean", "clean"),
  V("mop", "Mop", "clean", "clean"),
  V("wipe down", "Wipe down", "clean", "clean"),
  V("clear out", "Clear out", "clean", "clean"),
  // inspect
  V("inspect", "Inspect", "inspect"),
  V("check on", "Check", "inspect", "inspect"),
  V("check", "Check", "inspect", "inspect"),
  V("evaluate", "Evaluate", "inspect", "inspect"),
  V("assess", "Assess", "inspect", "inspect"),
  V("look at", "Inspect", "inspect", "inspect"),
  V("look into", "Investigate", "inspect", "inspect"),
  V("test", "Test", "inspect", "inspect"),
  V("investigate", "Investigate", "inspect", "inspect"),
  V("diagnose", "Diagnose", "inspect", "inspect"),
  V("verify", "Verify", "inspect", "inspect"),
  V("troubleshoot", "Troubleshoot", "inspect", "inspect"),
  // maintain
  V("service", "Service", "maintain"),
  V("maintain", "Maintain", "maintain"),
  V("tune up", "Tune up", "maintain", "service"),
  V("lubricate", "Lubricate", "maintain"),
  V("adjust", "Adjust", "maintain"),
  V("flush", "Flush", "maintain"),
  V("winterize", "Winterize", "maintain"),
  V("trim", "Trim", "maintain", "trim", { ingAtStart: false }),
  V("prune", "Prune", "maintain"),
  V("mow", "Mow", "maintain"),
  V("aerate", "Aerate", "maintain"),
  V("fertilize", "Fertilize", "maintain"),
  V("rekey", "Rekey", "maintain", "rekey"),
  V("re-key", "Rekey", "maintain", "rekey"),
  V("treat", "Treat", "maintain", "treat", { ingAtStart: false }),
  V("exterminate", "Exterminate", "maintain", "treat"),
  // other
  V("relocate", "Relocate", "other"),
  V("move", "Relocate", "other", "relocate", { ingAtStart: false }),
  V("convert", "Convert", "other"),
  V("protect", "Protect", "other"),
  V("cover", "Cover", "other", "cover", { ingAtStart: false }),
  V("cap", "Cap", "other", "cap", { ingAtStart: false }),
];

const DOUBLE_FINAL = new Set(["patch", "fix"]); // no doubling for these
function inflections(word: string): { s: string; ed: string; ing: string } {
  const irregularIng: Record<string, string> = { run: "running", cut: "cutting", put: "putting", get: "getting", dig: "digging", shim: "shimming", mop: "mopping", strip: "stripping", trim: "trimming", scrub: "scrubbing", plan: "planning", cap: "capping", rip: "ripping", gut: "gutting", sod: "sodding", lay: "laying", demo: "demoing" };
  const irregularEd: Record<string, string> = { shim: "shimmed", mop: "mopped", strip: "stripped", trim: "trimmed", scrub: "scrubbed", cap: "capped", rip: "ripped", gut: "gutted", sod: "sodded", lay: "laid", demo: "demoed" };
  let ed: string, ing: string, s: string;
  if (word.endsWith("e")) {
    ed = word + "d";
    ing = word.slice(0, -1) + "ing";
  } else if (word.endsWith("y") && !/[aeiou]y$/.test(word)) {
    ed = word.slice(0, -1) + "ied";
    ing = word + "ing";
  } else {
    ed = word + "ed";
    ing = word + "ing";
  }
  if (/(s|sh|ch|x|z)$/.test(word)) s = word + "es";
  else if (word.endsWith("y") && !/[aeiou]y$/.test(word)) s = word.slice(0, -1) + "ies";
  else s = word + "s";
  if (!DOUBLE_FINAL.has(word)) {
    ing = irregularIng[word] ?? ing;
    ed = irregularEd[word] ?? ed;
  }
  return { s, ed, ing };
}

export interface VerbForm {
  def: VerbDef;
  tokens: string[];
  form: "base" | "s" | "ed" | "ing";
}

/** All surface forms of all verbs, longest first (for greedy matching). */
export const VERB_FORMS: VerbForm[] = (() => {
  const out: VerbForm[] = [];
  for (const def of VERBS) {
    const words = def.base.split(" ");
    const [first, ...rest] = words;
    const inf = inflections(first);
    out.push({ def, tokens: words, form: "base" });
    out.push({ def, tokens: [inf.s, ...rest], form: "s" });
    out.push({ def, tokens: [inf.ed, ...rest], form: "ed" });
    out.push({ def, tokens: [inf.ing, ...rest], form: "ing" });
    for (const f of def.forms ?? []) out.push({ def, tokens: [f, ...rest], form: "ed" });
  }
  // tokenizer splits hyphenated words: "re-roof" -> "re" "-" "roof"
  const expanded: VerbForm[] = [];
  for (const vf of out) {
    const toks = vf.tokens.flatMap((t) => (t.includes("-") ? t.split(/(-)/).filter(Boolean) : [t]));
    expanded.push({ ...vf, tokens: toks });
  }
  return expanded.sort((a, b) => b.tokens.length - a.tokens.length);
})();

/** Tokens after a verb-looking word which reveal it is actually a noun ("paint is peeling", "stain on ceiling"). */
export const NOUN_FOLLOWERS = new Set(["is", "are", "was", "were", "'s", "has", "have", "had", "needs", "need", "looks", "seems", "on", "in", "at", "near", "under", "above", "below", "behind", "around", "by", "of", "from", "job", "work", "color", "colour", "can", "cans", "brush", "marks", "mark", "spots", "spot", "damage", "issue", "issues", "problem", "problems"]);
/** Verbs whose noun sense is common: a following preposition also means "noun" ("stain on the ceiling"). */
export const NOUN_SENSE_VERBS = new Set(["stain", "paint", "patch", "trim", "caulk", "tile", "plant", "sand", "mulch", "sod", "seed", "frame", "wire", "level", "texture", "cap", "cover", "change", "run", "pull", "strip", "grade", "treat", "snake", "mop", "gut", "swap", "update", "address", "move"]);
export const COPULAS = new Set(["is", "are", "was", "were", "'s", "has", "have", "had", "needs", "need", "looks", "seems", "appears", "got", "gets"]);

/** Nouns that stand in for an action after "needs" ("the walls need paint"). */
export const NOUN_ACTIONS: Record<string, string> = {
  replacement: "replace", replacing: "replace", repair: "repair", repairs: "repair", repairing: "repair", paint: "paint", painting: "paint",
  cleaning: "clean", service: "service", servicing: "service", caulk: "caulk", caulking: "caulk", grout: "regrout", regrouting: "regrout",
  refinishing: "refinish", inspection: "inspect", inspecting: "inspect", patching: "patch", sealing: "seal", adjustment: "adjust", adjusting: "adjust",
};

/* ───────────── Trades ───────────── */

export const TRADE_KEYWORDS: Record<Trade, string[]> = {
  general: ["mirror", "towel bar", "towel ring", "grab bar", "toilet paper holder", "paper holder", "bath accessory", "accessory", "medicine chest", "mailbox", "house number", "signage"],
  demolition: ["demo", "demolition", "selective demolition", "gut job"],
  drywall: ["drywall", "sheetrock", "wallboard", "gypsum", "gypsum board", "ceiling", "wall", "popcorn ceiling", "popcorn", "nail pop", "corner bead", "plaster", "drywall patch", "hole in wall", "hole in the wall", "texture", "skim coat"],
  painting: ["paint", "primer", "repaint", "paint job", "touch up paint", "wallpaper"],
  flooring: ["floor", "flooring", "carpet", "carpeting", "carpet pad", "lvp", "lvt", "vinyl plank", "vinyl flooring", "sheet vinyl", "laminate", "laminate flooring", "hardwood", "hardwood floor", "engineered wood", "transition strip", "transition", "floor transition", "linoleum", "vinyl"],
  carpentry: ["baseboard", "base board", "base", "trim", "door trim", "window trim", "casing", "door casing", "window casing", "crown", "crown molding", "crown moulding", "molding", "moulding", "shoe molding", "shoe", "quarter round", "chair rail", "wainscoting", "shelf", "shelving", "closet rod", "closet shelf", "stair tread", "tread", "riser", "railing", "handrail", "hand rail", "banister", "baluster", "spindle", "newel post", "framing", "stud", "subfloor", "sub floor", "mantel", "window sill", "windowsill", "sill", "jamb", "door jamb"],
  cabinetry: ["cabinet", "cabinetry", "vanity", "vanity cabinet", "drawer", "drawer front", "cabinet door", "cabinet hardware", "cabinet pull", "medicine cabinet", "kitchen cabinet", "pantry cabinet", "cabinet face"],
  countertops: ["countertop", "counter top", "counter", "vanity top", "granite", "quartz", "butcher block", "laminate countertop", "marble top"],
  tile: ["tile", "grout", "backsplash", "back splash", "tile floor", "shower tile", "tub surround", "shower surround", "shower pan", "caulk", "caulking", "tile backsplash"],
  roofing: ["roof", "roofing", "shingle", "flashing", "ridge vent", "ridge cap", "underlayment", "drip edge", "roof vent", "pipe boot", "boot", "valley", "roof leak", "roof deck", "chimney flashing", "square"],
  siding: ["siding", "soffit", "fascia", "house wrap", "vinyl siding", "hardie", "hardie board", "cedar shake", "shake", "j channel", "exterior trim"],
  gutters: ["gutter", "downspout", "down spout", "gutter guard", "leaf guard", "splash block"],
  plumbing: ["toilet", "sink", "faucet", "shower valve", "valve", "drain", "p trap", "trap", "water heater", "hot water heater", "water line", "supply line", "shutoff", "shut off", "shutoff valve", "hose bib", "spigot", "pipe", "piping", "tub", "bathtub", "bath tub", "shower", "shower head", "showerhead", "sewer", "sewer line", "sump pump", "water softener", "wax ring", "angle stop", "plumbing", "leak", "drain line", "cleanout", "tub spout", "diverter", "flapper", "fill valve", "tankless", "tankless water heater", "bidet", "urinal", "lavatory", "trap"],
  electrical: ["outlet", "receptacle", "gfci", "gfi", "gfci outlet", "switch", "light switch", "dimmer", "light fixture", "fixture", "light", "lighting", "breaker", "breaker box", "panel", "electrical panel", "sub panel", "subpanel", "wiring", "wire", "circuit", "ceiling fan", "exhaust fan", "bath fan", "bathroom fan", "fan", "smoke detector", "smoke alarm", "co detector", "carbon monoxide detector", "doorbell", "recessed light", "can light", "pot light", "sconce", "chandelier", "pendant", "junction box", "outlet cover", "cover plate", "switch plate", "bulb", "light bulb", "electrical", "ground", "grounding", "meter", "electric", "afci"],
  hvac: ["furnace", "ac", "a/c", "air conditioner", "air conditioning", "condenser", "heat pump", "duct", "ductwork", "duct work", "vent", "register", "return", "return vent", "air return", "supply vent", "thermostat", "filter", "air filter", "furnace filter", "hvac filter", "mini split", "boiler", "air handler", "heater", "baseboard heater", "radiator", "hvac", "coil", "evaporator coil", "line set", "humidifier", "condensate line", "dryer vent"],
  doors_windows: ["door", "entry door", "front door", "back door", "interior door", "exterior door", "storm door", "screen door", "patio door", "sliding door", "sliding glass door", "slider", "french door", "pocket door", "bifold", "bi fold", "closet door", "garage door", "window", "pane", "glass", "window glass", "sash", "screen", "window screen", "weatherstrip", "weatherstripping", "weather stripping", "door knob", "doorknob", "knob", "lockset", "lock", "deadbolt", "hinge", "door hinge", "threshold", "door sweep", "strike plate", "door handle", "handle", "skylight", "shutter", "blind", "window blind", "door stop", "doorstop", "door closer"],
  insulation: ["insulation", "batt", "batt insulation", "blown in", "blown in insulation", "spray foam", "vapor barrier", "attic insulation"],
  fencing: ["fence", "fencing", "gate", "fence post", "picket", "fence panel", "chain link", "privacy fence", "fence board"],
  concrete: ["concrete", "slab", "sidewalk", "driveway", "concrete step", "curb", "footing", "patio slab", "flatwork", "concrete pad", "walkway"],
  masonry: ["brick", "block", "cinder block", "mortar", "stone", "chimney", "tuckpoint", "stucco", "retaining wall", "masonry", "fireplace", "hearth", "chimney cap", "chimney crown", "paver", "pavers", "brick veneer"],
  decking: ["deck", "deck board", "decking", "pergola", "deck railing", "deck stair", "ledger", "deck joist", "joist hanger"],
  landscaping: ["lawn", "grass", "sod", "mulch", "shrub", "bush", "tree", "hedge", "landscaping", "flower bed", "irrigation", "sprinkler", "sprinkler head", "grading", "weed", "leaf", "stump", "plant", "edging", "rock", "gravel", "topsoil", "landscape", "planter"],
  appliances: ["dishwasher", "refrigerator", "fridge", "range", "stove", "oven", "cooktop", "microwave", "washer", "dryer", "washing machine", "garbage disposal", "disposal", "range hood", "hood", "ice maker", "appliance", "freezer"],
  cleaning: ["debris", "trash", "junk", "cleaning", "pressure washing", "window cleaning", "dumpster", "dirt"],
  pest: ["pest", "termite", "rodent", "mouse", "rat", "roach", "cockroach", "ant", "bee", "wasp", "hornet", "bed bug", "infestation", "dropping", "exterminator", "squirrel", "bat", "pest control"],
  restoration: ["water damage", "fire damage", "smoke damage", "flood", "flooding", "mitigation", "water mitigation", "moisture", "dehumidifier", "dry out", "sewage", "sewage backup", "mold remediation"],
  maintenance: ["battery", "smoke detector battery", "maintenance", "lubricant", "weather seal", "general maintenance", "hvac service", "tune up"],
  turnover: ["rekey", "re key", "turnover", "make ready", "unit turn", "lock change", "move out", "move in"],
};

export interface TradePhrase {
  tokens: string[];
  trade: Trade;
}
/** Phrases (singularized tokens) sorted longest first. */
export const TRADE_PHRASES: TradePhrase[] = (() => {
  const out: TradePhrase[] = [];
  for (const [trade, kws] of Object.entries(TRADE_KEYWORDS) as [Trade, string[]][]) {
    for (const kw of kws) {
      const tokens = kw.toLowerCase().split(/[\s-]+/).filter(Boolean);
      out.push({ tokens, trade });
    }
  }
  return out.sort((a, b) => b.tokens.length - a.tokens.length);
})();

/** Nouns countable in "each" (3 outlets -> 3 EA). Singular forms. */
export const COUNT_NOUNS = new Set([
  "outlet", "receptacle", "switch", "window", "door", "fixture", "light", "bulb", "cabinet", "drawer", "faucet", "toilet", "sink", "vanity", "fan",
  "detector", "alarm", "vent", "register", "blind", "screen", "panel", "post", "picket", "board", "sheet", "piece", "spindle", "baluster", "tread", "riser",
  "step", "hinge", "knob", "handle", "pull", "lock", "deadbolt", "shutter", "downspout", "tile", "head", "tree", "shrub", "bush", "plant", "stump",
  "cover", "plate", "rod", "shelf", "bracket", "anchor", "bar", "mirror", "appliance", "unit", "filter", "battery", "hole", "spot", "patch", "pop",
  "stud", "joist", "rafter", "sash", "pane", "closet", "wall", "ceiling", "sconce", "pendant", "chandelier", "doorbell", "thermostat", "skylight",
  "gate", "sprinkler", "valve", "spigot", "bib", "showerhead", "tub", "shower", "dishwasher", "refrigerator", "fridge", "stove", "range", "oven",
  "microwave", "washer", "dryer", "disposal", "hood", "heater", "furnace", "condenser", "radiator", "smoke", "crack", "stain", "dent", "gouge",
  "lockset", "doorknob", "threshold", "slider", "louver", "grill", "grille", "return", "box", "breaker", "circuit", "gfci", "afci", "can", "trap",
  "joist", "beam", "column", "window well", "railing", "handrail",
]);

/** Words that may sit between a number and its count noun ("3 new GFCI outlets"). */
export const COUNT_GAP_WORDS = new Set(["new", "more", "extra", "additional", "old", "existing", "broken", "damaged", "missing", "cracked", "loose", "of", "the", "those", "these", "gfci", "gfi", "led", "ceiling", "wall", "exterior", "interior", "outdoor", "indoor", "kitchen", "bathroom", "bedroom", "closet", "entry", "storm", "screen", "window", "door", "cabinet", "drawer", "light", "smoke", "recessed", "can", "pot", "tile", "floor", "deck", "fence", "dead", "burned", "burnt", "out", "small", "large", "big", "little", "white", "black", "brass", "nickel", "bronze", "standard", "duplex", "dimmer", "light switch", "bath", "towel", "grab", "electrical", "outlet", "switch", "cover", "and", "or"]);

/* ───────────── Units ───────────── */

export interface UnitPhrase {
  tokens: string[];
  unit: string; // UnitCode or custom
}
const U = (p: string, unit: string): UnitPhrase => ({ tokens: p.split(" "), unit });
export const UNIT_PHRASES: UnitPhrase[] = [
  U("linear feet", "lf"), U("linear foot", "lf"), U("lineal feet", "lf"), U("lineal foot", "lf"), U("lin ft", "lf"), U("lin . ft", "lf"), U("running feet", "lf"), U("lf", "lf"), U("l . f", "lf"),
  U("square feet", "sf"), U("square foot", "sf"), U("square ft", "sf"), U("sq ft", "sf"), U("sq . ft", "sf"), U("sqft", "sf"), U("sf", "sf"), U("s . f", "sf"),
  U("square yards", "sq yd"), U("square yard", "sq yd"), U("sq yd", "sq yd"), U("sq yds", "sq yd"), U("sq . yd", "sq yd"),
  U("cubic yards", "cy"), U("cubic yard", "cy"), U("cu yd", "cy"), U("cu . yd", "cy"), U("cy", "cy"),
  U("cubic feet", "cf"), U("cubic foot", "cf"), U("cu ft", "cf"), U("cu . ft", "cf"), U("cf", "cf"),
  U("yards", "yd"), U("yard", "yd"), U("yds", "yd"),
  U("feet", "lf"), U("foot", "lf"), U("ft", "lf"),
  U("inches", "in"), U("inch", "in"),
  U("squares", "sq"), U("square", "sq"),
  U("man hours", "hr"), U("labor hours", "hr"), U("hours", "hr"), U("hour", "hr"), U("hrs", "hr"), U("hr", "hr"),
  U("gallons", "gal"), U("gallon", "gal"), U("gal", "gal"),
  U("days", "day"), U("day", "day"),
  U("each", "ea"), U("ea", "ea"),
  U("pieces", "ea"), U("piece", "ea"), U("pcs", "ea"),
  U("sheets", "ea"), U("sheet", "ea"),
  U("bags", "bag"), U("bag", "bag"), U("boxes", "box"), U("box", "box"), U("rolls", "roll"), U("roll", "roll"), U("bundles", "bundle"), U("bundle", "bundle"),
  U("tubes", "tube"), U("tube", "tube"), U("buckets", "bucket"),
].sort((a, b) => b.tokens.length - a.tokens.length);

/** Words after a number that mean it is NOT a work quantity. */
export const NON_QUANTITY_FOLLOWERS = new Set(["coats", "coat", "times", "time", "years", "year", "months", "month", "weeks", "week", "minutes", "minute", "percent", "%", "people", "guys", "men", "trips", "trip", "o'clock", "am", "pm", "stories", "story", "floor", "floors", "car", "cars", "bedroom", "bedrooms", "bathroom", "bathrooms", "bath", "baths", "amp", "amps", "volt", "volts", "inch", "pound", "pounds", "lb", "lbs", "dollars", "bucks"]);

/* ───────────── Hedges ───────────── */

export const PRE_HEDGES: string[][] = [
  ["give", "or", "take"], ["something", "like"], ["somewhere", "around"], ["somewhere", "about"], ["close", "to"], ["at", "least"], ["an", "estimated"],
  ["i", "think"], ["i'd", "say"], ["i", "would", "say"], ["i", "guess"], ["i", "believe"], ["looks", "like"], ["roughly"], ["about"], ["approximately"], ["approx"],
  ["around"], ["maybe"], ["probably"], ["nearly"], ["almost"], ["estimated"], ["ballpark"], ["guessing"], ["like"], ["guess"], ["possibly"], ["perhaps"], ["est"],
];
export const POST_HEDGES: string[][] = [["give", "or", "take"], ["or", "so"], ["more", "or", "less"], ["ish"], ["or", "thereabouts"], ["roughly"], ["approximately"]];

/* ───────────── Conditions ───────────── */

export const CONDITION_PHRASES: { tokens: string[]; kind: ObservationKind }[] = (
  [
    ["water damage", "damage"], ["water damaged", "damage"], ["water stain", "damage"], ["water stains", "damage"], ["water spot", "damage"], ["water spots", "damage"],
    ["cracked", "damage"], ["crack", "damage"], ["cracks", "damage"], ["cracking", "damage"], ["broken", "damage"], ["busted", "damage"], ["damaged", "damage"], ["damage", "damage"],
    ["hole", "damage"], ["holes", "damage"], ["dented", "damage"], ["dent", "damage"], ["dents", "damage"], ["torn", "damage"], ["ripped", "damage"], ["chipped", "damage"],
    ["chips", "damage"], ["gouged", "damage"], ["gouges", "damage"], ["scratched", "damage"], ["scratches", "damage"], ["stained", "damage"], ["stain", "damage"], ["stains", "damage"],
    ["rotted", "damage"], ["rotten", "damage"], ["rot", "damage"], ["rotting", "damage"], ["burned", "damage"], ["burnt", "damage"], ["punctured", "damage"], ["shattered", "damage"],
    ["bent", "damage"], ["smashed", "damage"], ["split", "damage"], ["delaminating", "damage"], ["swollen", "damage"], ["water logged", "damage"],
    ["leaking", "deficiency"], ["leaks", "deficiency"], ["leak", "deficiency"], ["leaky", "deficiency"], ["dripping", "deficiency"], ["drips", "deficiency"], ["loose", "deficiency"],
    ["missing", "deficiency"], ["not working", "deficiency"], ["doesn't work", "deficiency"], ["does not work", "deficiency"], ["don't work", "deficiency"], ["isn't working", "deficiency"],
    ["is not working", "deficiency"], ["inoperable", "deficiency"], ["dead", "deficiency"], ["won't close", "deficiency"], ["won't open", "deficiency"], ["won't latch", "deficiency"],
    ["won't flush", "deficiency"], ["won't drain", "deficiency"], ["won't turn on", "deficiency"], ["doesn't close", "deficiency"], ["doesn't latch", "deficiency"], ["stuck", "deficiency"],
    ["sticks", "deficiency"], ["sticking", "deficiency"], ["clogged", "deficiency"], ["slow drain", "deficiency"], ["draining slowly", "deficiency"], ["drains slowly", "deficiency"],
    ["running", "deficiency"], ["runs", "deficiency"], ["noisy", "deficiency"], ["squeaky", "deficiency"], ["squeaks", "deficiency"], ["wobbly", "deficiency"], ["wobbles", "deficiency"],
    ["uneven", "deficiency"], ["out of level", "deficiency"], ["sagging", "deficiency"], ["sags", "deficiency"], ["bowed", "deficiency"], ["bowing", "deficiency"], ["warped", "deficiency"],
    ["buckled", "deficiency"], ["buckling", "deficiency"], ["cupped", "deficiency"], ["cupping", "deficiency"], ["separated", "deficiency"], ["separating", "deficiency"], ["gap", "deficiency"],
    ["gaps", "deficiency"], ["failing", "deficiency"], ["failed", "deficiency"], ["tripping", "deficiency"], ["trips", "deficiency"], ["flickering", "deficiency"], ["flickers", "deficiency"],
    ["no power", "deficiency"], ["no hot water", "deficiency"], ["not draining", "deficiency"], ["backing up", "deficiency"], ["backs up", "deficiency"], ["corroded", "deficiency"],
    ["corrosion", "deficiency"], ["rusted", "deficiency"], ["rusty", "deficiency"], ["rust", "deficiency"], ["peeling", "deficiency"], ["bubbling", "deficiency"], ["blistering", "deficiency"],
    ["crumbling", "deficiency"], ["spalling", "deficiency"], ["efflorescence", "deficiency"], ["lifting", "deficiency"], ["popped", "deficiency"], ["nail pops", "deficiency"],
    ["off track", "deficiency"], ["fogged", "deficiency"], ["foggy", "deficiency"], ["broken seal", "deficiency"], ["drafty", "deficiency"], ["mold", "deficiency"], ["moldy", "deficiency"],
    ["mildew", "deficiency"], ["sparking", "deficiency"], ["sparks", "deficiency"], ["scorched", "deficiency"], ["scorch marks", "deficiency"], ["hot to the touch", "deficiency"],
    ["worn", "existing_condition"], ["worn out", "existing_condition"], ["old", "existing_condition"], ["dated", "existing_condition"], ["original", "existing_condition"],
    ["outdated", "existing_condition"], ["faded", "existing_condition"], ["discolored", "existing_condition"], ["discoloration", "existing_condition"], ["dingy", "existing_condition"],
    ["scuffed", "existing_condition"], ["scuffs", "existing_condition"], ["scuff marks", "existing_condition"], ["marks", "existing_condition"], ["builder grade", "existing_condition"],
    ["dirty", "maintenance"], ["filthy", "maintenance"], ["overgrown", "maintenance"], ["full of leaves", "maintenance"], ["full of debris", "maintenance"], ["needs cleaning", "maintenance"],
    ["grimy", "maintenance"], ["dusty", "maintenance"],
  ] as [string, ObservationKind][]
)
  .map(([p, kind]) => ({ tokens: p.split(" "), kind }))
  .sort((a, b) => b.tokens.length - a.tokens.length);

export const OBS_KIND_RANK: Record<ObservationKind, number> = { damage: 5, deficiency: 4, maintenance: 3, existing_condition: 2, request: 1, progress: 1, note: 0 };

/* ───────────── Hazards (safety / specialist) ───────────── */

export interface HazardDef {
  id: string;
  re: RegExp;
  /** neutral wording that does not state a conclusion */
  neutral: string;
  priority: Priority;
  trade: Trade;
}
export const HAZARDS: HazardDef[] = [
  { id: "gas", re: /\b(gas (smell|odou?r|leak)|smells? (like |of )?gas|smell of gas|natural gas leak|propane (smell|leak))\b/i, neutral: "reported gas odor", priority: "urgent", trade: "plumbing" },
  { id: "co", re: /\b(carbon monoxide|co alarm going off)\b/i, neutral: "reported carbon monoxide concern", priority: "urgent", trade: "hvac" },
  { id: "sparking", re: /\bspark(s|ing|ed|y)?\b/i, neutral: "reported sparking", priority: "urgent", trade: "electrical" },
  { id: "scorch", re: /\b(scorch(ed|ing| marks?)?|burn marks?|melted (outlet|switch|wire|wiring|plug|cover)|hot to the touch|smells? like burning|burning smell)\b/i, neutral: "reported scorch marks / heat damage", priority: "urgent", trade: "electrical" },
  { id: "shock", re: /\b(shocked (me|him|her|them|someone)|got (a )?shock(ed)?|electric(al)? shock)\b/i, neutral: "reported electrical shock", priority: "urgent", trade: "electrical" },
  { id: "knob_tube", re: /\bknob[- ]?(and|&|n|'n')[- ]?tube\b/i, neutral: "existing wiring (reported as knob-and-tube)", priority: "high", trade: "electrical" },
  { id: "aluminum_wiring", re: /\baluminum wir(e|ing)\b/i, neutral: "existing wiring (reported as aluminum)", priority: "high", trade: "electrical" },
  { id: "panel_brand", re: /\b(federal pacific|zinsco|fpe panel|stab[- ]lok)\b/i, neutral: "electrical panel (reported brand of concern)", priority: "high", trade: "electrical" },
  { id: "mold", re: /\b(black mou?ld|mou?ld(y)?|mildew(y)?)\b/i, neutral: "discoloration", priority: "high", trade: "restoration" },
  { id: "asbestos", re: /\basbestos\b/i, neutral: "suspect material", priority: "high", trade: "general" },
  { id: "lead", re: /\blead(?:[- ]based)? paint\b|\blead\b(?= (hazard|abatement|test))/i, neutral: "painted surfaces", priority: "high", trade: "general" },
  { id: "radon", re: /\bradon\b/i, neutral: "reported radon concern", priority: "high", trade: "general" },
  { id: "load_bearing", re: /\bload[- ]?bearing\b/i, neutral: "load-bearing status", priority: "high", trade: "general" },
  { id: "foundation", re: /\b(foundation (crack|cracks|cracking|is cracked|settl\w*|mov\w*|shift\w*)|crack(s|ed|ing)? in (the )?foundation|cracked foundation|foundation (wall )?(bowing|bowed|leaning))\b/i, neutral: "reported foundation crack", priority: "high", trade: "concrete" },
  { id: "structural", re: /\bstructural(ly)?\b/i, neutral: "reported condition", priority: "high", trade: "general" },
  { id: "sagging", re: /\bsag(s|ging|gy|ged)?\b/i, neutral: "reported sagging", priority: "high", trade: "general" },
  { id: "member_rot", re: /\b((rot|rotted|rotten|rotting|decay\w*)\b.{0,30}\b(joists?|beams?|sill( plate)?s?|rafters?|trusses|truss|headers?|studs?|posts?|subfloor|framing|ledger)|(joists?|beams?|sill( plate)?s?|rafters?|trusses|truss|headers?|studs?|subfloor|framing|ledger)\b.{0,20}\b(rot|rotted|rotten|rotting|decay\w*))\b/i, neutral: "reported deterioration", priority: "high", trade: "carpentry" },
  { id: "member_crack", re: /\b(cracked|broken|split) (beam|joist|truss|rafter|header|column)s?\b|\b(beam|joist|truss|rafter|header|column)s? (is |are )?(cracked|broken|split)\b/i, neutral: "reported damage to framing member", priority: "high", trade: "carpentry" },
  { id: "settlement", re: /\b(settlement|settling|bowing (basement )?wall|bowed (basement )?wall|leaning (chimney|wall))\b/i, neutral: "reported movement", priority: "high", trade: "general" },
];

export const SAFETY_FLAG_MESSAGE = "Recommend evaluation by a qualified professional";

/* ───────────── Priority ───────────── */

export const PRIORITY_PATTERNS: { re: RegExp; priority: Priority }[] = [
  { re: /\b(urgent(ly)?|asap|a\.s\.a\.p|as soon as possible|immediately|right away|emergency|right now)\b/i, priority: "urgent" },
  { re: /\b(high priority|top priority|priority one|first thing|important|priority)\b/i, priority: "high" },
  { re: /\b(low priority|eventually|when convenient|whenever|nice to have|optional|if (the )?budget allows|down the road|at some point|not urgent|no rush)\b/i, priority: "low" },
];
export const PRIORITY_RANK: Record<Priority, number> = { low: 0, normal: 1, high: 2, urgent: 3 };

/* ───────────── Number words ───────────── */

export const SMALL_NUMBERS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13,
  fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
};
export const TENS: Record<string, number> = { twenty: 20, thirty: 30, forty: 40, fourty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
export const ORDINALS: Record<string, number> = {
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10, "1st": 1, "2nd": 2, "3rd": 3, "4th": 4, "5th": 5, "6th": 6,
};
