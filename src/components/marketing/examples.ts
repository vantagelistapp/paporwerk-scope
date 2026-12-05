/**
 * Fictional example reports for the public website. Every name, address and company here is
 * invented. Totals are computed at render time with the same decimal helpers the app uses.
 */
export type QtyStatus = "confirmed" | "approximate" | "needs_verification" | "missing";

export interface ExampleItem {
  ref: string;
  text: string;
  trade: string;
  qty?: string;
  unit?: string;
  qtyStatus: QtyStatus;
  unitPrice?: string;
  /** Evidence the line is traced to: transcript quote, photo number, or manual entry. */
  evidence: string[];
  status?: "Open" | "Done" | "Verified" | "In progress";
  condition?: "Good" | "Fair" | "Poor" | "Damaged" | "Missing";
  note?: string;
}

export interface ExampleSection {
  title: string;
  items: ExampleItem[];
}

export interface ExamplePhoto {
  no: number;
  caption: string;
  phase: "Before" | "After" | "General";
  /** Short visual description used to draw a neutral placeholder tile (no real imagery). */
  area: string;
}

export interface ExampleReport {
  slug: string;
  title: string;
  docType: string;
  docNumber: string;
  revision: string;
  mode: string;
  date: string;
  summary: string;
  preparedBy: { company: string; person: string; phone: string };
  preparedFor: { name: string; address: string };
  intro: string;
  columns: "scope" | "condition" | "punch";
  priced: boolean;
  sections: ExampleSection[];
  photos: ExamplePhoto[];
  notes: string[];
  exclusions?: string[];
  acknowledgment: string;
}

