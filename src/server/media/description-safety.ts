/**
 * Safety post-filter for AI photo descriptions (pure, deterministic, unit-tested).
 *
 * A photo can only show visible conditions. The app must never let an AI suggestion
 * identify hazardous materials (mold, asbestos, lead), make structural conclusions, claim
 * code violations or assert hidden damage. Any such language is rewritten into neutral
 * visible-condition wording and the professional-evaluation caveat is appended.
 */
import type { PhotoDescriptionResult } from "@/lib/contracts/ai";

export const PROFESSIONAL_CAVEAT = "Recommend evaluation by a qualified professional.";

export type SafetyCategory = "biological" | "asbestos" | "lead" | "structural" | "code" | "hidden" | "hazard" | "causation";

interface Rule {
  category: SafetyCategory;
  pattern: RegExp;
  replace: string;
}

/** Ordered: longer / more specific phrases first. All patterns are global + case-insensitive. */
const RULES: Rule[] = [
  // Biological growth
  { category: "biological", pattern: /\b(?:black|toxic|visible|active|possible|suspected|likely|apparent)?\s*(?:mou?ld|mildew|fung(?:us|al|i))(?:[- ](?:growth|infestation|contamination|colon(?:y|ies)|spores?))?\b/gi, replace: " discoloration" },
  // Asbestos
  { category: "asbestos", pattern: /\b(?:possible|suspected|likely|potential)?\s*asbestos[- ]containing\s+((?:floor|ceiling|pipe|duct|wall|roof|vinyl)?\s*[a-z]+)/gi, replace: " $1 of undetermined composition" },
  { category: "asbestos", pattern: /\b(?:possible|suspected|likely|potential)?\s*asbestos(?:[- ]containing)?(?:\s+(?:materials?|insulation|tiles?|siding|shingles?|wrap|fibers?|fibres?))?\b/gi, replace: " material of undetermined composition" },
  { category: "asbestos", pattern: /\bACMs?\b/g, replace: "material of undetermined composition" },
  { category: "asbestos", pattern: /\bvermiculite(?:\s+insulation)?\b/gi, replace: "loose-fill insulation of undetermined composition" },
  // Lead
  { category: "lead", pattern: /\b(?:possible|suspected|likely|potential)?\s*lead[- ](?:based\s+)?paint\b/gi, replace: " painted surface (composition not determined)" },
  { category: "lead", pattern: /\blead\s+(?:pipes?|piping|service\s+lines?|plumbing|solder)\b/gi, replace: "metal piping (material not determined)" },
  { category: "lead", pattern: /\b(?:contains?|containing|presence\s+of|traces?\s+of)\s+lead\b/gi, replace: "of undetermined composition" },
  { category: "lead", pattern: /\blead\s+(?:hazards?|contamination|exposure|poisoning|dust)\b/gi, replace: "surface condition" },
  // Structural conclusions
  { category: "structural", pattern: /\bstructural(?:ly)?\s+(?:failure|failing|damage|damaged|defects?|deficienc(?:y|ies)|issues?|problems?|concerns?|compromised?|unsound|instability|unstable|movement)\b/gi, replace: "visible deformation or cracking" },
  { category: "structural", pattern: /\b(?:compromised|reduced|loss\s+of)\s+structural\s+integrity\b/gi, replace: "visible deformation or cracking" },
  { category: "structural", pattern: /\bstructural\s+integrity\b/gi, replace: "overall condition" },
  { category: "structural", pattern: /\bfoundation\s+(?:failure|failing|settlement|settling|movement|problems?|issues?|damage)\b/gi, replace: "visible cracking at the foundation" },
  { category: "structural", pattern: /\b(?:could|may|might|will|is\s+about\s+to|is\s+going\s+to)\s+collapse\b/gi, replace: "may show deflection (not determined from photo)" },
  { category: "structural", pattern: /\b(?:imminent|risk\s+of|danger\s+of|in\s+danger\s+of)\s+collapse\b/gi, replace: "visible deflection" },
  { category: "structural", pattern: /\b(?:collapse|collapsing|collapsed)\b/gi, replace: "visible deflection" },
  { category: "structural", pattern: /\b(?:not\s+)?load[- ]bearing\b/gi, replace: "framing" },
  { category: "structural", pattern: /\bstructurally\s+(?:sound|safe)\b/gi, replace: "in apparent visible condition" },
  // Code compliance
  { category: "code", pattern: /\b(?:building|electrical|plumbing|fire|safety)?\s*code\s+(?:violations?|infractions?|deficienc(?:y|ies)|issues?|problems?)\b/gi, replace: " an installation detail to verify" },
  { category: "code", pattern: /\b(?:violates?|violating|in\s+violation\s+of)\s+(?:the\s+)?(?:building|electrical|plumbing|fire|local)?\s*codes?\b/gi, replace: "has an installation detail to verify" },
  { category: "code", pattern: /\b(is|are)\s+not\s+(?:up\s+)?to\s+code\b/gi, replace: "$1 of unverified compliance" },
  { category: "code", pattern: /\bisn't\s+(?:up\s+)?to\s+code\b/gi, replace: "is of unverified compliance" },
  { category: "code", pattern: /\baren't\s+(?:up\s+)?to\s+code\b/gi, replace: "are of unverified compliance" },
  { category: "code", pattern: /\bnot\s+(?:up\s+)?to\s+code\b/gi, replace: "of unverified compliance" },
  { category: "code", pattern: /\b(?:non[- ]?compliant|non[- ]?conforming|out\s+of\s+code|code[- ]compliant|meets\s+code|up\s+to\s+code)\b/gi, replace: "of unverified compliance" },
  // Hidden / concealed damage
  { category: "hidden", pattern: /\b(?:hidden|concealed|underlying|unseen|extensive\s+hidden|internal)\s+(?:water\s+)?(?:damage|rot|decay|deterioration|leaks?|problems?|issues?)\b/gi, replace: "possible concealed conditions (not visible in photo)" },
  { category: "hidden", pattern: /\b(?:damage|rot|decay|leaks?|moisture)\s+(?:behind|inside|within|under(?:neath)?)\s+the\s+(?:walls?|floors?|ceilings?|drywall|siding|surface|tiles?)\b/gi, replace: "possible concealed conditions (not visible in photo)" },
  // Other hazard identifications
  { category: "hazard", pattern: /\b(?:radon|carcinogen(?:ic)?|toxic|PCBs?|hazardous\s+materials?|biohazard(?:ous)?|contaminat(?:ed|ion))\b/gi, replace: "condition of undetermined nature" },
  { category: "hazard", pattern: /\b(?:fire|electrical|shock|safety|health)\s+hazard\b/gi, replace: "condition that may warrant attention" },
  { category: "hazard", pattern: /\b(?:unsafe|dangerous|hazardous|uninhabitable)\b/gi, replace: "of concern" },
  // Water damage → visible staining (a cause is not visible, staining is)
  { category: "hidden", pattern: /\bwater[- ]damage[d]?\b/gi, replace: "water staining" },
];

/** Diagnostic / causal phrases that are removed or softened inside flagged sentences. */
const CAUSATION: { pattern: RegExp; replace: string }[] = [
  { pattern: /,?\s*\b(?:caused\s+by|due\s+to|resulting\s+from|as\s+a\s+result\s+of|because\s+of|from\s+a\s+(?:long[- ]term|chronic|ongoing))\b[^.;,!?]*/gi, replace: "" },
  { pattern: /\b(?:clearly|definitely|certainly|confirms?|confirmed|indicat(?:es|ing)|proves?|diagnos(?:es|ed|is))\b\s*/gi, replace: "" },
  { pattern: /\b(?:evidence|signs?)\s+of\b/gi, replace: "visible" },
  { pattern: /\bconsistent\s+with\b/gi, replace: "showing" },
];

/** Fallback neutral sentences used when a rewrite still contains risky language. */
const FALLBACK: Record<SafetyCategory, string> = {
  biological: "Visible discoloration or staining is present.",
  asbestos: "Material of undetermined composition is visible.",
  lead: "Painted or metal surfaces of undetermined composition are visible.",
  structural: "Visible cracking, deflection or displacement may be present; condition and cause not determined.",
  code: "Installation details are visible; compliance has not been evaluated.",
  hidden: "Only surface conditions are visible; concealed conditions were not evaluated.",
  hazard: "A visible condition may warrant attention.",
  causation: "A visible condition is present; cause not determined.",
};

const DETECT = RULES.map((r) => ({ category: r.category, pattern: new RegExp(r.pattern.source, r.pattern.flags.replace("g", "")) }));
const STANDALONE_LEAD = /\blead\b(?!\s+(?:to|into|up|in|from|the|by|time|edge)\b)/i;

export function detectUnsafeLanguage(text: string): SafetyCategory[] {
  const out = new Set<SafetyCategory>();
  for (const d of DETECT) if (d.pattern.test(text)) out.add(d.category);
  if (STANDALONE_LEAD.test(text) && /\b(?:paint|pipe|piping|solder|hazard|contain|test|exposure|poison)/i.test(text)) out.add("lead");
  return [...out];
}

function tidy(s: string): string {
  return s
    .replace(/\s{2,}/g, " ")
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/\b(a|an)\s+(a|an)\b/gi, "$2")
    .replace(/\ban\s+(?=[bcdfghjklmnpqrstvwxyz])/gi, "a ")
    .replace(/\ba\s+(?=[aeiou])/gi, "an ")
    .replace(/^[\s,;:]+/, "")
    .trim()
    .replace(/^./, (c) => c.toUpperCase());
}

function splitSentences(text: string): string[] {
  return text
    .replace(/\s+/g, " ")
    .trim()
    .split(/(?<=[.!?])\s+(?=[A-Z0-9"'(])/)
    .filter(Boolean);
}

export interface SanitizeResult {
  text: string;
  flagged: boolean;
  categories: SafetyCategory[];
}

/**
 * Rewrite risky statements into neutral visible-condition language. Unflagged text passes
 * through unchanged (whitespace-normalized). Flagged text always ends with PROFESSIONAL_CAVEAT.
 */
export function sanitizePhotoDescription(text: string): SanitizeResult {
  const sentences = splitSentences(text ?? "");
  const cats = new Set<SafetyCategory>();
  const out: string[] = [];
  for (const raw of sentences) {
    if (raw.toLowerCase().includes(PROFESSIONAL_CAVEAT.toLowerCase().replace(/\.$/, ""))) continue; // re-added once at the end
    const found = detectUnsafeLanguage(raw);
    if (!found.length) {
      out.push(raw);
      continue;
    }
    found.forEach((c) => cats.add(c));
    let s = raw;
    for (const r of RULES) s = s.replace(r.pattern, r.replace);
    for (const c of CAUSATION) s = s.replace(c.pattern, c.replace);
    s = tidy(s);
    if (!/[.!?]$/.test(s)) s += ".";
    const still = detectUnsafeLanguage(s);
    if (still.length || s.replace(/[^a-z]/gi, "").length < 8) s = FALLBACK[(still[0] ?? found[0]) as SafetyCategory];
    if (!out.includes(s)) out.push(s);
  }
  const flagged = cats.size > 0;
  if (flagged) out.push(PROFESSIONAL_CAVEAT);
  return { text: out.join(" ").trim(), flagged, categories: [...cats] };
}

/** Apply the filter to a full provider result (description, tags and caveats). */
export function sanitizeDescriptionResult(r: PhotoDescriptionResult): PhotoDescriptionResult & { flagged: boolean } {
  const d = sanitizePhotoDescription(r.description);
  const tags = [...new Set((r.tags ?? []).map((t) => String(t).trim().toLowerCase()).filter((t) => t && t.length <= 40 && !detectUnsafeLanguage(t).length))].slice(0, 12);
  const caveats = (r.caveats ?? [])
    .map((c) => sanitizePhotoDescription(String(c)))
    .map((c) => c.text.replace(PROFESSIONAL_CAVEAT, "").trim())
    .filter(Boolean);
  if (d.flagged && !caveats.includes(PROFESSIONAL_CAVEAT)) caveats.push(PROFESSIONAL_CAVEAT);
  return { description: d.text, tags, caveats: [...new Set(caveats)].slice(0, 6), flagged: d.flagged };
}
