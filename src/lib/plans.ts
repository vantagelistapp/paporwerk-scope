/**
 * Provisional commercial plans. ALL values are configuration — change here (or via
 * PLAN_OVERRIDES_JSON env) without code changes elsewhere. Stripe billing (src/server/billing)
 * is OFF unless BILLING_ENABLED=true and Stripe is configured; see docs/BILLING_SETUP.md.
 * Stripe prices must match priceMonthlyUsd here (the marketing/plan pages show these numbers).
 */
export const PLAN_IDS = ["free", "solo", "pro", "business"] as const;
export type PlanId = (typeof PLAN_IDS)[number];

export interface PlanLimits {
  id: PlanId;
  name: string;
  priceMonthlyUsd: number;
  tagline: string;
  activeProjects: number | null; // null = unlimited
  aiOpsMonthly: number; // extraction / transcription / photo-description runs per month
  aiSpendMicrosMonthly: number; // hard ceiling for PAID provider spend (micro-USD)
  members: number;
  features: {
    brandedDocuments: boolean;
    voiceProcessing: boolean;
    photoDocumentation: boolean;
    changeOrders: boolean;
    documentSharing: boolean;
    /** Client e-signature requests on approved documents. */
    clientSignatures: boolean;
    advancedTemplates: boolean;
    orgTemplates: boolean;
    permissions: boolean;
    /** Estimates → invoices, manual payments, client invoice links. */
    invoicing: boolean;
    /** "Pay now" on invoices through the contractor's own Stripe account (also needs INVOICE_PAYMENTS_ENABLED). */
    onlinePayments: boolean;
    /** QuickBooks Online sync (customers, invoices, payments). Also needs QUICKBOOKS_ENABLED. */
    accountingSync: boolean;
    /** Business reports dashboard (/app/reports): win rate, job value, change orders, money, crew activity. */
    reports: boolean;
  };
  highlights: string[];
}

const BASE: Record<PlanId, PlanLimits> = {
  free: {
    id: "free", name: "Free", priceMonthlyUsd: 0, tagline: "Try the field workflow",
    activeProjects: 3, aiOpsMonthly: 25, aiSpendMicrosMonthly: 0, members: 1,
    features: { brandedDocuments: false, voiceProcessing: true, photoDocumentation: true, changeOrders: false, documentSharing: false, clientSignatures: false, advancedTemplates: false, orgTemplates: false, permissions: false, invoicing: false, onlinePayments: false, accountingSync: false, reports: false },
    highlights: ["3 active projects", "25 processing runs / month", "Basic PDF reports", "Voice notes & photos"],
  },
  solo: {
    id: "solo", name: "Solo", priceMonthlyUsd: 29, tagline: "For the owner-operator",
    activeProjects: 25, aiOpsMonthly: 300, aiSpendMicrosMonthly: 5_000_000, members: 1,
    features: { brandedDocuments: true, voiceProcessing: true, photoDocumentation: true, changeOrders: false, documentSharing: false, clientSignatures: false, advancedTemplates: false, orgTemplates: false, permissions: false, invoicing: true, onlinePayments: false, accountingSync: false, reports: false },
    highlights: ["25 active projects", "Branded documents", "Voice processing", "Photo documentation", "Estimates & invoices"],
  },
  pro: {
    id: "pro", name: "Pro", priceMonthlyUsd: 59, tagline: "Full documentation toolkit",
    activeProjects: null, aiOpsMonthly: 1000, aiSpendMicrosMonthly: 15_000_000, members: 1,
    features: { brandedDocuments: true, voiceProcessing: true, photoDocumentation: true, changeOrders: true, documentSharing: true, clientSignatures: true, advancedTemplates: true, orgTemplates: false, permissions: false, invoicing: true, onlinePayments: true, accountingSync: true, reports: true },
    highlights: ["Unlimited projects", "Expanded processing", "Advanced templates", "Change orders", "Customer share links", "Client e-signatures", "Business reports"],
  },
  business: {
    id: "business", name: "Business", priceMonthlyUsd: 99, tagline: "For growing teams",
    activeProjects: null, aiOpsMonthly: 3000, aiSpendMicrosMonthly: 40_000_000, members: 10,
    features: { brandedDocuments: true, voiceProcessing: true, photoDocumentation: true, changeOrders: true, documentSharing: true, clientSignatures: true, advancedTemplates: true, orgTemplates: true, permissions: true, invoicing: true, onlinePayments: true, accountingSync: true, reports: true },
    highlights: ["Everything in Pro", "Team access (10 seats)", "Organization templates", "Roles & permissions", "Expanded usage"],
  },
};

function withOverrides(): Record<PlanId, PlanLimits> {
  const raw = typeof process !== "undefined" ? process.env.PLAN_OVERRIDES_JSON : undefined;
  if (!raw) return BASE;
  try {
    const o = JSON.parse(raw) as Partial<Record<PlanId, Partial<PlanLimits>>>;
    const out = { ...BASE };
    for (const k of PLAN_IDS) if (o[k]) out[k] = { ...BASE[k], ...o[k], features: { ...BASE[k].features, ...(o[k]!.features ?? {}) } };
    return out;
  } catch {
    return BASE;
  }
}
export const PLANS = withOverrides();
export function planFor(id: string | null | undefined): PlanLimits {
  return PLANS[(PLAN_IDS as readonly string[]).includes(id ?? "") ? (id as PlanId) : "free"];
}
