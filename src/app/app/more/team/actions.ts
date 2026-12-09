"use server";
import { revalidatePath } from "next/cache";
import { requireCtx } from "@/server/auth/session";
import { toResult, type ActionResult } from "@/server/action";
import { addMember, changeMemberRole, createInvitation, removeMember, resendInvitation, revokeInvitation } from "@/server/services/team";
import { createMemberResetLink } from "@/server/services/password-reset";

export async function addMemberAction(_prev: unknown, fd: FormData): Promise<ActionResult<void>> {
  const ctx = await requireCtx();
  const r = await toResult(async () => { await addMember(ctx, { email: String(fd.get("email") ?? ""), role: String(fd.get("role") ?? "member") }); });
  if (r.ok) revalidatePath("/app/more/team");
  return r;
}

export async function changeRoleAction(membershipId: string, role: string): Promise<ActionResult<void>> {
  const ctx = await requireCtx();
  const r = await toResult(async () => { await changeMemberRole(ctx, membershipId, role); });
  if (r.ok) revalidatePath("/app", "layout");
  return r;
}

export async function removeMemberAction(membershipId: string): Promise<ActionResult<void>> {
  const ctx = await requireCtx();
  const r = await toResult(() => removeMember(ctx, membershipId));
  if (r.ok) revalidatePath("/app", "layout");
  return r;
}

export interface InviteLink { id: string; email: string; role: string; url: string; expiresAt: string }

export async function createInviteAction(email: string, role: string): Promise<ActionResult<InviteLink>> {
  const ctx = await requireCtx();
  const r = await toResult(async () => {
    const i = await createInvitation(ctx, { email, role });
    return { id: i.id, email: i.email, role: i.role, url: i.url, expiresAt: i.expiresAt.toISOString() };
  });
  if (r.ok) revalidatePath("/app/more/team");
  return r;
}

export async function resendInviteAction(invitationId: string): Promise<ActionResult<InviteLink>> {
  const ctx = await requireCtx();
  const r = await toResult(async () => {
    const i = await resendInvitation(ctx, invitationId);
    return { id: i.id, email: i.email, role: i.role, url: i.url, expiresAt: i.expiresAt.toISOString() };
  });
  if (r.ok) revalidatePath("/app/more/team");
  return r;
}

export async function revokeInviteAction(invitationId: string): Promise<ActionResult<void>> {
  const ctx = await requireCtx();
  const r = await toResult(() => revokeInvitation(ctx, invitationId));
  if (r.ok) revalidatePath("/app/more/team");
  return r;
}

export interface ResetLink { email: string; url: string; expiresAt: string }

/** Owner/admin: one-time password reset link for a member, to share with them directly. */
export async function createResetLinkAction(membershipId: string): Promise<ActionResult<ResetLink>> {
  const ctx = await requireCtx();
  return toResult(async () => {
    const r = await createMemberResetLink(ctx, membershipId);
    return { email: r.email, url: r.url, expiresAt: r.expiresAt.toISOString() };
  });
}
