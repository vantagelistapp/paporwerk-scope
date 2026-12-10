/**
 * Central permission matrix (pure, isomorphic). Server code checks it through `can(ctx, p)` /
 * `assertCan(ctx, p)` in src/server/context.ts; UI may call `roleCan(role, p)` to hide controls, but
 * the server is always the enforcer.
 *
 * Roles (stored value → contractor name): owner → Owner, admin → Admin / Office manager,
 * member → Estimator, field_tech → Field tech, viewer → Viewer.
 */
import type { Role } from "@/lib/contracts/domain";

const ALL: readonly Role[] = ["owner", "admin", "member", "field_tech", "viewer"];
const OFFICE: readonly Role[] = ["owner", "admin", "member", "viewer"]; // everyone but field techs
const EDITORS: readonly Role[] = ["owner", "admin", "member"];
const CREW: readonly Role[] = ["owner", "admin", "member", "field_tech"];
const ADMINS: readonly Role[] = ["owner", "admin"];
const OWNERS: readonly Role[] = ["owner"];

export const PERMISSIONS = {
  /** See every project in the org (field techs only see projects they are assigned to). */
  "projects.viewAll": OFFICE,
  "projects.create": EDITORS,
  "projects.edit": EDITORS,
  "projects.assignCrew": EDITORS,
  /** Photos, voice notes, typed notes, measurements, areas and walkthroughs on a visible project. */
  capture: CREW,
  "notes.edit": CREW,
  "punch.update": CREW,
  "punch.delete": EDITORS,
  "scope.view": ALL,
  "scope.edit": EDITORS,
  /** Any money: unit costs, estimates, totals, contract value, change-order amounts, priced exports. */
  "pricing.view": OFFICE,
  "pricing.edit": EDITORS,
  "documents.view": OFFICE,
  "documents.create": EDITORS,
  "documents.approve": EDITORS,
  "documents.send": EDITORS,
  /** Estimates & invoices (money): field techs never see them; viewers read only. */
  "invoices.view": OFFICE,
  "invoices.edit": EDITORS,
  /** Record a manual payment (cash, check, ACH, card, other) against an invoice. */
  "payments.record": EDITORS,
  /** Remove a recorded payment (kept in the audit trail). */
  "payments.remove": ADMINS,
  /** Online payments (Stripe Connect onboarding) and the external payment link. */
  "payments.manage": ADMINS,
  "changeOrders.view": OFFICE,
  "changeOrders.edit": EDITORS,
  "changeOrders.send": EDITORS,
  "changeOrders.approveInternal": ADMINS,
  "customers.view": OFFICE,
  "customers.edit": EDITORS,
  "templates.view": OFFICE,
  "templates.edit": EDITORS,
  "activity.view": ALL,
  "exports.project": OFFICE,
  "exports.org": ADMINS,
  "team.view": ALL,
  "team.manage": ADMINS,
  "team.grantOwner": OWNERS,
  /** Company profile, plan & usage, AI and export settings pages (read). */
  "org.view": OFFICE,
  "org.settings": ADMINS,
  "billing.manage": ADMINS,
  "ai.settings": ADMINS,
} as const satisfies Record<string, readonly Role[]>;

export type Permission = keyof typeof PERMISSIONS;

export function roleCan(role: Role | string | null | undefined, p: Permission): boolean {
  return !!role && (PERMISSIONS[p] as readonly string[]).includes(role);
}

/** Permissions a role holds, for UI summaries / tests. */
export function permissionsFor(role: Role): Permission[] {
  return (Object.keys(PERMISSIONS) as Permission[]).filter((p) => roleCan(role, p));
}
