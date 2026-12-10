import "server-only";
import { hmac, randomToken, safeEqual } from "@/server/auth/crypto";
import { env } from "@/server/env";
import type { OAuthProviderId } from "./providers";

/**
 * Short-lived, HMAC-signed, httpOnly cookie that carries the in-flight OAuth transaction
 * (state, nonce, PKCE verifier, where to go next).
 *
 * Why a cookie with SameSite=None (and not Lax): Apple returns to our callback with a
 * cross-site *POST* (response_mode=form_post). Browsers do not attach SameSite=Lax/Strict
 * cookies to cross-site POSTs, so a Lax cookie would simply be missing at the callback.
 * SameSite=None requires Secure, which is fine on Railway (https) and on http://localhost
 * (browsers treat localhost as a secure context). On a plain-http non-localhost APP_URL we
 * fall back to Lax — Apple refuses non-https return URLs anyway, so only Google works there.
 *
 * The cookie also binds the transaction to the browser that started it (login-CSRF defence:
 * a callback with a valid `state` from someone else's browser is rejected). It is scoped to
 * /api/auth/oauth, expires in 10 minutes, and is deleted as soon as the callback runs.
 */
export const FLOW_COOKIE = "scope_oauth";
export const FLOW_COOKIE_PATH = "/api/auth/oauth";
export const FLOW_TTL_SEC = 600;

export interface FlowState {
  provider: OAuthProviderId;
  state: string;
  nonce: string;
  verifier: string;
  next: string;
  /** Which screen to return errors to. */
  from: "login" | "register" | "welcome" | "account";
  /** Set when an already signed-in user is connecting a provider from Account settings. */
  linkUserId?: string;
  /**
   * sha256 of the session token that started the link (= sessions.id). The callback requires that
   * session to still exist, be unexpired and belong to linkUserId, so a pending "Connect" can't
   * outlive a logout. Works without the session cookie (Apple's cross-site POST).
   */
  linkSessionId?: string;
  exp: number;
}

export function newFlow(p: Omit<FlowState, "state" | "nonce" | "verifier" | "exp">, nowMs = Date.now()): FlowState {
  return { ...p, state: randomToken(24), nonce: randomToken(24), verifier: randomToken(48), exp: Math.floor(nowMs / 1000) + FLOW_TTL_SEC };
}

export function sealFlow(f: FlowState): string {
  const body = Buffer.from(JSON.stringify(f)).toString("base64url");
  return `${body}.${hmac(`oauth-flow:${body}`)}`;
}

export function unsealFlow(raw: string | undefined | null, nowMs = Date.now()): FlowState | null {
  if (!raw || raw.length > 4096) return null;
  const [body, mac, extra] = raw.split(".");
  if (!body || !mac || extra !== undefined || !safeEqual(mac, hmac(`oauth-flow:${body}`))) return null;
  try {
    const f = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as FlowState;
    if (typeof f.exp !== "number" || f.exp < Math.floor(nowMs / 1000)) return null;
    return f;
  } catch {
    return null;
  }
}

export function flowCookieOptions() {
  const secure = env().APP_URL.startsWith("https://") || process.env.NODE_ENV === "production" || /^http:\/\/localhost(:|\/|$)/.test(env().APP_URL);
  return { httpOnly: true, secure, sameSite: secure ? ("none" as const) : ("lax" as const), path: FLOW_COOKIE_PATH, maxAge: FLOW_TTL_SEC };
}

/** Options that delete the flow cookie (same path/attributes it was set with). */
export function clearFlowCookieOptions() {
  return { ...flowCookieOptions(), maxAge: 0 };
}
