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
}

export interface SystemTemplate {
  systemKey: string;
  name: string;
  trade: Trade;
  description: string;
  items: TemplateItem[];
}

type Row = [key: string, proposedAction: string, category: ScopeCategory, unit: UnitCode | null, extra?: Partial<TemplateItem>];
const tpl = (systemKey: string, name: string, trade: Trade, description: string, rows: Row[]): SystemTemplate => ({
  systemKey,
  name,
  trade,
  description,
  items: rows.map(([key, proposedAction, category, unit, extra]) => ({ key, proposedAction, trade: extra?.trade ?? trade, category, unit, ...extra })),
});

const PROTECT = "Protect adjacent finishes and flooring during work; clean work area daily.";
const HIDDEN = "Concealed conditions discovered after opening walls, floors or ceilings are not included.";

export const SYSTEM_TEMPLATES: SystemTemplate[] = [
  tpl("general_remodeling", "General remodeling", "general", "Common line items for a room or small-area remodel.", [
    ["protection", "Protect work area and adjacent finishes", "other", "ls", { assumptions: PROTECT }],
    ["demo_finishes", "Remove and dispose of existing finishes in work area", "remove", "sf", { trade: "demolition", exclusions: HIDDEN }],
    ["framing_mods", "Frame non-structural partition walls as shown", "install", "lf", { trade: "carpentry", exclusions: "Changes to load-bearing walls or structural members are not included." }],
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
  tpl("drywall", "Drywall", "drywall", "Drywall patching, replacement and finishing.", [
    ["patch_small", "Patch small holes and dents in drywall", "repair", "ea"],
    ["patch_large", "Cut out and patch damaged drywall section", "repair", "ea"],
    ["replace_sheets", "Remove and replace damaged drywall", "replace", "sf", { exclusions: HIDDEN }],
    ["hang_new", "Hang new drywall", "install", "sf"],
    ["tape_finish", "Tape, mud and sand drywall to a smooth finish", "repair", "sf"],
    ["nail_pops", "Reset nail pops and refinish", "repair", "ea"],
    ["corner_bead", "Replace damaged corner bead", "replace", "lf"],
    ["texture_match", "Texture repaired areas to blend with existing", "repair", "sf", { assumptions: "Texture blending is approximate; exact match to existing is not guaranteed." }],
    ["ceiling_repair", "Repair drywall ceiling", "repair", "sf"],
    ["prime_repairs", "Prime repaired drywall areas", "paint", "sf", { trade: "painting" }],
  ]),
  tpl("painting", "Painting", "painting", "Interior and exterior painting.", [
    ["prep", "Prepare surfaces: fill holes, sand and caulk", "repair", "sf"],
    ["walls", "Paint walls (two coats)", "paint", "sf", { materialSpec: "Paint product and sheen per owner selection." }],
    ["ceilings", "Paint ceilings", "paint", "sf"],
    ["trim", "Paint trim and baseboard", "paint", "lf"],
    ["doors", "Paint interior doors and frames", "paint", "ea"],
    ["cabinets", "Paint cabinet doors and boxes", "paint", "ea"],
    ["spot_prime", "Spot prime stains and repairs", "paint", "sf", { assumptions: "Stain-blocking primer on visible stains only." }],
    ["exterior_body", "Paint exterior siding", "paint", "sf"],
    ["exterior_trim", "Paint exterior trim", "paint", "lf"],
    ["protection", "Mask and protect floors, fixtures and furnishings", "other", "ls", { exclusions: "Moving heavy furniture is not included unless noted." }],
  ]),
  tpl("flooring", "Flooring", "flooring", "Flooring removal and installation.", [
    ["remove_existing", "Remove and dispose of existing flooring", "remove", "sf"],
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
  tpl("roofing", "Roofing", "roofing", "Roof repair and replacement.", [
    ["tear_off", "Tear off and dispose of existing roofing", "remove", "sq"],
    ["deck_repair", "Replace damaged roof decking", "replace", "sf", { assumptions: "Quantity of deck replacement confirmed after tear-off." }],
    ["underlayment", "Install synthetic underlayment", "install", "sq"],
    ["ice_water", "Install ice and water shield at eaves and valleys", "install", "lf"],
    ["drip_edge", "Install drip edge", "install", "lf"],
    ["shingles", "Install architectural shingles", "install", "sq", { materialSpec: "Shingle line and color per owner selection." }],
    ["flashing", "Replace step and counter flashing", "replace", "lf"],
    ["pipe_boots", "Replace plumbing vent pipe boots", "replace", "ea"],
    ["ridge_vent", "Install ridge vent", "install", "lf"],
    ["leak_repair", "Repair roof leak area", "repair", "ea"],
    ["cleanup", "Magnetic nail sweep and debris cleanup", "clean", "ls", { trade: "cleaning" }],
  ]),
  tpl("plumbing", "Plumbing", "plumbing", "Fixture and piping work.", [
    ["toilet_replace", "Replace toilet", "replace", "ea"],
    ["toilet_rebuild", "Replace toilet fill valve and flapper", "repair", "ea"],
    ["faucet_replace", "Replace faucet", "replace", "ea"],
    ["supply_lines", "Replace supply lines and shutoff valves", "replace", "ea"],
    ["p_trap", "Replace sink drain and P-trap", "replace", "ea"],
    ["clear_drain", "Clear slow or clogged drain", "repair", "ea"],
    ["water_heater", "Replace water heater", "replace", "ea", { exclusions: "Venting or gas line modifications beyond like-for-like are not included." }],
    ["shower_valve", "Replace shower valve cartridge and trim", "replace", "ea"],
    ["leak_repair", "Locate and repair visible plumbing leak", "repair", "ea", { exclusions: HIDDEN }],
    ["hose_bib", "Replace exterior hose bib", "replace", "ea"],
    ["disposal", "Replace garbage disposal", "replace", "ea", { trade: "appliances" }],
  ]),
  tpl("electrical", "Electrical", "electrical", "Device, fixture and circuit work. Work to be performed by appropriately qualified personnel.", [
    ["receptacles", "Replace receptacles", "replace", "ea"],
    ["gfci", "Install GFCI receptacles at wet locations", "install", "ea"],
    ["switches", "Replace switches", "replace", "ea"],
    ["cover_plates", "Replace cover plates", "replace", "ea"],
    ["fixtures", "Replace light fixtures", "replace", "ea"],
    ["ceiling_fan", "Install ceiling fan on existing box", "install", "ea", { assumptions: "Existing box assumed fan-rated; replacement box not included unless noted." }],
    ["smoke_co", "Replace smoke and CO alarms", "replace", "ea"],
    ["bath_fan", "Replace bathroom exhaust fan", "replace", "ea"],
    ["dedicated_circuit", "Run new dedicated circuit", "install", "ea", { exclusions: "Panel upgrades are not included." }],
    ["troubleshoot", "Troubleshoot non-working circuit", "inspect", "hr"],
  ]),
  tpl("hvac", "HVAC", "hvac", "Heating and cooling service and replacement.", [
    ["service_furnace", "Service furnace", "maintain", "ea"],
    ["service_ac", "Service air conditioning system", "maintain", "ea"],
    ["filters", "Replace HVAC filters", "replace", "ea"],
    ["thermostat", "Replace thermostat", "replace", "ea"],
    ["registers", "Replace supply registers and return grilles", "replace", "ea"],
    ["duct_repair", "Repair or reseal accessible ductwork", "repair", "lf"],
    ["condensate", "Clear condensate line", "maintain", "ea"],
    ["dryer_vent", "Clean dryer vent", "clean", "ea"],
    ["equipment_replace", "Replace HVAC equipment", "replace", "ea", { exclusions: "Electrical or gas modifications beyond like-for-like are not included." }],
  ]),
  tpl("doors_windows", "Doors & windows", "doors_windows", "Door and window repair and replacement.", [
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
  tpl("fencing", "Fencing", "fencing", "Fence and gate repair and installation.", [
    ["remove_fence", "Remove and dispose of existing fence", "remove", "lf"],
    ["install_fence", "Install new fence", "install", "lf", { assumptions: "Property line and fence location to be identified by owner." }],
    ["replace_posts", "Replace fence posts", "replace", "ea"],
    ["replace_pickets", "Replace damaged pickets", "replace", "ea"],
    ["replace_panels", "Replace fence panels", "replace", "ea"],
    ["gate", "Repair or rehang gate", "repair", "ea"],
    ["gate_hardware", "Replace gate hinges and latch", "replace", "ea"],
    ["stain_seal", "Stain or seal fence", "paint", "lf", { trade: "painting" }],
  ]),
  tpl("concrete", "Concrete", "concrete", "Flatwork repair and replacement.", [
    ["remove_slab", "Remove and dispose of existing concrete", "remove", "sf"],
    ["grade_compact", "Grade and compact base", "install", "sf"],
    ["forms", "Form new slab or walkway", "install", "lf"],
    ["pour_slab", "Place and finish concrete slab", "install", "sf"],
    ["pour_walk", "Place and finish concrete walkway", "install", "sf"],
    ["steps", "Repair concrete steps", "repair", "ea"],
    ["crack_fill", "Fill cracks in flatwork", "repair", "lf", { exclusions: "Evaluation of foundation or structural cracking is not included." }],
    ["seal", "Clean and seal concrete surface", "maintain", "sf"],
  ]),
  tpl("landscaping", "Landscaping", "landscaping", "Grounds clean-up and planting.", [
    ["cleanup", "Yard clean-up and debris removal", "clean", "ls"],
    ["mow_edge", "Mow, trim and edge lawn", "maintain", "ls"],
    ["prune", "Prune shrubs and hedges", "maintain", "ea"],
    ["tree_trim", "Trim trees away from structure", "maintain", "ea"],
    ["mulch", "Install mulch in beds", "install", "cy"],
    ["sod", "Install sod", "install", "sf"],
    ["plants", "Install plants", "install", "ea"],
    ["weed", "Weed planting beds", "maintain", "ls"],
    ["irrigation", "Repair irrigation heads", "repair", "ea"],
    ["grading", "Regrade soil to slope away from foundation", "repair", "sf"],
  ]),
  tpl("property_maintenance", "Property maintenance", "maintenance", "Recurring maintenance checklist.", [
    ["smoke_test", "Test smoke and CO alarms; replace batteries", "maintain", "ea", { trade: "electrical" }],
    ["hvac_filter", "Replace HVAC filters", "replace", "ea", { trade: "hvac" }],
    ["gutters", "Clean gutters and downspouts", "clean", "lf", { trade: "gutters" }],
    ["caulk", "Recaulk tubs, showers and sinks", "repair", "lf", { trade: "tile" }],
    ["plumbing_check", "Check under-sink plumbing for visible leaks", "inspect", "ea", { trade: "plumbing" }],
    ["doors_adjust", "Adjust and lubricate doors, locks and hinges", "maintain", "ea", { trade: "doors_windows" }],
    ["water_heater_flush", "Flush water heater", "maintain", "ea", { trade: "plumbing" }],
    ["dryer_vent", "Clean dryer vent", "clean", "ea", { trade: "hvac" }],
    ["exterior_walk", "Walk exterior and note visible deficiencies", "inspect", "ls"],
    ["pest", "Exterior pest treatment", "maintain", "ls", { trade: "pest" }],
  ]),
  tpl("restoration", "Restoration", "restoration", "Water and damage restoration. Hazardous-material evaluation by qualified professionals.", [
    ["evaluate", "Evaluate affected area — recommend qualified professional assessment where discoloration or hazards are suspected", "inspect", "ls"],
    ["extract", "Extract standing water", "clean", "sf"],
    ["remove_wet", "Remove and dispose of wet drywall and insulation", "remove", "sf", { trade: "demolition" }],
    ["remove_flooring", "Remove and dispose of affected flooring", "remove", "sf", { trade: "demolition" }],
    ["drying", "Set drying equipment and monitor moisture", "maintain", "day"],
    ["clean_treat", "Clean and treat affected framing surfaces", "clean", "sf"],
    ["rebuild_drywall", "Replace drywall in affected area", "replace", "sf", { trade: "drywall" }],
    ["rebuild_insulation", "Replace insulation in affected area", "replace", "sf", { trade: "insulation" }],
    ["paint", "Prime and paint restored areas", "paint", "sf", { trade: "painting" }],
    ["contents", "Move and protect contents", "other", "ls"],
  ]),
  tpl("property_turnover", "Property turnover", "turnover", "Unit turn / make-ready between occupants.", [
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
];

/** Units that need a measured/counted quantity before pricing (lump-sum does not). */
export function unitNeedsQuantity(unit: string | null | undefined): boolean {
  return !!unit && unit !== "ls";
}
