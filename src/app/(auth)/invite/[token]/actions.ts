"use server";
import { redirect } from "next/navigation";
import { clientIp, createSession, destroySession, getSession } from "@/server/auth/session";
import { rateLimit } from "@/server/auth/rate-limit";
import { toResult, type ActionResult } from "@/server/action";
import { AppError } from "@/server/errors";
import { acceptInvitation, acceptInvitationWithNewAccount } from "@/server/services/team";

/** Signed-in user (password, Apple or Google) accepts: joins the team and switches into it. */
export async function acceptInviteAction(token: string, confirmEmailMismatch = false): Promise<ActionResult> {
  const s = await getSession();
  if (!s) redirect(`/login?next=${encodeURIComponent(`/invite/${token}`)}`);
  const ip = await clientIp();
  const r = await toResult(async () => {
    if (!(await rateLimit(`invite-accept:${ip ?? "unknown"}`, 20, 15 * 60e3))) throw new AppError("limit", "Too many attempts. Please wait a few minutes.");
    // A different signed-in email needs the explicit confirmation from the page (audited as emailMismatch).
    const { orgId } = await acceptInvitation(token, s.user.id, ip, { confirmEmailMismatch: confirmEmailMismatch === true });
    await destroySession();
    await createSession(s.user.id, orgId);
  });
  if (!r.ok) return r;
  redirect("/app?joined=1");
}

/** No account yet: create it with the invited email and join the team in one step. */
export async function signupWithInviteAction(token: string, _prev: unknown, fd: FormData): Promise<ActionResult> {
  const ip = await clientIp();
  const r = await toResult(async () => {
    if (!(await rateLimit(`invite-signup:${ip ?? "unknown"}`, 10, 60 * 60e3))) throw new AppError("limit", "Too many sign-ups from this network. Try again later.");
    if (fd.get("accept") !== "on") throw new AppError("invalid", "Please accept the Terms and Privacy Policy.");
    const { userId, orgId } = await acceptInvitationWithNewAccount(token, { name: String(fd.get("name") ?? ""), password: String(fd.get("password") ?? "") }, ip);
    await destroySession();
    await createSession(userId, orgId);
  });
  if (!r.ok) return r;
  redirect("/app?joined=1");
}
