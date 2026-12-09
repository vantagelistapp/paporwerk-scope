/**
 * System trade templates. Editable starting points — no prices, no certification, code-compliance
 * or engineering claims. Quantities are never pre-filled: items with a measurable unit are created
 * with quantity missing + a clarifying question.
 */
import type { ScopeCategory, Trade, UnitCode } from "@/lib/contracts/domain";

export interface TemplateItem {
  /** stable within a template */
  key: string;
  proposedAction: string;
  trade: Trade;
  category: ScopeCategory;
  unit: UnitCode | string | null;
  materialSpec?: string;
  laborDescription?: string;
  exclusions?: string;
  assumptions?: string;
  notes?: string;
  /**
   * Organization templates only: optional default unit prices (decimal strings) copied onto the
   * scope item when the template is applied. System templates never carry prices. Hidden from
   * anyone without `pricing.view` (field techs).
   */
  materialUnitCost?: string | null;
  laborUnitCost?: string | null;
}

/* ─────────── Library groups (the trade chips) ─────────── */

export const TEMPLATE_GROUPS = [
  { id: "roofing", label: "Roofing", trades: ["roofing"] },
  { id: "remodel", label: "Remodel & kitchen", trades: ["general", "demolition", "carpentry", "cabinetry", "countertops", "insulation", "appliances"] },
  { id: "bath", label: "Bath & tile", trades: ["tile"] },
  { id: "paint", label: "Painting", trades: ["painting"] },
  { id: "flooring", label: "Flooring", trades: ["flooring"] },
  { id: "drywall", label: "Drywall", trades: ["drywall"] },
  { id: "restoration", label: "Water, mold & fire", trades: ["restoration", "cleaning"] },
  { id: "plumbing", label: "Plumbing", trades: ["plumbing"] },
  { id: "electrical", label: "Electrical", trades: ["electrical"] },
  { id: "hvac", label: "HVAC", trades: ["hvac"] },
  { id: "doors_windows", label: "Windows & doors", trades: ["doors_windows"] },
  { id: "exterior", label: "Siding & gutters", trades: ["siding", "gutters"] },
  { id: "deck_fence", label: "Deck & fence", trades: ["decking", "fencing"] },
  { id: "concrete", label: "Concrete & masonry", trades: ["concrete", "masonry"] },
  { id: "landscaping", label: "Landscaping", trades: ["landscaping", "pest"] },
  { id: "make_ready", label: "Make-ready & upkeep", trades: ["turnover", "maintenance"] },
  { id: "punch", label: "Punch & inspection", trades: [] },
] as const satisfies readonly { id: string; label: string; trades: readonly Trade[] }[];
export type TemplateGroup = (typeof TEMPLATE_GROUPS)[number]["id"];
export const TEMPLATE_GROUP_IDS = TEMPLATE_GROUPS.map((g) => g.id) as TemplateGroup[];
export const groupLabel = (g: string) => TEMPLATE_GROUPS.find((x) => x.id === g)?.label ?? "Other";

/**
 * Version of the built-in catalogue below. Bump it whenever any system template's name, trade,
 * description or items change: rows are only rewritten when their stored version is lower, so an
 * older build (e.g. during a rolling deploy) can never roll the catalogue back.
 */
export const CATALOGUE_VERSION = 2;

export interface SystemTemplate {
  systemKey: string;
  name: string;
  trade: Trade;
  group: TemplateGroup;
  description: string;
  items: TemplateItem[];
}

type Row = [key: string, proposedAction: string, category: ScopeCategory, unit: UnitCode | null, extra?: Partial<TemplateItem>];
const tpl = (systemKey: string, name: string, trade: Trade, group: TemplateGroup, description: string, rows: Row[]): SystemTemplate => ({
  systemKey,
  name,
  trade,
  group,
  description,
  items: rows.map(([key, proposedAction, category, unit, extra]) => ({ key, proposedAction, trade: extra?.trade ?? trade, category, unit, ...extra })),
});

const PROTECT = "Protect adjacent finishes and flooring during work; clean work area daily.";
const HIDDEN = "Concealed conditions discovered after opening walls, floors or ceilings are not included.";
/** On every demolition / removal line. */
export const HAZMAT_EXCLUSION = "Testing for or abatement of asbestos- or lead-containing materials is not included.";
/** On permit-relevant lines (water heater, new circuits, HVAC equipment, framing, roof, siding, deck). */
export const PERMIT_EXCLUSION = "Permit and inspection fees not included unless listed.";
/** On every line that digs. */
export const UTILITIES_ASSUMPTION = "Underground utilities to be located (811) before digging.";
const join = (...parts: string[]) => parts.join(" ");

