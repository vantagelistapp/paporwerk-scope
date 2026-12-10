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
  /**
   * Schedule: everyone can open it. Field techs only see events they're assigned to or that belong
   * to projects they're assigned to (tenancy.ts). Viewers read only.
   */
  "schedule.view": ALL,
  /** Create, edit, reschedule, cancel and delete events; assign crew to them. */
  "schedule.edit": EDITORS,
  /** Mark an event completed. Field techs only for events they are assigned to (enforced in the service). */
  "schedule.complete": CREW,
  /** Calendar subscription of every event in the company (not only the ones I'm assigned to). */
  "schedule.feedAll": OFFICE,
  /**
   * Business reports (/app/reports): sales, change orders, crew activity. Field techs: none (they
   * never see money, and per-person activity stays with the office). The money sections additionally
   * need `pricing.view` + `invoices.view`. Plan-gated (features.reports, Pro+).
   */
  "reports.view": OFFICE,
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
  /**
   * Integrations screen (More → Integrations). Everyone opens it (Google Calendar is per person);
   * the QuickBooks part is only shown to roles that see money (invoices.view).
   */
  "integrations.view": ALL,
  /** Connect / disconnect QuickBooks, choose its settings, "Sync now" for the whole company. */
  "integrations.manage": ADMINS,
  /** Retry the QuickBooks sync of one invoice from its page. */
  "integrations.sync": EDITORS,
  /** Connect my own Google Calendar (my assigned schedule events are pushed to it). */
  "integrations.calendar": ALL,
} as const satisfies Record<string, readonly Role[]>;

export type Permission = keyof typeof PERMISSIONS;

export function roleCan(role: Role | string | null | undefined, p: Permission): boolean {
  return !!role && (PERMISSIONS[p] as readonly string[]).includes(role);
}

/** Permissions a role holds, for UI summaries / tests. */
export function permissionsFor(role: Role): Permission[] {
  return (Object.keys(PERMISSIONS) as Permission[]).filter((p) => roleCan(role, p));
}
