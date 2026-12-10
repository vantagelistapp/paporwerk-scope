/**
 * OAuth `state` for connecting an integration (CSRF defence). Pure: the HMAC secret is passed in.
 *
 * The state sent to the provider is a signed, short-lived token:
 *   base64url(JSON{p, o, u, s, n, exp}) "." HMAC-SHA256(secret, "integration-state:" + body)
 *  - p: provider, o: org id, u: user id — the connection is created for exactly this org/user;
 *  - s: sha256 of the session token that started the flow (= sessions.id): the callback must arrive
 *    in the SAME signed-in session (a state lifted from someone else's browser is useless);
 *  - n: a random nonce that must also equal the httpOnly, SameSite=Lax cookie set when the flow
 *    started (double submit: binds the flow to this browser even if the state leaks);
 *  - exp: 10 minutes.
 * The cookie also carries the PKCE verifier for Google. Single use: the cookie is cleared by the
 * callback whatever the outcome.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { IntegrationProvider } from "./config";

export const STATE_TTL_SEC = 600;
export const STATE_COOKIE = "scope_integration_flow";
export const STATE_COOKIE_PATH = "/api/integrations";

export interface StateClaims {
  p: IntegrationProvider;
  o: string;
  u: string;
  s: string;
  n: string;
  exp: number;
}

const mac = (secret: string, body: string) => createHmac("sha256", secret).update(`integration-state:${body}`).digest("base64url");
function safeEq(a: string, b: string) {
  const ab = Buffer.from(a), bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

export function newNonce() {
  return randomBytes(24).toString("base64url");
}

export function signState(c: Omit<StateClaims, "exp" | "n"> & { n?: string }, secret: string, nowMs = Date.now()): { state: string; claims: StateClaims } {
  const claims: StateClaims = { ...c, n: c.n ?? newNonce(), exp: Math.floor(nowMs / 1000) + STATE_TTL_SEC };
  const body = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return { state: `${body}.${mac(secret, body)}`, claims };
}

export type StateCheck = { ok: true; claims: StateClaims } | { ok: false; reason: "missing" | "malformed" | "signature" | "expired" | "provider" | "session" | "nonce" };

/**
 * Validates a returned state. `expect.sessionId` = sha256 of the CURRENT session cookie;
 * `expect.cookieNonce` = nonce from the flow cookie.
 */
export function verifyState(
  raw: string | null | undefined,
  expect: { provider: IntegrationProvider; sessionId: string | null; cookieNonce: string | null; orgId?: string; userId?: string },
  secret: string,
  nowMs = Date.now(),
): StateCheck {
  if (!raw) return { ok: false, reason: "missing" };
  if (raw.length > 2048) return { ok: false, reason: "malformed" };
  const [body, sig, extra] = raw.split(".");
  if (!body || !sig || extra !== undefined) return { ok: false, reason: "malformed" };
  if (!safeEq(sig, mac(secret, body))) return { ok: false, reason: "signature" };
  let c: StateClaims;
  try {
    c = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as StateClaims;
  } catch {
    return { ok: false, reason: "malformed" };
  }
  if (typeof c.exp !== "number" || c.exp < Math.floor(nowMs / 1000)) return { ok: false, reason: "expired" };
  if (c.p !== expect.provider) return { ok: false, reason: "provider" };
  if (!expect.sessionId || typeof c.s !== "string" || !safeEq(c.s, expect.sessionId)) return { ok: false, reason: "session" };
  if ((expect.orgId && c.o !== expect.orgId) || (expect.userId && c.u !== expect.userId)) return { ok: false, reason: "session" };
  if (!expect.cookieNonce || typeof c.n !== "string" || !safeEq(c.n, expect.cookieNonce)) return { ok: false, reason: "nonce" };
  return { ok: true, claims: c };
}

/** Flow cookie: `<nonce>.<pkce verifier or "-">`. */
export const flowCookieValue = (nonce: string, verifier: string | null) => `${nonce}.${verifier ?? "-"}`;
export function parseFlowCookie(v: string | null | undefined): { nonce: string; verifier: string | null } | null {
  if (!v || v.length > 512) return null;
  const [nonce, verifier] = v.split(".");
  if (!nonce || !verifier) return null;
  return { nonce, verifier: verifier === "-" ? null : verifier };
}