export const EXAMPLES: ExampleReport[] = [
  {
    slug: "bathroom-remodel-scope",
    title: "Bathroom remodel — scope of work",
    docType: "Scope of Work",
    docNumber: "SOW-0042",
    revision: "Rev. 2",
    mode: "Quick Scope",
    date: "2026-11-18",
    summary: "A hall bathroom refresh captured in a single 12-minute walkthrough: demolition, tile, plumbing fixtures, paint and ventilation, with optional pricing.",
    preparedBy: { company: "Example Renovations Co.", person: "Alex Sample", phone: "(555) 010-0142" },
    preparedFor: { name: "Jordan Placeholder", address: "123 Example Lane, Sampletown" },
    intro:
      "This scope describes the work requested for the second-floor hall bathroom following a site walkthrough. Quantities are as measured or stated on site; items marked for verification must be confirmed before ordering materials.",
    columns: "scope",
    priced: true,
    sections: [
      {
        title: "Demolition",
        items: [
          { ref: "1.1", text: "Remove existing vanity, top and faucet; cap supply lines", trade: "Demolition", qty: "1", unit: "EA", qtyStatus: "confirmed", unitPrice: "180.00", evidence: ["Transcript 00:42", "Photo 1"] },
          { ref: "1.2", text: "Remove wall tile at tub surround down to substrate", trade: "Demolition", qty: "62", unit: "SF", qtyStatus: "approximate", unitPrice: "4.50", evidence: ["Transcript 01:15", "Photo 2"], note: "Stated as “roughly sixty-two square feet”." },
        ],
      },
      {
        title: "Tile",
        items: [
          { ref: "2.1", text: "Install cement board and waterproofing membrane at tub surround", trade: "Tile", qty: "62", unit: "SF", qtyStatus: "approximate", unitPrice: "7.25", evidence: ["Transcript 01:15"] },
          { ref: "2.2", text: "Install 3×6 ceramic wall tile, customer-supplied, with matching bullnose", trade: "Tile", qty: "62", unit: "SF", qtyStatus: "approximate", unitPrice: "14.00", evidence: ["Transcript 02:03"] },
          { ref: "2.3", text: "Install floor tile over existing subfloor", trade: "Tile", unit: "SF", qtyStatus: "needs_verification", evidence: ["Transcript 02:40"], note: "Floor size not stated. Measure before pricing." },
        ],
      },
      {
        title: "Plumbing",
        items: [
          { ref: "3.1", text: "Set new 30 in. vanity and connect supply and drain", trade: "Plumbing", qty: "1", unit: "EA", qtyStatus: "confirmed", unitPrice: "325.00", evidence: ["Transcript 03:10", "Photo 1"] },
          { ref: "3.2", text: "Replace tub/shower valve trim kit (valve body to remain)", trade: "Plumbing", qty: "1", unit: "EA", qtyStatus: "confirmed", unitPrice: "210.00", evidence: ["Transcript 03:31", "Photo 3"] },
        ],
      },
      {
        title: "Paint & ventilation",
        items: [
          { ref: "4.1", text: "Patch and paint walls and ceiling, two coats, moisture-resistant finish", trade: "Painting", qty: "1", unit: "LS", qtyStatus: "confirmed", unitPrice: "640.00", evidence: ["Transcript 04:05"] },
          { ref: "4.2", text: "Replace exhaust fan with quieter unit on existing duct", trade: "Electrical", qty: "1", unit: "EA", qtyStatus: "confirmed", unitPrice: "285.00", evidence: ["Transcript 04:22", "Photo 4"] },
        ],
      },
    ],
    photos: [
      { no: 1, caption: "Existing vanity, water staining at base cabinet", phase: "Before", area: "Vanity" },
      { no: 2, caption: "Tub surround, cracked grout lines at corner", phase: "Before", area: "Tub surround" },
      { no: 3, caption: "Shower valve trim, corroded escutcheon", phase: "Before", area: "Valve" },
      { no: 4, caption: "Exhaust fan grille, existing unit", phase: "Before", area: "Ceiling" },
    ],
    notes: [
      "Wall tile is customer-supplied; delivery to site required before item 2.2 begins.",
      "Concealed conditions behind tile are unknown until demolition. Any additional work will be documented as a change order.",
    ],
    exclusions: ["Floor tile pricing pending measurement (item 2.3)", "Relocation of plumbing or electrical", "Permit fees, if required"],
    acknowledgment: "Acknowledged by Jordan Placeholder on 2026-11-19 at 18:04 via customer link (Rev. 2). This is a record of review, not an electronic signature.",
  },
  {
    slug: "move-out-condition-report",
    title: "Move-out condition report — fictional unit",
    docType: "Condition Report",
    docNumber: "CR-0117",
    revision: "Rev. 1",
    mode: "Condition Report",
    date: "2026-10-31",
    summary: "A two-bedroom apartment recorded room by room at move-out, with condition ratings, photo references and recommended follow-up work.",
    preparedBy: { company: "Sample Property Management", person: "Riley Example", phone: "(555) 010-0177" },
    preparedFor: { name: "Owner of Unit 4B", address: "456 Placeholder Avenue, Unit 4B, Sampletown" },
    intro:
      "This report records visible conditions at move-out on the date shown. It is a record of observations made during a walkthrough and is not a structural, environmental or code inspection.",
    columns: "condition",
    priced: false,
    sections: [
      {
        title: "Living room",
        items: [
          { ref: "LR-1", text: "Walls: nail holes and scuffs on east wall", trade: "Painting", condition: "Fair", qtyStatus: "confirmed", evidence: ["Transcript 00:20", "Photo 1"], note: "Patch and repaint east wall." },
          { ref: "LR-2", text: "Carpet: staining near balcony door, approx. 2 ft × 3 ft", trade: "Flooring", condition: "Damaged", qtyStatus: "approximate", evidence: ["Transcript 00:48", "Photo 2"], note: "Professional cleaning; replace if stain persists." },
          { ref: "LR-3", text: "Window blinds: two slats bent", trade: "General", condition: "Fair", qtyStatus: "confirmed", evidence: ["Transcript 01:05"] },
        ],
      },
      {
        title: "Kitchen",
        items: [
          { ref: "KT-1", text: "Range: burner drip pans heavily soiled", trade: "Cleaning", condition: "Poor", qtyStatus: "confirmed", evidence: ["Photo 3"], note: "Replace drip pans (4)." },
          { ref: "KT-2", text: "Cabinet door below sink: delaminating at bottom edge", trade: "Cabinetry", condition: "Damaged", qtyStatus: "confirmed", evidence: ["Transcript 01:52", "Photo 4"] },
          { ref: "KT-3", text: "Countertops and backsplash", trade: "General", condition: "Good", qtyStatus: "confirmed", evidence: ["Transcript 02:10"] },
        ],
      },
      {
        title: "Bedroom 1",
        items: [
          { ref: "B1-1", text: "Closet door: off track", trade: "Carpentry & Trim", condition: "Fair", qtyStatus: "confirmed", evidence: ["Transcript 02:44"] },
          { ref: "B1-2", text: "Smoke alarm: present, cover missing", trade: "Electrical", condition: "Missing", qtyStatus: "confirmed", evidence: ["Photo 5"], note: "Replace cover; test operation." },
        ],
      },
    ],
    photos: [
      { no: 1, caption: "East wall, nail holes at picture height", phase: "General", area: "Living room" },
      { no: 2, caption: "Carpet stain near balcony door", phase: "General", area: "Living room" },
      { no: 3, caption: "Range drip pans", phase: "General", area: "Kitchen" },
      { no: 4, caption: "Sink cabinet door, bottom edge", phase: "General", area: "Kitchen" },
      { no: 5, caption: "Bedroom 1 smoke alarm, cover missing", phase: "General", area: "Bedroom 1" },
    ],
    notes: [
      "Ratings describe visible condition only. Hidden, structural, environmental and code-related conditions were not assessed.",
      "Move-in report CR-0061 is available for comparison.",
    ],
    acknowledgment: "Not yet acknowledged. Share link sent 2026-10-31; link can be revoked at any time.",
  },
  {
    slug: "office-fit-out-punch-list",
    title: "Punch list — fictional office fit-out",
    docType: "Punch List",
    docNumber: "PL-0009",
    revision: "Rev. 3",
    mode: "Punch List",
    date: "2026-11-27",
    summary: "Final walk of a small office fit-out: open items grouped by area and trade, each tracked from open to verified.",
    preparedBy: { company: "Placeholder Builders LLC", person: "Sam Example", phone: "(555) 010-0109" },
    preparedFor: { name: "Example Holdings (tenant)", address: "789 Sample Street, Suite 200, Sampletown" },
    intro:
      "Items identified during the substantial-completion walkthrough. Status reflects the latest revision; verified items were checked on site by the preparer.",
    columns: "punch",
    priced: false,
    sections: [
      {
        title: "Reception",
        items: [
          { ref: "P-01", text: "Touch up paint at corner bead behind reception desk", trade: "Painting", qtyStatus: "confirmed", status: "Verified", evidence: ["Transcript 00:31", "Photo 1"] },
          { ref: "P-02", text: "Adjust entry door closer — door slams", trade: "Doors & Windows", qtyStatus: "confirmed", status: "Done", evidence: ["Transcript 00:55"] },
        ],
      },
      {
        title: "Open office",
        items: [
          { ref: "P-03", text: "Replace two cracked ceiling tiles at grid line C", trade: "General", qty: "2", unit: "EA", qtyStatus: "confirmed", status: "Open", evidence: ["Transcript 01:40", "Photo 2"] },
          { ref: "P-04", text: "Secure loose floor box cover near column 3", trade: "Electrical", qtyStatus: "confirmed", status: "In progress", evidence: ["Transcript 02:02"] },
          { ref: "P-05", text: "Carpet seam visible at transition to break room", trade: "Flooring", qtyStatus: "confirmed", status: "Open", evidence: ["Photo 3"] },
        ],
      },
      {
        title: "Break room",
        items: [
          { ref: "P-06", text: "Caulk backsplash to countertop joint", trade: "Countertops", qty: "8", unit: "LF", qtyStatus: "approximate", status: "Open", evidence: ["Transcript 02:48"] },
          { ref: "P-07", text: "Install missing cabinet pull, upper left", trade: "Cabinetry", qty: "1", unit: "EA", qtyStatus: "confirmed", status: "Verified", evidence: ["Photo 4"] },
        ],
      },
    ],
    photos: [
      { no: 1, caption: "Corner bead behind reception, after touch-up", phase: "After", area: "Reception" },
      { no: 2, caption: "Cracked ceiling tiles, grid line C", phase: "Before", area: "Open office" },
      { no: 3, caption: "Carpet seam at break room transition", phase: "Before", area: "Open office" },
      { no: 4, caption: "Upper cabinet with new pull", phase: "After", area: "Break room" },
    ],
    notes: ["Remaining open items targeted for completion before tenant move-in.", "Revision history: Rev. 1 (11/20), Rev. 2 (11/24), Rev. 3 (11/27)."],
    acknowledgment: "Rev. 2 acknowledged by tenant representative on 2026-11-24 via customer link. Rev. 3 awaiting review.",
  },
];

export function getExample(slug: string) {
  return EXAMPLES.find((e) => e.slug === slug);
}