export const SYSTEM_TEMPLATES: SystemTemplate[] = [
  tpl("general_remodeling", "General remodel", "general", "remodel", "Common line items for a room or small-area remodel.", [
    ["protection", "Protect work area and adjacent finishes", "other", "ls", { assumptions: PROTECT }],
    ["demo_finishes", "Remove and dispose of existing finishes in work area", "remove", "sf", { trade: "demolition", exclusions: join(HIDDEN, HAZMAT_EXCLUSION) }],
    ["framing_mods", "Frame non-structural partition walls as shown", "install", "lf", { trade: "carpentry", exclusions: join("Changes to load-bearing walls or structural members are not included.", PERMIT_EXCLUSION) }],
    ["drywall_hang", "Hang, tape and finish drywall", "install", "sf", { trade: "drywall" }],
    ["trim_install", "Install interior trim and baseboard", "install", "lf", { trade: "carpentry" }],
    ["doors_install", "Install interior doors and hardware", "install", "ea", { trade: "doors_windows" }],
    ["paint_walls", "Prime and paint walls and ceilings", "paint", "sf", { trade: "painting" }],
    ["flooring_install", "Install new flooring", "install", "sf", { trade: "flooring" }],
    ["electrical_devices", "Replace switches, receptacles and cover plates", "replace", "ea", { trade: "electrical" }],
    ["fixtures", "Install owner-selected light fixtures", "install", "ea", { trade: "electrical", assumptions: "Fixtures supplied by owner unless noted." }],
    ["debris", "Haul away construction debris", "remove", "ls", { trade: "cleaning" }],
    ["final_clean", "Final construction clean of work area", "clean", "ls", { trade: "cleaning" }],
  ]),
  tpl("drywall", "Drywall repair & finish", "drywall", "drywall", "Drywall patching, replacement and finishing.", [
    ["patch_small", "Patch small holes and dents in drywall", "repair", "ea"],
    ["patch_large", "Cut out and patch damaged drywall section", "repair", "ea"],
    ["replace_sheets", "Remove and replace damaged drywall", "replace", "sf", { exclusions: join(HIDDEN, HAZMAT_EXCLUSION) }],
    ["hang_new", "Hang new drywall", "install", "sf"],
    ["tape_finish", "Tape, mud and sand drywall to a smooth finish", "repair", "sf"],
    ["nail_pops", "Reset nail pops and refinish", "repair", "ea"],
    ["corner_bead", "Replace damaged corner bead", "replace", "lf"],
    ["texture_match", "Texture repaired areas to blend with existing", "repair", "sf", { assumptions: "Texture blending is approximate; exact match to existing is not guaranteed." }],
    ["ceiling_repair", "Repair drywall ceiling", "repair", "sf"],
    ["prime_repairs", "Prime repaired drywall areas", "paint", "sf", { trade: "painting" }],
  ]),
  tpl("painting", "Interior painting", "painting", "paint", "Interior walls, ceilings, trim and doors.", [
    ["prep", "Prepare surfaces: fill holes, sand and caulk", "repair", "sf"],
    ["walls", "Paint walls (two coats)", "paint", "sf", { materialSpec: "Paint product and sheen per owner selection." }],
    ["ceilings", "Paint ceilings", "paint", "sf"],
    ["trim", "Paint trim and baseboard", "paint", "lf"],
    ["doors", "Paint interior doors and frames", "paint", "ea"],
    ["cabinets", "Paint cabinet doors and boxes", "paint", "ea"],
    ["spot_prime", "Spot prime stains and repairs", "paint", "sf", { assumptions: "Stain-blocking primer on visible stains only." }],
    ["protection", "Mask and protect floors, fixtures and furnishings", "other", "ls", { exclusions: "Moving heavy furniture is not included unless noted." }],
  ]),
  tpl("flooring", "Flooring", "flooring", "flooring", "Flooring removal and installation.", [
    ["remove_existing", "Remove and dispose of existing flooring", "remove", "sf", { exclusions: HAZMAT_EXCLUSION }],
    ["subfloor_prep", "Prepare subfloor: scrape, patch and level as needed", "repair", "sf", { exclusions: "Subfloor replacement is not included unless listed." }],
    ["underlayment", "Install underlayment", "install", "sf"],
    ["lvp", "Install luxury vinyl plank flooring", "install", "sf", { materialSpec: "Product per owner selection." }],
    ["carpet", "Install carpet and pad", "install", "sf"],
    ["tile_floor", "Install tile flooring", "install", "sf", { trade: "tile" }],
    ["hardwood_refinish", "Sand and refinish hardwood floors", "repair", "sf"],
    ["transitions", "Install transition strips", "install", "ea"],
    ["baseboard_reset", "Remove and reinstall baseboard and shoe molding", "install", "lf", { trade: "carpentry" }],
    ["door_trim", "Trim doors for new floor height", "repair", "ea", { trade: "doors_windows" }],
    ["furniture", "Move and replace furniture in work area", "other", "ls"],
  ]),
  tpl("roofing", "Roof replacement", "roofing", "roofing", "Shingle roof tear-off and replacement, with common repair items.", [
    ["tear_off", "Tear off and dispose of existing roofing", "remove", "sq", { exclusions: HAZMAT_EXCLUSION }],
    ["deck_repair", "Replace damaged roof decking", "replace", "sf", { assumptions: "Quantity of deck replacement confirmed after tear-off." }],
    ["underlayment", "Install synthetic underlayment", "install", "sq"],
    ["ice_water", "Install ice and water shield at eaves and valleys", "install", "lf"],
    ["drip_edge", "Install drip edge", "install", "lf"],
    ["starter_course", "Install starter course at eaves and rakes", "install", "lf"],
    ["shingles", "Install architectural shingles", "install", "sq", { materialSpec: "Shingle line and color per owner selection.", exclusions: PERMIT_EXCLUSION }],
    ["hip_ridge_cap", "Install hip and ridge cap shingles", "install", "lf"],
    ["flashing", "Replace step and counter flashing", "replace", "lf"],
    ["pipe_boots", "Replace plumbing vent pipe boots", "replace", "ea"],
    ["ridge_vent", "Install ridge vent", "install", "lf"],
    ["leak_repair", "Repair roof leak area", "repair", "ea"],
    ["cleanup", "Magnetic nail sweep and debris cleanup", "clean", "ls", { trade: "cleaning" }],
  ]),
  tpl("plumbing", "Plumbing service", "plumbing", "plumbing", "Fixture and piping work.", [
    ["toilet_replace", "Replace toilet", "replace", "ea"],
    ["toilet_rebuild", "Replace toilet fill valve and flapper", "repair", "ea"],
    ["faucet_replace", "Replace faucet", "replace", "ea"],
    ["supply_lines", "Replace supply lines and shutoff valves", "replace", "ea"],
    ["p_trap", "Replace sink drain and P-trap", "replace", "ea"],
    ["clear_drain", "Clear slow or clogged drain", "repair", "ea"],
    ["water_heater", "Replace water heater", "replace", "ea", { exclusions: join("Venting or gas line modifications beyond like-for-like are not included.", PERMIT_EXCLUSION) }],
    ["shower_valve", "Replace shower valve cartridge and trim", "replace", "ea"],
    ["leak_repair", "Locate and repair visible plumbing leak", "repair", "ea", { exclusions: HIDDEN }],
    ["hose_bib", "Replace exterior hose bib", "replace", "ea"],
    ["disposal", "Replace garbage disposal", "replace", "ea", { trade: "appliances" }],
  ]),
  tpl("electrical", "Electrical service", "electrical", "electrical", "Device, fixture and circuit work. Work to be performed by appropriately qualified personnel.", [
    ["receptacles", "Replace receptacles", "replace", "ea"],
    ["gfci", "Install GFCI receptacles at wet locations", "install", "ea"],
    ["switches", "Replace switches", "replace", "ea"],
    ["cover_plates", "Replace cover plates", "replace", "ea"],
    ["fixtures", "Replace light fixtures", "replace", "ea"],
    ["ceiling_fan", "Install ceiling fan on existing box", "install", "ea", { assumptions: "Existing box to be verified fan-rated; a fan-rated box is an added cost if needed." }],
    ["smoke_co", "Replace smoke and CO alarms", "replace", "ea"],
    ["bath_fan", "Replace bathroom exhaust fan", "replace", "ea"],
    ["dedicated_circuit", "Run new dedicated circuit", "install", "ea", { exclusions: join("Panel upgrades are not included.", PERMIT_EXCLUSION) }],
    ["troubleshoot", "Troubleshoot non-working circuit", "inspect", "hr"],
  ]),
  tpl("hvac", "HVAC service", "hvac", "hvac", "Heating and cooling service and replacement.", [
    ["service_furnace", "Service furnace", "maintain", "ea"],
    ["service_ac", "Service air conditioning system", "maintain", "ea"],
    ["filters", "Replace HVAC filters", "replace", "ea"],
    ["thermostat", "Replace thermostat", "replace", "ea"],
    ["registers", "Replace supply registers and return grilles", "replace", "ea"],
    ["duct_repair", "Repair or reseal accessible ductwork", "repair", "lf"],
    ["condensate", "Clear condensate line", "maintain", "ea"],
    ["dryer_vent", "Clean dryer vent", "clean", "ea"],
    ["equipment_replace", "Replace HVAC equipment", "replace", "ea", { exclusions: join("Electrical or gas modifications beyond like-for-like are not included.", PERMIT_EXCLUSION) }],
  ]),
  tpl("doors_windows", "Windows & doors", "doors_windows", "doors_windows", "Door and window repair and replacement.", [
    ["interior_door", "Replace interior door slab", "replace", "ea"],
    ["prehung_door", "Replace prehung interior door", "replace", "ea"],
    ["entry_door", "Replace exterior entry door", "replace", "ea"],
    ["hardware", "Replace door hardware", "replace", "ea"],
    ["adjust_doors", "Adjust doors to close and latch", "repair", "ea"],
    ["weatherstrip", "Replace door weatherstripping and sweep", "replace", "ea"],
    ["window_replace", "Replace window", "replace", "ea"],
    ["glass", "Replace window glass", "replace", "ea"],
    ["screens", "Replace or rescreen window screens", "repair", "ea"],
    ["blinds", "Replace window blinds", "replace", "ea"],
    ["caulk_exterior", "Caulk exterior window and door perimeters", "repair", "lf"],
  ]),
  tpl("fencing", "Fence", "fencing", "deck_fence", "Fence and gate repair and installation.", [
    ["remove_fence", "Remove and dispose of existing fence", "remove", "lf", { exclusions: HAZMAT_EXCLUSION }],
    ["install_fence", "Install new fence", "install", "lf", { assumptions: join("Property line and fence location to be identified by owner.", UTILITIES_ASSUMPTION) }],
    ["replace_posts", "Replace fence posts", "replace", "ea", { assumptions: UTILITIES_ASSUMPTION }],
    ["replace_pickets", "Replace damaged pickets", "replace", "ea"],
    ["replace_panels", "Replace fence panels", "replace", "ea"],
    ["gate", "Repair or rehang gate", "repair", "ea"],
    ["gate_hardware", "Replace gate hinges and latch", "replace", "ea"],
    ["stain_seal", "Stain or seal fence", "paint", "lf", { trade: "painting" }],
  ]),
  tpl("concrete", "Concrete & masonry", "concrete", "concrete", "Flatwork repair and replacement, plus common brick and block repairs.", [
    ["remove_slab", "Remove and dispose of existing concrete", "remove", "sf", { exclusions: HAZMAT_EXCLUSION, assumptions: UTILITIES_ASSUMPTION }],
    ["grade_compact", "Grade and compact base", "install", "sf", { assumptions: UTILITIES_ASSUMPTION }],
    ["forms", "Form new slab or walkway", "install", "lf"],
    ["pour_slab", "Place and finish concrete slab", "install", "sf"],
    ["pour_walk", "Place and finish concrete walkway", "install", "sf"],
    ["steps", "Repair concrete steps", "repair", "ea"],
    ["crack_fill", "Fill cracks in flatwork", "repair", "lf", { exclusions: "Evaluation of foundation or structural cracking is not included." }],
    ["seal", "Clean and seal concrete surface", "maintain", "sf"],
    ["tuckpoint", "Rake out and repoint deteriorated mortar joints", "repair", "sf", { trade: "masonry", assumptions: "Mortar color blended to existing as closely as practical; exact match is not guaranteed." }],
    ["brick_replace", "Remove and replace damaged brick or block units", "replace", "ea", { trade: "masonry" }],
    ["cap_repair", "Repair masonry wall cap or chimney crown", "repair", "ea", { trade: "masonry", exclusions: "Chimney flue evaluation and liner work are not included." }],
  ]),
  tpl("landscaping", "Landscaping", "landscaping", "landscaping", "Grounds clean-up and planting.", [
    ["cleanup", "Yard clean-up and debris removal", "clean", "ls"],
    ["mow_edge", "Mow, trim and edge lawn", "maintain", "ls"],
    ["prune", "Prune shrubs and hedges", "maintain", "ea"],
    ["tree_trim", "Trim trees away from structure", "maintain", "ea"],
    ["mulch", "Install mulch in beds", "install", "cy"],
    ["sod", "Install sod", "install", "sf"],
    ["plants", "Install plants", "install", "ea"],
    ["weed", "Weed planting beds", "maintain", "ls"],
    ["irrigation", "Repair irrigation heads", "repair", "ea"],
    ["grading", "Regrade soil to slope away from foundation", "repair", "sf", { assumptions: UTILITIES_ASSUMPTION }],
  ]),
  tpl("property_maintenance", "Property maintenance", "maintenance", "make_ready", "Recurring maintenance checklist.", [
    ["smoke_test", "Test smoke and CO alarms; replace batteries", "maintain", "ea", { trade: "electrical" }],
    ["hvac_filter", "Replace HVAC filters", "replace", "ea", { trade: "hvac" }],
    ["gutters", "Clean gutters and downspouts", "clean", "lf", { trade: "gutters" }],
    ["caulk", "Recaulk tubs, showers and sinks", "repair", "lf", { trade: "tile" }],
    ["plumbing_check", "Check under-sink plumbing for visible leaks", "inspect", "ea", { trade: "plumbing" }],
    ["doors_adjust", "Adjust and lubricate doors, locks and hinges", "maintain", "ea", { trade: "doors_windows" }],
    ["water_heater_flush", "Flush water heater", "maintain", "ea", { trade: "plumbing" }],
    ["dryer_vent", "Clean dryer vent", "clean", "ea", { trade: "hvac" }],
    ["exterior_walk", "Walk exterior and note visible deficiencies", "inspect", "ls"],
    ["pest", "Exterior pest treatment by a licensed pesticide applicator", "maintain", "ls", { trade: "pest" }],
  ]),
  tpl("restoration", "Water damage mitigation & rebuild", "restoration", "restoration", "Water extraction, drying and rebuild of affected areas. Hazardous-material evaluation by qualified professionals.", [
    ["evaluate", "Evaluate affected area — recommend qualified professional assessment where discoloration or hazards are suspected", "inspect", "ls"],
    ["extract", "Extract standing water", "clean", "sf", { exclusions: "Category 3 (sewage/contaminated) water handling is priced separately." }],
    ["remove_wet", "Remove and dispose of wet drywall and insulation", "remove", "sf", { trade: "demolition", exclusions: HAZMAT_EXCLUSION }],
    ["remove_flooring", "Remove and dispose of affected flooring", "remove", "sf", { trade: "demolition", exclusions: HAZMAT_EXCLUSION }],
    ["drying", "Set drying equipment and monitor moisture", "maintain", "day"],
    ["clean_treat", "Clean affected framing surfaces and apply EPA-registered antimicrobial where specified", "clean", "sf"],
    ["rebuild_drywall", "Replace drywall in affected area", "replace", "sf", { trade: "drywall" }],
    ["rebuild_insulation", "Replace insulation in affected area", "replace", "sf", { trade: "insulation" }],
    ["paint", "Prime and paint restored areas", "paint", "sf", { trade: "painting" }],
    ["contents", "Move and protect contents", "other", "ls"],
  ]),
  tpl("property_turnover", "Make-ready / unit turnover", "turnover", "make_ready", "Unit turn / make-ready between occupants.", [
    ["rekey", "Rekey entry locks", "maintain", "ea"],
    ["paint_unit", "Paint unit walls", "paint", "sf", { trade: "painting" }],
    ["touch_up", "Touch up paint", "paint", "ls", { trade: "painting" }],
    ["patch_walls", "Patch nail holes and wall damage", "repair", "ea", { trade: "drywall" }],
    ["carpet_clean", "Clean carpets", "clean", "sf", { trade: "cleaning" }],
    ["carpet_replace", "Replace carpet", "replace", "sf", { trade: "flooring" }],
    ["bulbs", "Replace burned-out bulbs", "replace", "ea", { trade: "electrical" }],
    ["smoke_alarms", "Test smoke and CO alarms", "inspect", "ea", { trade: "electrical" }],
    ["appliances", "Clean and check appliances", "clean", "ea", { trade: "appliances" }],
    ["blinds", "Replace damaged blinds", "replace", "ea", { trade: "doors_windows" }],
    ["caulk", "Recaulk tub, shower and sinks", "repair", "lf", { trade: "tile" }],
    ["deep_clean", "Deep clean unit", "clean", "ls", { trade: "cleaning" }],
    ["trash_out", "Remove left-behind items and trash", "remove", "ls", { trade: "cleaning" }],
  ]),
  tpl("kitchen_remodel", "Kitchen remodel", "general", "remodel", "Cabinets, countertops, backsplash, fixtures and finishes for a kitchen remodel. Selections by owner unless noted.", [
    ["protection", "Protect adjacent rooms, flooring and access path; set up dust barrier", "other", "ls", { assumptions: PROTECT }],
    ["demo_cabinets", "Remove and dispose of existing cabinets and countertops", "remove", "lf", { trade: "demolition", exclusions: join(HIDDEN, HAZMAT_EXCLUSION) }],
    ["demo_backsplash", "Remove existing backsplash and prepare wall surface", "remove", "sf", { trade: "demolition", exclusions: HAZMAT_EXCLUSION }],
    ["disconnect", "Disconnect and reconnect sink, dishwasher and appliances", "other", "ls", { trade: "plumbing", exclusions: "Relocating gas, water or drain lines is not included unless listed." }],
    ["base_cabinets", "Install base cabinets", "install", "lf", { trade: "cabinetry", materialSpec: "Cabinet line, finish and hardware per owner selection." }],
    ["wall_cabinets", "Install wall cabinets", "install", "lf", { trade: "cabinetry" }],
    ["cabinet_hardware", "Install cabinet pulls and knobs", "install", "ea", { trade: "cabinetry" }],
    ["countertops", "Template and install countertops", "install", "sf", { trade: "countertops", assumptions: "Final countertop area confirmed at fabricator template." }],
    ["sink_faucet", "Install kitchen sink, faucet and drain", "install", "ea", { trade: "plumbing" }],
    ["backsplash", "Install tile backsplash", "install", "sf", { trade: "tile" }],
    ["under_cabinet_lights", "Install under-cabinet lighting", "install", "lf", { trade: "electrical" }],
    ["receptacles", "Replace countertop receptacles, with GFCI devices per local code as adopted", "replace", "ea", { trade: "electrical" }],
    ["appliances", "Set owner-supplied appliances", "install", "ea", { trade: "appliances", assumptions: "Appliances supplied by owner and delivered to site." }],
    ["drywall_patch", "Patch and finish drywall after demolition", "repair", "sf", { trade: "drywall" }],
    ["paint", "Prime and paint kitchen walls and ceiling", "paint", "sf", { trade: "painting" }],
    ["flooring", "Install new kitchen flooring", "install", "sf", { trade: "flooring" }],
    ["final_clean", "Haul debris and final clean", "clean", "ls", { trade: "cleaning" }],
  ]),
  tpl("bathroom_remodel", "Bathroom remodel", "general", "bath", "Tub/shower, vanity, toilet, tile and finishes for a bathroom remodel. Selections by owner unless noted.", [
    ["protection", "Protect adjacent rooms and access path; set up dust barrier", "other", "ls", { assumptions: PROTECT }],
    ["demo", "Remove and dispose of existing fixtures, tile and finishes", "remove", "sf", { trade: "demolition", exclusions: join(HIDDEN, HAZMAT_EXCLUSION) }],
    ["subfloor", "Repair damaged subfloor in bathroom", "repair", "sf", { trade: "carpentry", assumptions: "Extent confirmed after demolition." }],
    ["tub_shower", "Install new tub or shower base", "install", "ea", { trade: "plumbing" }],
    ["shower_valve", "Replace shower valve and trim", "replace", "ea", { trade: "plumbing" }],
    ["backer_board", "Install cement board and waterproofing membrane at wet walls", "install", "sf", { trade: "tile", materialSpec: "Waterproofing system per manufacturer instructions." }],
    ["wall_tile", "Install shower wall tile", "install", "sf", { trade: "tile" }],
    ["floor_tile", "Install bathroom floor tile", "install", "sf", { trade: "tile" }],
    ["vanity", "Install vanity, top and faucet", "install", "ea", { trade: "cabinetry" }],
    ["toilet", "Install toilet", "install", "ea", { trade: "plumbing" }],
    ["exhaust_fan", "Replace exhaust fan", "replace", "ea", { trade: "electrical" }],
    ["gfci", "Install GFCI receptacle at vanity", "install", "ea", { trade: "electrical" }],
    ["accessories", "Install mirror, towel bars and accessories", "install", "ea", { trade: "carpentry" }],
    ["glass", "Install shower door or glass enclosure", "install", "ea", { trade: "doors_windows" }],
    ["paint", "Prime and paint bathroom walls and ceiling", "paint", "sf", { trade: "painting" }],
    ["caulk_clean", "Caulk fixtures and final clean", "clean", "ls", { trade: "cleaning" }],
  ]),
  tpl("tile", "Tile installation & repair", "tile", "bath", "Floor and wall tile installation, regrout and repair.", [
    ["remove_tile", "Remove and dispose of existing tile", "remove", "sf", { trade: "demolition", exclusions: HAZMAT_EXCLUSION }],
    ["prep", "Prepare substrate: patch and flatten as needed", "repair", "sf"],
    ["backer", "Install tile backer board", "install", "sf"],
    ["floor_tile", "Install floor tile", "install", "sf", { materialSpec: "Tile, grout color and pattern per owner selection." }],
    ["wall_tile", "Install wall tile", "install", "sf"],
    ["trim_pieces", "Install tile edge trim or bullnose", "install", "lf"],
    ["replace_broken", "Replace cracked or loose tiles", "replace", "ea", { assumptions: "Matching replacement tile supplied by owner or sourced as close as practical." }],
    ["regrout", "Remove and replace failed grout", "repair", "sf"],
    ["seal_grout", "Seal grout", "maintain", "sf"],
    ["caulk", "Recaulk changes of plane and fixture joints", "repair", "lf"],
  ]),
  tpl("exterior_painting", "Exterior painting", "painting", "paint", "Exterior body, trim, doors and decks.", [
    ["wash", "Pressure wash exterior surfaces", "clean", "sf"],
    ["scrape", "Scrape and sand loose or peeling paint", "repair", "sf", { exclusions: "Pre-1978 homes: lead-safe work practices by an RRP-certified firm are required where applicable and priced separately." }],
    ["caulk", "Caulk gaps at trim, windows and penetrations", "repair", "lf"],
    ["wood_repair", "Replace minor rotted trim pieces before painting", "replace", "lf", { trade: "carpentry", assumptions: "Extent confirmed after scraping." }],
    ["prime", "Spot prime bare wood and repairs", "paint", "sf"],
    ["body", "Paint exterior siding (two coats)", "paint", "sf", { materialSpec: "Exterior paint product and colors per owner selection." }],
    ["trim", "Paint exterior trim, fascia and soffit", "paint", "lf"],
    ["doors", "Paint exterior doors", "paint", "ea"],
    ["shutters", "Paint shutters", "paint", "ea"],
    ["protect", "Mask windows, fixtures and landscaping; clean up daily", "other", "ls"],
  ]),
  tpl("mold_remediation", "Mold remediation scope", "restoration", "restoration", "Containment, removal and cleaning of visibly affected materials, following the IICRC S520 approach. State or local mold licensing may apply. Testing, sampling and post-work verification by an independent party are not included.", [
    ["visual_review", "Document visibly affected areas with photos and moisture readings", "inspect", "ls", { assumptions: "Visual and moisture-meter observations only; no sampling or laboratory testing." }],
    ["moisture_source", "Identify and note the apparent moisture source for repair", "inspect", "ls", { exclusions: "Repair of the moisture source is listed separately or by others." }],
    ["containment", "Set up containment with poly sheeting and zipper door", "install", "sf"],
    ["air_scrubber", "Run HEPA air filtration device during work", "maintain", "day"],
    ["ppe", "Personal protective equipment for workers", "other", "ls"],
    ["remove_drywall", "Remove and bag affected drywall", "remove", "sf", { trade: "demolition", exclusions: join(HIDDEN, HAZMAT_EXCLUSION) }],
    ["remove_insulation", "Remove and bag affected insulation", "remove", "sf", { trade: "demolition", exclusions: HAZMAT_EXCLUSION }],
    ["hepa_vac", "HEPA vacuum other exposed surfaces in the work area", "clean", "sf"],
    ["clean_framing", "HEPA vacuum and damp-wipe exposed framing; antimicrobial only where specified", "clean", "sf"],
    ["sand_framing", "Sand or wire-brush stained framing where needed", "repair", "sf"],
    ["encapsulant", "Apply encapsulant coating to cleaned framing", "paint", "sf"],
    ["dispose", "Dispose of removed materials", "remove", "ls"],
    ["rebuild", "Replace insulation and drywall after cleaning, once the moisture source is corrected and materials are confirmed dry", "replace", "sf", { trade: "drywall" }],
  ]),
  tpl("fire_smoke_cleanup", "Fire & smoke cleanup", "restoration", "restoration", "Soot and smoke odor cleanup and replacement of damaged finishes. Structural evaluation by qualified professionals.", [
    ["board_up", "Board up openings and secure property", "install", "ea", { trade: "carpentry" }],
    ["contents", "Pack out, inventory and store salvageable contents", "other", "ls", { exclusions: "Cleaning or restoration of contents is not included unless listed." }],
    ["remove_charred", "Remove and dispose of charred and unsalvageable materials", "remove", "sf", { trade: "demolition", exclusions: join("Replacement of structural framing is not included; evaluation by a qualified professional is recommended.", HAZMAT_EXCLUSION) }],
    ["dry_sponge", "Dry-sponge soot from walls and ceilings", "clean", "sf", { trade: "cleaning" }],
    ["wet_clean", "Wash walls, ceilings and trim with degreasing cleaner", "clean", "sf", { trade: "cleaning" }],
    ["hvac_clean", "Clean HVAC registers and accessible ductwork", "clean", "ea", { trade: "hvac" }],
    ["deodorize", "Deodorize affected rooms (thermal fog or hydroxyl)", "clean", "day", { assumptions: "Odor reduction varies with materials and exposure; results are not guaranteed." }],
    ["seal", "Apply odor-sealing primer to cleaned surfaces", "paint", "sf", { trade: "painting" }],
    ["insulation", "Replace smoke-affected attic insulation", "replace", "sf", { trade: "insulation" }],
    ["drywall", "Replace damaged drywall", "replace", "sf", { trade: "drywall" }],
    ["paint", "Paint restored rooms", "paint", "sf", { trade: "painting" }],
    ["final_clean", "Final clean", "clean", "ls", { trade: "cleaning" }],
  ]),
  tpl("siding", "Siding", "siding", "exterior", "Siding repair and replacement.", [
    ["remove_siding", "Remove and dispose of existing siding", "remove", "sf", { exclusions: join(HIDDEN, HAZMAT_EXCLUSION) }],
    ["sheathing", "Replace damaged wall sheathing", "replace", "sf", { trade: "carpentry", assumptions: "Extent confirmed after siding removal." }],
    ["wrap", "Install house wrap and flashing tape at openings", "install", "sf"],
    ["siding_install", "Install new siding", "install", "sf", { materialSpec: "Siding product, profile and color per owner selection.", exclusions: PERMIT_EXCLUSION }],
    ["trim", "Install exterior trim and corner boards", "install", "lf"],
    ["soffit_fascia", "Replace soffit and fascia", "replace", "lf"],
    ["repair_panels", "Replace damaged siding pieces", "replace", "sf", { assumptions: "Closest available match to existing profile and color." }],
    ["caulk", "Caulk and seal siding penetrations", "repair", "lf"],
  ]),
  tpl("gutters", "Gutters & downspouts", "gutters", "exterior", "Gutter cleaning, repair and replacement.", [
    ["clean", "Clean gutters and flush downspouts", "clean", "lf"],
    ["remove", "Remove and dispose of existing gutters", "remove", "lf"],
    ["install", "Install seamless aluminum gutters", "install", "lf", { materialSpec: "Gutter size and color per owner selection." }],
    ["downspouts", "Install downspouts", "install", "lf"],
    ["extensions", "Install downspout extensions or splash blocks", "install", "ea"],
    ["guards", "Install gutter guards", "install", "lf"],
    ["reseal", "Reseal leaking gutter seams and end caps", "repair", "ea"],
    ["rehang", "Re-pitch and re-fasten sagging gutters", "repair", "lf"],
  ]),
  tpl("deck", "Deck", "decking", "deck_fence", "Deck repair, refinishing and replacement.", [
    ["remove_boards", "Remove and dispose of existing deck boards", "remove", "sf", { exclusions: HAZMAT_EXCLUSION }],
    ["framing_review", "Note visibly deteriorated joists, ledger or posts for repair", "inspect", "ls", { exclusions: "Structural evaluation and design are not included; consult a qualified professional where framing is in question." }],
    ["replace_joists", "Replace damaged joists in kind", "replace", "ea", { trade: "carpentry" }],
    ["footings", "Install or replace deck post footings", "install", "ea", { assumptions: UTILITIES_ASSUMPTION, exclusions: PERMIT_EXCLUSION }],
    ["decking", "Install new deck boards", "install", "sf", { materialSpec: "Decking product and color per owner selection.", exclusions: PERMIT_EXCLUSION }],
    ["railing", "Install deck railing", "install", "lf"],
    ["stairs", "Rebuild deck stairs", "replace", "ea"],
    ["replace_boards", "Replace damaged deck boards", "replace", "ea"],
    ["fasteners", "Reset popped nails and screws", "repair", "sf"],
    ["wash", "Clean and brighten deck surface", "clean", "sf", { trade: "cleaning" }],
    ["stain", "Stain or seal deck", "paint", "sf", { trade: "painting" }],
  ]),
  tpl("punch_list", "Punch list & final walk", "general", "punch", "Common close-out items found on a final walkthrough.", [
    ["paint_touchup", "Touch up paint scuffs and dings", "paint", "ea", { trade: "painting" }],
    ["drywall_dings", "Repair drywall dings and nail pops", "repair", "ea", { trade: "drywall" }],
    ["caulk_gaps", "Caulk open gaps at trim, counters and tubs", "repair", "lf", { trade: "carpentry" }],
    ["adjust_doors", "Adjust doors and hardware to close and latch", "repair", "ea", { trade: "doors_windows" }],
    ["cabinet_adjust", "Adjust cabinet doors and drawers", "repair", "ea", { trade: "cabinetry" }],
    ["cover_plates", "Install missing cover plates", "install", "ea", { trade: "electrical" }],
    ["fixture_check", "Test fixtures, faucets and drains; note any issues", "inspect", "ls", { trade: "plumbing" }],
    ["labels", "Remove stickers and labels from fixtures and windows", "clean", "ls", { trade: "cleaning" }],
    ["final_clean", "Final clean", "clean", "ls", { trade: "cleaning" }],
    ["walkthrough", "Walk the job with the owner and record remaining items", "inspect", "ls"],
  ]),
  tpl("condition_walkthrough", "Condition walkthrough checklist", "general", "punch", "Room-by-room visual walkthrough for move-in or move-out notes. Visual observations only — not a licensed home inspection.", [
    ["exterior", "Note visible condition of roof covering, siding, gutters and grading", "inspect", "ls"],
    ["entries", "Check entry doors, locks and weatherstripping", "inspect", "ea", { trade: "doors_windows" }],
    ["windows", "Check window operation, glass and screens", "inspect", "ea", { trade: "doors_windows" }],
    ["walls_ceilings", "Note visible wall and ceiling damage or staining", "inspect", "ls", { trade: "drywall" }],
    ["flooring", "Note flooring wear and damage", "inspect", "ls", { trade: "flooring" }],
    ["plumbing", "Run fixtures and check under sinks for visible leaks", "inspect", "ea", { trade: "plumbing" }],
    ["water_heater", "Note water heater age and visible condition", "inspect", "ea", { trade: "plumbing" }],
    ["electrical", "Test accessible receptacles, switches and GFCI devices", "inspect", "ea", { trade: "electrical" }],
    ["alarms", "Test smoke and CO alarms", "inspect", "ea", { trade: "electrical" }],
    ["hvac", "Run heating and cooling; note filter condition", "inspect", "ea", { trade: "hvac" }],
    ["appliances", "Run appliances and note condition", "inspect", "ea", { trade: "appliances" }],
  ]),
];

/** Units that need a measured/counted quantity before pricing (lump-sum does not). */
export function unitNeedsQuantity(unit: string | null | undefined): boolean {
  return !!unit && unit !== "ls";
}

/** Library group for a template: system templates carry one; org templates follow their source or trade. */
export function templateGroup(t: { systemKey?: string | null; sourceSystemKey?: string | null; trade: string }): TemplateGroup {
  const key = t.systemKey ?? t.sourceSystemKey;
  const sys = key ? SYSTEM_TEMPLATES.find((x) => x.systemKey === key) : undefined;
  if (sys) return sys.group;
  return TEMPLATE_GROUPS.find((g) => (g.trades as readonly string[]).includes(t.trade))?.id ?? "remodel";
}

/** JSON with object keys sorted, so content read back from jsonb compares equal to the source. */
export function canonicalJson(v: unknown): string {
  const norm = (x: unknown): unknown => {
    if (Array.isArray(x)) return x.map(norm);
    if (x && typeof x === "object") {
      return Object.fromEntries(Object.entries(x as Record<string, unknown>).filter(([, val]) => val !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, val]) => [k, norm(val)]));
    }
    return x;
  };
  return JSON.stringify(norm(v));
}
