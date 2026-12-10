"use server";
import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { requireSession, SESSION_COOKIE } from "@/server/auth/session";
import { sha256 } from "@/server/auth/crypto";
import { rateLimit } from "@/server/auth/rate-limit";
import { toResult, type ActionResult } from "@/server/action";
import { deleteMyAccount, transferOwnership } from "@/server/services/account-deletion";

/** Blocked company → make another member the owner (the caller steps down to admin). */
export async function transferOwnershipAction(_prev: unknown, fd: FormData): Promise<ActionResult<{ orgId: string }>> {
  const s = await requireSession();
  const r = await toResult(async () => {
    const t = await transferOwnership(s.ctx, { orgId: String(fd.get("orgId") ?? ""), membershipId: String(fd.get("membershipId") ?? "") });
    return { orgId: t.orgId };
  });
  if (r.ok) revalidatePath("/app", "layout");
  return r;
}

/**
 * Permanently delete the signed-in account. On success every session of the user is already gone
 * (FK cascade), so the cookie left in this browser is a dead token (it matches no session and is
 * replaced at the next sign-in). It is deliberately not deleted here: changing cookies in an action
 * makes Next.js re-render the (now signed-out) page and jump to /login before the client can clear
 * this device's offline data and open /account-deletion.
 */
export async function deleteAccountAction(_prev: unknown, fd: FormData): Promise<ActionResult<{ deletedCompanies: number }>> {
  const s = await requireSession();
  // Bounds password guessing from a hijacked session.
  if (!(await rateLimit(`account-delete:${s.user.id}`, 5, 15 * 60e3))) return { ok: false, error: "Too many attempts. Please wait a few minutes." };
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const deleteCompanies = fd
    .getAll("deleteOrg")
    .map(String)
    .map((orgId) => ({ orgId, confirmName: String(fd.get(`confirmName:${orgId}`) ?? "") }));
  const r = await toResult(async () => {
    const res = await deleteMyAccount(s.ctx, { confirm: String(fd.get("confirm") ?? ""), password: (fd.get("password") as string | null) || null, deleteCompanies }, token ? sha256(token) : null);
    return { deletedCompanies: res.deletedOrgIds.length };
  });
  return r;
}
