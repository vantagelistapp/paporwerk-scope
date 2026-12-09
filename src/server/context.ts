import type { Role } from "@/lib/contracts/domain";
import { ROLE_RANK } from "@/lib/contracts/domain";
import type { PlanId } from "@/lib/plans";
import { roleCan, type Permission } from "@/lib/permissions";
import { forbidden } from "./errors";

/** Every service function takes an OrgContext first. It is the ONLY source of orgId. */
export interface OrgContext {
  orgId: string;
  userId: string;
  role: Role;
  plan: PlanId;
  ip?: string | null;
  /**
   * Set only on a capture-scoped context made by `asCapture()`: the person's real role while `role`
   * is temporarily "member" so capture services (which `assertRole(ctx, "member")`) accept a field
   * tech. Tenancy and `can()` always use the real role, so the elevated context still only sees
   * assigned projects and still has no pricing visibility.
   */
  actualRole?: Role;
}

/** The person's real role (ignores a capture-scoped elevation). */
export const effectiveRole = (ctx: Pick<OrgContext, "role" | "actualRole">): Role => ctx.actualRole ?? ctx.role;

export function assertRole(ctx: OrgContext, min: Role) {
  if (ROLE_RANK[ctx.role] < ROLE_RANK[min]) throw forbidden();
}
export const canEdit = (ctx: OrgContext) => ROLE_RANK[effectiveRole(ctx)] >= ROLE_RANK.member;

/** Central permission check (matrix in src/lib/permissions.ts). Uses the real role. */
export const can = (ctx: Pick<OrgContext, "role" | "actualRole">, p: Permission) => roleCan(effectiveRole(ctx), p);
export function assertCan(ctx: Pick<OrgContext, "role" | "actualRole">, p: Permission, message?: string) {
  if (!can(ctx, p)) throw forbidden(message);
}

/**
 * Field techs may only change or delete captures they made themselves (recordings, transcripts and
 * typed notes, measurements, photo edits). Everyone else is unaffected.
 */
export function assertOwnCapture(ctx: Pick<OrgContext, "role" | "actualRole" | "userId">, createdBy: string | null | undefined, what = "capture") {
  if (effectiveRole(ctx) === "field_tech" && createdBy !== ctx.userId) throw forbidden(`Field techs can only change or delete their own ${what}.`);
}

/** True when the person only sees the projects they're assigned to (field techs). */
export const isProjectRestricted = (ctx: Partial<Pick<OrgContext, "role" | "actualRole">>) =>
  !!ctx.role && !roleCan(ctx.actualRole ?? ctx.role, "projects.viewAll");

/**
 * Context for a capture entry point (photo/audio/note/measurement upload, capture, notes & punch
 * actions). A field tech holding permission `p` gets a context that passes the capture services'
 * `assertRole(ctx, "member")`; everyone else is returned unchanged (viewers stay read-only and get
 * the services' normal "forbidden"). Tenancy still limits the result to assigned projects and hides
 * money, because it reads the real role (`actualRole`). Never use it outside capture entry points.
 */
export function asCapture(ctx: OrgContext, p: Permission = "capture"): OrgContext {
  if (effectiveRole(ctx) === "field_tech" && ctx.role === "field_tech" && roleCan("field_tech", p)) return { ...ctx, role: "member", actualRole: "field_tech" };
  return ctx;
}
