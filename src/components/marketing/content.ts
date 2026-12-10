import type { ProjectMode } from "@/lib/contracts/domain";

export const MARKETING_NAV = [
  { href: "/features", label: "Features" },
  { href: "/examples", label: "Examples" },
  { href: "/pricing", label: "Pricing" },
  { href: "/faq", label: "FAQ" },
] as const;

export const MODES: { mode: ProjectMode; name: string; summary: string; output: string }[] = [
  { mode: "quick_scope", name: "Quick Scope", summary: "Five minutes on site, a usable scope of work before you reach the truck.", output: "Scope of work" },
  { mode: "walkthrough", name: "Property Walkthrough", summary: "Room-by-room notes, photos and measurements for a whole property.", output: "Walkthrough report" },
  { mode: "condition_report", name: "Condition Report", summary: "Move-in, move-out or periodic condition, recorded consistently with photo evidence.", output: "Condition report" },
  { mode: "project_documentation", name: "Project Documentation", summary: "Before, during and after records that show exactly what was done.", output: "Progress & before/after reports" },
  { mode: "change_order", name: "Change Order", summary: "Capture new work found mid-job, price it, and get it acknowledged.", output: "Change order" },
  { mode: "punch_list", name: "Punch List", summary: "Walk the finish, list what's left, and track each item to verified.", output: "Punch list" },
];

export const AUDIENCES = [
  { name: "General & remodeling contractors", line: "Scopes and change orders without an evening of typing." },
  { name: "Specialty trades", line: "Trade templates keep line items consistent from job to job." },
  { name: "Property managers & landlords", line: "Repeatable move-in, move-out and turnover reports." },
  { name: "Restoration & maintenance companies", line: "Photo-backed records of conditions and completed work." },
  { name: "Handymen", line: "A professional document for every small job, from your phone." },
  { name: "Facility managers", line: "Deficiency lists and punch lists that are easy to track." },
  { name: "Independent condition inspectors", line: "Structured observations with evidence. Not a certified inspection." },
  { name: "Real-estate investors", line: "Walk a property once; leave with a scope you can price." },
];

export const PRINCIPLES = [
  { title: "AI interprets. Software calculates.", body: "Language models help sort what you said into work items. Quantities, totals and taxes are computed by deterministic decimal arithmetic — never by a model." },
  { title: "Nothing invented.", body: "Every scope line links back to the transcript sentence, photo or entry it came from. If a measurement wasn't stated, it stays blank and is flagged for review." },
  { title: "You approve before anything is sent.", body: "Documents are drafts until you review and issue them. Nothing goes to a customer automatically, and nothing commits you to a price you didn't set." },
  { title: "No engineering conclusions.", body: "Scope records observations and requested work. It does not issue structural, environmental or code opinions, and never fabricates a certification." },
];

export type Faq = { q: string; a: string };
export const FAQS: { group: string; items: Faq[] }[] = [
  {
    group: "Product",
    items: [
      { q: "Is PAPORWERK Scope a CRM or field-service management system?", a: "No. Scope is deliberately focused on one job: turning a site visit into a clear, evidence-backed document. It does not do scheduling, dispatch, invoicing, payments or lead management, and it is designed to sit alongside whatever tools you already use for those." },
      { q: "What do I actually get at the end of a visit?", a: "A structured project with your transcript, photos, measurements and scope items, plus documents you can issue: scope of work, condition report, walkthrough report, punch list, change order, progress or before/after report. Documents export as branded PDFs and data exports as CSV." },
      { q: "Does it work on a phone and on a desktop?", a: "Yes. Capture is designed for one-handed use on a phone in the field. Review and editing work well on a laptop or desktop with a larger screen. You can install it to your home screen as an app (PWA)." },
      { q: "Which trades are covered by templates?", a: "Built-in templates cover roofing, kitchen and bath remodels, tile, interior and exterior painting, flooring, drywall, water, mold and fire cleanup scopes, plumbing, electrical, HVAC, windows and doors, siding and gutters, decks and fences, concrete and masonry, landscaping, make-ready turnovers and punch lists. They never include quantities or prices. On the Pro and Business plans you can save your own templates — with optional default unit prices — and on Business they are shared across your team." },
    ],
  },
  {
    group: "Accuracy & trust",
    items: [
      { q: "Will the AI make things up?", a: "The system is built so that it shouldn't, and so that you can see when something is uncertain. Every generated item carries a reference to its source. Measurements that were not clearly stated are left empty and flagged. You review every item before it appears in an issued document. AI can still misunderstand speech, which is why review is part of the workflow — not optional." },
      { q: "Who calculates the prices?", a: "You set unit prices (pricing is optional). Totals, markups and taxes are computed with exact decimal arithmetic in software. No AI model is involved in any calculation." },
      { q: "Can I use Scope for a home inspection or engineering report?", a: "No. Scope documents observations and requested work. It is not a structural, engineering, environmental or code-compliance inspection tool and does not identify mold, asbestos or lead. See the Limitations page for details." },
      { q: "Is a customer acknowledgment a signature?", a: "No. When a customer opens a share link and acknowledges a document, Scope records who acknowledged it, when, and which revision they saw. That is a record of review, not a legally certified electronic signature." },
    ],
  },
  {
    group: "Data & privacy",
    items: [
      { q: "Where are my photos and recordings stored?", a: "In private storage, isolated per organization. Media is only ever served through short-lived signed links. Original photos and recordings are preserved unchanged; edits and annotations are stored separately." },
      { q: "Is my audio sent to an AI provider?", a: "Only if AI processing is enabled for your account. Without it, Scope uses your browser's built-in speech recognition where available (some browsers process this through their own vendor's service) and a rules-based extractor that runs on our servers. When a provider is enabled, only the content needed for that task is sent, and usage is metered against your plan." },
      { q: "Can I export or delete my data?", a: "Yes. You can export projects, scope items and documents as CSV and PDF at any time, and you can request deletion of your account and organization data." },
    ],
  },
  {
    group: "Plans & billing",
    items: [
      { q: "Do I need a credit card to start?", a: "No. The Free plan needs no card. During early access, paid plans are not yet billed." },
      { q: "What happens if I hit my processing limit?", a: "Processing pauses for the rest of the month — you are never charged overage. You can keep capturing, editing and issuing documents manually; anything waiting to be processed can be run when your allowance resets or after you change plan." },
      { q: "What is a hard spending cap?", a: "Each plan includes a fixed monthly ceiling on paid AI provider usage. When the ceiling is reached, paid processing stops until the next period. There is no way for usage to run up an unexpected bill." },
    ],
  },
];
