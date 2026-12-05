import type { Role } from "@/lib/contracts/domain";
import { ROLE_RANK } from "@/lib/contracts/domain";
import type { PlanId } from "@/lib/plans";
import { forbidden } from "./errors";

/** Every service function takes an OrgContext first. It is the ONLY source of orgId. */
export interface OrgContext {
  orgId: string;
  userId: string;
  role: Role;
  plan: PlanId;
  ip?: string | null;
}

export function assertRole(ctx: OrgContext, min: Role) {
  if (ROLE_RANK[ctx.role] < ROLE_RANK[min]) throw forbidden();
}
export const canEdit = (ctx: OrgContext) => ROLE_RANK[ctx.role] >= ROLE_RANK.member;
