"use server";
import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireCtx, requireSession, createSession, destroySession, SESSION_COOKIE } from "@/server/auth/session";
import { sha256 } from "@/server/auth/crypto";
import { rateLimit } from "@/server/auth/rate-limit";
import { toResult, type ActionResult } from "@/server/action";
import { changeMyPassword, updateMyName } from "@/server/services/organization";
import { isMember } from "@/server/services/accounts";
import { audit } from "@/server/audit";
import { setInitialPassword, unlinkIdentity } from "@/server/services/identities";

export async function updateNameAction(_prev: unknown, fd: FormData): Promise<ActionResult<void>> {
  const ctx = await requireCtx();
  const r = await toResult(() => updateMyName(ctx, String(fd.get("name") ?? "")));
  if (r.ok) revalidatePath("/app", "layout");
  return r;
}

export async function changePasswordAction(_prev: unknown, fd: FormData): Promise<ActionResult<void>> {
  const ctx = await requireCtx();
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  // Bound online guessing of the current password from a hijacked session.
  if (!(await rateLimit(`pw-change:${ctx.userId}`, 5, 15 * 60e3))) return { ok: false, error: "Too many attempts. Please wait a few minutes." };
  return toResult(() =>
    changeMyPassword(ctx, { current: String(fd.get("current") ?? ""), next: String(fd.get("next") ?? ""), confirm: String(fd.get("confirm") ?? "") }, token ? sha256(token) : null),
  );
}

/** Switch the active organization for users who belong to more than one. */
export async function switchOrgAction(orgId: string): Promise<ActionResult<void>> {
  const s = await requireSession();
  if (orgId === s.org.id) return { ok: true, data: undefined };
  if (!/^[0-9a-f-]{36}$/i.test(orgId) || !(await isMember(s.user.id, orgId))) return { ok: false, error: "Organization not found" };
  await destroySession();
  await createSession(s.user.id, orgId);
  await audit({ orgId, userId: s.user.id, ip: s.ctx.ip }, "auth.switch_org");
  redirect("/app");
}

/** OAuth-only users: add a first password (no current password to verify). */
export async function setPasswordAction(_prev: unknown, fd: FormData): Promise<ActionResult<void>> {
  const ctx = await requireCtx();
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!(await rateLimit(`pw-set:${ctx.userId}`, 5, 15 * 60e3))) return { ok: false, error: "Too many attempts. Please wait a few minutes." };
  const r = await toResult(() => setInitialPassword(ctx, { next: String(fd.get("next") ?? ""), confirm: String(fd.get("confirm") ?? "") }, token ? sha256(token) : null));
  if (r.ok) revalidatePath("/app/more/account");
  return r;
}

/** Disconnect a linked Apple/Google account (refused when it is the last sign-in method). */
export async function unlinkIdentityAction(_prev: unknown, fd: FormData): Promise<ActionResult<void>> {
  const ctx = await requireCtx();
  const r = await toResult(async () => { await unlinkIdentity(ctx, String(fd.get("id") ?? "")); });
  if (r.ok) revalidatePath("/app/more/account");
  return r;
}
