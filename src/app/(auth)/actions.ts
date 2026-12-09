"use server";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { authenticate, registerAccount } from "@/server/services/accounts";
import { createSession, destroySession, clientIp } from "@/server/auth/session";
import { rateLimit } from "@/server/auth/rate-limit";
import { toResult, type ActionResult } from "@/server/action";
import { env } from "@/server/env";
import { AppError } from "@/server/errors";
import { audit } from "@/server/audit";
import { safeNext } from "@/server/auth/redirect";
import { clearFlowCookieOptions, FLOW_COOKIE } from "@/server/auth/oauth/flow-state";

export async function loginAction(_: unknown, fd: FormData): Promise<ActionResult> {
  const ip = (await clientIp()) ?? "unknown";
  const email = String(fd.get("email") ?? "");
  const r = await toResult(async () => {
    if (!(await rateLimit(`login:${ip}`, 20, 15 * 60e3)) || !(await rateLimit(`login:${email.trim().toLowerCase()}`, 8, 15 * 60e3)))
      throw new AppError("limit", "Too many attempts. Please wait a few minutes.");
    const { userId, orgId } = await authenticate(email, String(fd.get("password") ?? ""));
    // Never carry a pre-existing session across a login (fixation / account switching on shared devices).
    await destroySession();
    await createSession(userId, orgId);
    await audit({ orgId, userId, ip }, "auth.login");
  });
  if (!r.ok) return r;
  redirect(safeNext(fd.get("next")));
}

export async function registerAction(_: unknown, fd: FormData): Promise<ActionResult> {
  const ip = (await clientIp()) ?? "unknown";
  const r = await toResult(async () => {
    if (!env().REGISTRATION_OPEN) throw new AppError("forbidden", "Registration is currently closed.");
    if (!(await rateLimit(`register:${ip}`, 5, 60 * 60e3))) throw new AppError("limit", "Too many sign-ups from this network. Try again later.");
    if (fd.get("accept") !== "on") throw new AppError("invalid", "Please accept the Terms and Privacy Policy.");
    const { userId, orgId } = await registerAccount({
      name: String(fd.get("name") ?? ""),
      email: String(fd.get("email") ?? ""),
      password: String(fd.get("password") ?? ""),
      companyName: String(fd.get("companyName") ?? ""),
    });
    await destroySession();
    await createSession(userId, orgId);
  });
  if (!r.ok) return r;
  redirect("/app?welcome=1");
}

export async function logoutAction() {
  await destroySession();
  // Drop any pending Sign in with Apple/Google transaction (e.g. a half-finished "Connect").
  (await cookies()).set(FLOW_COOKIE, "", clearFlowCookieOptions());
  redirect("/login");
}
