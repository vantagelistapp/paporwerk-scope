import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { cookies } from "next/headers";
import { env } from "@/server/env";
import { clientIp, createSession, destroySession, getSession, SESSION_COOKIE } from "@/server/auth/session";
import { rateLimit } from "@/server/auth/rate-limit";
import { safeEqual, sha256 } from "@/server/auth/crypto";
import { readFormDataLimited } from "@/server/auth/api";
import { safeNext } from "@/server/auth/redirect";
import { linkIdentity, linkingSession, OAuthSignInError, rememberRevokeToken, resolveOAuthSignIn } from "@/server/services/identities";
import { JwtError } from "./jwt";
import { authorizeUrl, exchangeCode, isOAuthProvider, OAuthFlowError, providerConfig, type OAuthProviderId } from "./providers";
import { clearFlowCookieOptions, FLOW_COOKIE, flowCookieOptions, newFlow, sealFlow, unsealFlow, type FlowState } from "./flow-state";

const abs = (path: string) => new URL(path, env().APP_URL.replace(/\/+$/, "") + "/");

function redirectTo(path: string) {
  const res = NextResponse.redirect(abs(path), 303);
  res.headers.set("cache-control", "no-store");
  return res;
}

function errorRedirect(from: FlowState["from"] | undefined, code: string, provider?: string) {
  const p = provider ? `&provider=${encodeURIComponent(provider)}` : "";
  if (from === "account") return redirectTo(`/app/more/account?oauth_error=${encodeURIComponent(code)}${p}`);
  return redirectTo(`/${from === "register" ? "register" : "login"}?error=${encodeURIComponent(code)}${p}`);
}

const FROM = new Set<FlowState["from"]>(["login", "register", "welcome", "account"]);

/** GET /api/auth/oauth/[provider]/start?next=/app/...&from=login|register|welcome  (or ?link=1 from Account settings) */
export async function startOAuth(req: NextRequest, providerRaw: string): Promise<Response> {
  const q = req.nextUrl.searchParams;
  const linking = q.get("link") === "1";
  const fromParam = q.get("from") as FlowState["from"] | null;
  const from: FlowState["from"] = linking ? "account" : fromParam && FROM.has(fromParam) && fromParam !== "account" ? fromParam : "login";
  if (!isOAuthProvider(providerRaw)) return errorRedirect(from, "not_configured");
  const cfg = providerConfig(providerRaw);
  if (!cfg) return errorRedirect(from, "not_configured", providerRaw);

  const ip = (await clientIp()) ?? "unknown";
  if (!(await rateLimit(`oauth-start:${ip}`, 30, 15 * 60e3))) return errorRedirect(from, "rate_limited", providerRaw);

  let linkUserId: string | undefined;
  let linkSessionId: string | undefined;
  if (linking) {
    const s = await getSession();
    const token = (await cookies()).get(SESSION_COOKIE)?.value;
    if (!s || !token) return redirectTo("/login?next=/app/more/account");
    linkUserId = s.user.id;
    linkSessionId = sha256(token);
  }
  const flow = newFlow({ provider: cfg.id, next: safeNext(q.get("next")), from, linkUserId, linkSessionId });
  const res = NextResponse.redirect(authorizeUrl(cfg, flow), 302);
  res.headers.set("cache-control", "no-store");
  res.cookies.set(FLOW_COOKIE, sealFlow(flow), flowCookieOptions());
  return res;
}

/**
 * Apple's form_post lands here as a cross-site POST. Browsers send our SameSite=None flow cookie
 * with it, but NOT the SameSite=Lax session cookie, so the callback couldn't see (and end) a
 * session that was already signed in on this browser. So every non-relayed POST is answered with
 * this tiny page that re-posts the same fields to ourselves: that POST is same-origin, so it
 * carries all first-party cookies (flow + session), and destroySession() works exactly as for
 * Google's same-site GET. It also covers browsers that withhold the SameSite=None cookie. One hop max.
 */
