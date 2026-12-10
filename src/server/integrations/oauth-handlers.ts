import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { cookies } from "next/headers";
import { env } from "@/server/env";
import { getSession, SESSION_COOKIE, clientIp } from "@/server/auth/session";
import { sha256 } from "@/server/auth/crypto";
import { rateLimit } from "@/server/auth/rate-limit";
import { AppError } from "@/server/errors";
import { checkState, completeGoogleConnect, completeQboConnect, startConnect } from "@/server/services/integrations";
import { PROVIDER_SLUG, providerFromSlug, type IntegrationProvider } from "./config";
import { IntegrationError } from "./errors";
import { findConnection, isConnected } from "./connections";
import { parseFlowCookie, STATE_COOKIE, STATE_COOKIE_PATH, STATE_TTL_SEC } from "./oauth-state";

/**
 * GET /api/integrations/<provider>/start   → provider consent screen
 * GET /api/integrations/<provider>/callback → back from the provider (?code&state[&realmId] or ?error)
 * Both require the signed-in session; see oauth-state.ts for the CSRF design.
 */
const SCREEN = "/app/more/integrations";
const abs = (path: string) => new URL(path, env().APP_URL.replace(/\/+$/, "") + "/");

function back(params: Record<string, string>) {
  const q = new URLSearchParams(params).toString();
  const res = NextResponse.redirect(abs(`${SCREEN}${q ? `?${q}` : ""}`), 303);
  res.headers.set("cache-control", "no-store");
  return res;
}
const fail = (provider: string, code: string) => back({ error: code, provider });

function cookieOptions(maxAge: number) {
  // Lax is enough: both providers return with a top-level GET navigation.
  return { httpOnly: true, sameSite: "lax" as const, secure: env().APP_URL.startsWith("https://") || process.env.NODE_ENV === "production", path: STATE_COOKIE_PATH, maxAge };
}

function codeOf(e: unknown): string {
  if (e instanceof IntegrationError) return e.opts.code === "scope" ? "scope" : "provider";
  if (e instanceof AppError) return e.code === "forbidden" ? "forbidden" : e.code === "invalid" ? "off" : "provider";
  return "provider";
}

export async function startIntegration(req: NextRequest, slug: string): Promise<Response> {
  const provider = providerFromSlug(slug);
  if (!provider) return fail(slug, "unknown");
  const s = await getSession();
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!s || !token) return NextResponse.redirect(abs(`/login?next=${encodeURIComponent(SCREEN)}`), 303);
  const ip = (await clientIp()) ?? "unknown";
  if (!(await rateLimit(`integration-start:${s.user.id}:${ip}`, 20, 15 * 60e3))) return fail(slug, "rate_limited");
  try {
    const { url, cookie } = startConnect(s.ctx, provider, sha256(token), provider === "google_calendar" ? s.user.email : null);
    const res = NextResponse.redirect(url, 302);
    res.headers.set("cache-control", "no-store");
    res.cookies.set(STATE_COOKIE, cookie, cookieOptions(STATE_TTL_SEC));
    return res;
  } catch (e) {
    return fail(slug, codeOf(e));
  }
}

export async function integrationCallback(req: NextRequest, slug: string): Promise<Response> {
  const provider: IntegrationProvider | null = providerFromSlug(slug);
  if (!provider) return fail(slug, "unknown");
  const q = req.nextUrl.searchParams;
  const jar = await cookies();
  const flow = parseFlowCookie(jar.get(STATE_COOKIE)?.value);
  jar.set(STATE_COOKIE, "", cookieOptions(0)); // single use, whatever happens next

  const s = await getSession();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (!s || !token) return NextResponse.redirect(abs(`/login?next=${encodeURIComponent(SCREEN)}`), 303);
  const check = checkState(q.get("state"), provider, s.ctx, sha256(token), flow?.nonce ?? null);
  if (!check.ok) {
    console.warn(`[integrations] ${provider} callback rejected: state ${check.reason}`);
    return fail(slug, "state");
  }
  // Single use, server-side too: a replayed callback (or a browser repeating the navigation) never
  // exchanges a code twice. A duplicate of a callback that succeeded lands on the connected screen.
  if (!(await rateLimit(`integration-state:${check.claims.n}`, 1, STATE_TTL_SEC * 1000))) {
    for (let i = 0; i < 20; i++) {
      const c = await findConnection(s.ctx.orgId, provider, provider === "quickbooks" ? null : s.ctx.userId);
      if (isConnected(c) && c.connectedAt && Date.now() - c.connectedAt.getTime() < STATE_TTL_SEC * 1000) return back({ connected: PROVIDER_SLUG[provider] });
      await new Promise((r) => setTimeout(r, 250));
    }
    return fail(slug, "state");
  }
  const err = q.get("error");
  if (err) return fail(slug, err === "access_denied" ? "cancelled" : "provider");
  const code = q.get("code");
  if (!code || code.length > 4096) return fail(slug, "provider");
  const ip = (await clientIp()) ?? "unknown";
  if (!(await rateLimit(`integration-callback:${s.user.id}:${ip}`, 20, 15 * 60e3))) return fail(slug, "rate_limited");
  try {
    if (provider === "quickbooks") {
      const realmId = q.get("realmId");
      if (!realmId) return fail(slug, "provider");
      await completeQboConnect(s.ctx, { code, realmId });
    } else {
      if (!flow?.verifier) return fail(slug, "state");
      await completeGoogleConnect(s.ctx, { code, verifier: flow.verifier });
    }
    return back({ connected: PROVIDER_SLUG[provider] });
  } catch (e) {
    console.error(`[integrations] ${provider} connect failed`, e instanceof Error ? e.message : e);
    return fail(slug, codeOf(e));
  }
}
