"use server";
import { revalidatePath } from "next/cache";
import { requireCtx } from "@/server/auth/session";
import { toResult, type ActionResult } from "@/server/action";
import { addMember, changeMemberRole, removeMember } from "@/server/services/team";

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