function relayPage(provider: string, fields: Record<string, string>) {
  const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const inputs = Object.entries({ ...fields, _relay: "1" }).map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join("");
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Signing in…</title></head><body style="background:#0b141a;color:#f2f5f7;font-family:system-ui;text-align:center;padding-top:30vh">Signing in…<form id="f" method="post" action="/api/auth/oauth/${esc(provider)}/callback">${inputs}<noscript><button type="submit">Continue</button></noscript></form><script>document.getElementById("f").submit()</script></body></html>`;
  return new Response(html, { status: 200, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" } });
}

/** GET (Google, query) or POST (Apple, form_post) /api/auth/oauth/[provider]/callback */
export async function oauthCallback(req: NextRequest, providerRaw: string): Promise<Response> {
  let params: Record<string, string> = {};
  if (req.method === "POST") {
    try {
      const fd = await readFormDataLimited(req, 32 * 1024, "Callback too large");
      for (const [k, v] of fd.entries()) if (typeof v === "string") params[k] = v;
    } catch {
      return errorRedirect("login", "provider", providerRaw);
    }
  } else {
    params = Object.fromEntries(req.nextUrl.searchParams.entries());
  }

  const jar = await cookies();
  const raw = jar.get(FLOW_COOKIE)?.value;
  if (req.method === "POST" && params._relay !== "1" && isOAuthProvider(providerRaw)) {
    const keep = Object.fromEntries(Object.entries(params).filter(([k]) => ["code", "state", "id_token", "user", "error"].includes(k)));
    return relayPage(providerRaw, keep);
  }
  const flow = unsealFlow(raw);
  jar.set(FLOW_COOKIE, "", clearFlowCookieOptions()); // single use

  if (!flow || !isOAuthProvider(providerRaw) || flow.provider !== providerRaw || !params.state || !safeEqual(params.state, flow.state))
    return errorRedirect(flow?.from, "state", providerRaw);
  const provider: OAuthProviderId = providerRaw;

  if (params.error) {
    const cancelled = ["access_denied", "user_cancelled_authorize", "user_cancelled"].includes(params.error);
    return errorRedirect(flow.from, cancelled ? "cancelled" : "provider", provider);
  }
  const cfg = providerConfig(provider);
  if (!cfg) return errorRedirect(flow.from, "not_configured", provider);
  if (!params.code || params.code.length > 2048) return errorRedirect(flow.from, "provider", provider);

  const ip = (await clientIp()) ?? "unknown";
  if (!(await rateLimit(`oauth-callback:${ip}`, 30, 15 * 60e3))) return errorRedirect(flow.from, "rate_limited", provider);

  try {
    const profile = await exchangeCode(cfg, { code: params.code, verifier: flow.verifier, nonce: flow.nonce, appleUser: params.user ?? null });

    if (flow.linkUserId) {
      // Connecting from Account settings. Only honour it while the session that started the link
      // is still alive (not logged out / expired) and still belongs to that user and a membership.
      const link = await linkingSession(flow.linkUserId, flow.linkSessionId);
      if (!link) return errorRedirect("login", "link_expired", provider);
      await linkIdentity({ orgId: link.orgId, userId: link.userId, ip }, profile);
      await rememberRevokeToken(profile);
      return redirectTo(`/app/more/account?linked=${provider}`);
    }

    const next = safeNext(flow.next);
    const inviteToken = /^\/invite\/([A-Za-z0-9_-]{20,100})$/.exec(next)?.[1] ?? null;
    const r = await resolveOAuthSignIn(profile, { registrationOpen: env().REGISTRATION_OPEN, ip, inviteToken });
    await rememberRevokeToken(profile);
    // Never carry a pre-existing session across a login (fixation / account switching on shared devices).
    await destroySession();
    await createSession(r.userId, r.orgId);
    // A new account created from a valid invite has already joined that team.
    if (r.joinedViaInvite) return redirectTo("/app?joined=1");
    return redirectTo(r.created && !next.startsWith("/invite/") ? "/app?welcome=1" : next);
  } catch (e) {
    if (e instanceof OAuthSignInError) return errorRedirect(flow.from, e.code, provider);
    if (e instanceof OAuthFlowError) return errorRedirect(flow.from, e.code, provider);
    if (e instanceof JwtError) {
      console.warn(`oauth ${provider} id_token rejected: ${e.reason}`);
      return errorRedirect(flow.from, "provider", provider);
    }
    console.error("oauth callback failed", e);
    return errorRedirect(flow.from, "provider", provider);
  }
}
