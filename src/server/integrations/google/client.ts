import "server-only";
import { createHash } from "node:crypto";
import { GOOGLE_CALENDAR_SCOPE, GOOGLE_IDENTITY_SCOPES, integrationRedirectUri, resolveGoogleCalendarConfig, type GoogleCalendarConfig } from "../config";
import { accessTokenFor, type ConnectionRow, type TokenSet } from "../connections";
import { IntegrationError, ReauthRequiredError } from "../errors";
import { httpRequest } from "../http";
import { parseRetryAfter } from "../config";

/**
 * Google OAuth (separate, incremental consent — not the sign-in flow) + Calendar API v3 client.
 * Consent asks for `openid email` (to show "Connected as …") and `calendar.app.created` only;
 * `include_granted_scopes=true` keeps any scopes granted earlier, `access_type=offline` +
 * `prompt=consent` makes Google return a refresh token, PKCE (S256) protects the code.
 */
let warned = false;
export function gcalConfig(): GoogleCalendarConfig {
  const cfg = resolveGoogleCalendarConfig(process.env);
  if (!cfg.enabled && cfg.requested && !warned) {
    warned = true;
    console.error(`[integrations] GOOGLE_CALENDAR_ENABLED=true but Google Calendar stays OFF: ${cfg.disabledReason}`);
  }
  return cfg;
}

export const pkceChallenge = (verifier: string) => createHash("sha256").update(verifier).digest("base64url");

export function googleAuthorizeUrl(cfg: GoogleCalendarConfig, state: string, verifier: string, loginHint?: string | null): string {
  const u = new URL(cfg.authorizeUrl);
  const q: Record<string, string> = {
    client_id: cfg.clientId!,
    redirect_uri: integrationRedirectUri("google_calendar", cfg.appUrl),
    response_type: "code",
    scope: `${GOOGLE_IDENTITY_SCOPES} ${GOOGLE_CALENDAR_SCOPE}`,
    access_type: "offline",
    include_granted_scopes: "true",
    prompt: "consent",
    state,
    code_challenge: pkceChallenge(verifier),
    code_challenge_method: "S256",
    ...(loginHint ? { login_hint: loginHint } : {}),
  };
  for (const [k, v] of Object.entries(q)) u.searchParams.set(k, v);
  return u.toString();
}

interface GoogleTokenResponse { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; id_token?: string; error?: string }

async function tokenCall(cfg: GoogleCalendarConfig, body: URLSearchParams): Promise<TokenSet & { idToken: string | null }> {
  const r = await httpRequest<GoogleTokenResponse>(cfg.tokenUrl, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" }, body });
  if (r.status === 429 || r.status >= 500) throw new IntegrationError("Google sign-in is unavailable right now", { retryable: true, status: r.status, retryAfterMs: parseRetryAfter(r.headers.get("retry-after")) });
  if (!r.ok || !r.json?.access_token) {
    if (r.json?.error === "invalid_grant" || r.status === 401) throw new ReauthRequiredError("Google no longer accepts this connection (access was removed or expired). Reconnect Google Calendar.");
    throw new IntegrationError(`Google sign-in failed (${r.status}${r.json?.error ? ` ${r.json.error}` : ""})`, { retryable: false, status: r.status });
  }
  return { accessToken: r.json.access_token, refreshToken: r.json.refresh_token ?? null, expiresInSec: Number(r.json.expires_in ?? 3600), scopes: r.json.scope ?? null, idToken: r.json.id_token ?? null };
}

export const exchangeGoogleCode = (cfg: GoogleCalendarConfig, code: string, verifier: string) =>
  tokenCall(cfg, new URLSearchParams({ grant_type: "authorization_code", code, code_verifier: verifier, client_id: cfg.clientId!, client_secret: cfg.clientSecret!, redirect_uri: integrationRedirectUri("google_calendar", cfg.appUrl) }));
export const refreshGoogle = (cfg: GoogleCalendarConfig) => (refreshToken: string) =>
  tokenCall(cfg, new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken, client_id: cfg.clientId!, client_secret: cfg.clientSecret! }));

export async function revokeGoogle(cfg: GoogleCalendarConfig, token: string): Promise<boolean> {
  try {
    const r = await httpRequest(cfg.revokeUrl, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token }), timeoutMs: 10_000 });
    return r.ok || r.status === 400; // 400 invalid_token: already revoked
  } catch {
    return false;
  }
}

/**
 * Identity from the id_token returned by the token endpoint. It came straight from Google over TLS,
 * so (per OpenID Connect Core §3.1.3.7) we check issuer and audience but don't need the JWKS signature.
 */
export function identityFromIdToken(idToken: string | null, clientId: string): { sub: string; email: string | null } | null {
  if (!idToken) return null;
  try {
    const claims = JSON.parse(Buffer.from(idToken.split(".")[1] ?? "", "base64url").toString("utf8")) as { iss?: string; aud?: string | string[]; sub?: string; email?: string };
    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!claims.sub || !aud.includes(clientId)) return null;
    if (claims.iss && !["https://accounts.google.com", "accounts.google.com"].includes(claims.iss) && !process.env.GOOGLE_OAUTH_BASE) return null;
    return { sub: claims.sub, email: typeof claims.email === "string" ? claims.email.toLowerCase().slice(0, 200) : null };
  } catch {
    return null;
  }
}

export const hasCalendarScope = (scopes: string | null | undefined) => !!scopes && scopes.split(/\s+/).includes(GOOGLE_CALENDAR_SCOPE);

export class GcalApiError extends IntegrationError {}

interface GoogleErrorBody { error?: { code?: number; message?: string; errors?: { reason?: string }[] } }

/** Calendar API request with token refresh (and one retry on 401). 404/410/409/412 are returned to the caller. */
export async function gcalApi<T = Record<string, unknown>>(
  cfg: GoogleCalendarConfig,
  conn: ConnectionRow,
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  path: string,
  o: { body?: unknown; ifMatch?: string | null } = {},
): Promise<{ status: number; json: T | null }> {
  const url = `${cfg.apiBase}${path}`;
  let token = await accessTokenFor(conn, refreshGoogle(cfg));
  for (let attempt = 0; ; attempt++) {
    const r = await httpRequest<T & GoogleErrorBody>(url, {
      method,
      headers: { authorization: `Bearer ${token}`, accept: "application/json", ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(o.ifMatch ? { "if-match": o.ifMatch } : {}) },
      body: o.body !== undefined ? JSON.stringify(o.body) : undefined,
    });
    if (r.status === 401 && attempt === 0) {
      token = await accessTokenFor(conn, refreshGoogle(cfg), { force: true, staleAccessToken: token });
      continue;
    }
    if (r.status === 401) throw new ReauthRequiredError("Google rejected the connection. Reconnect Google Calendar.");
    const reasons = (r.json as GoogleErrorBody | null)?.error?.errors?.map((e) => e.reason) ?? [];
    const rateLimited = r.status === 429 || (r.status === 403 && reasons.some((x) => x === "rateLimitExceeded" || x === "userRateLimitExceeded" || x === "quotaExceeded"));
    if (rateLimited || r.status >= 500)
      throw new GcalApiError(rateLimited ? "Google Calendar: rate limited" : `Google Calendar unavailable (${r.status})`, { retryable: true, status: r.status, code: rateLimited ? "rate_limited" : "unavailable", retryAfterMs: parseRetryAfter(r.headers.get("retry-after")) });
    if (r.status === 403 && reasons.includes("insufficientPermissions")) throw new ReauthRequiredError("Calendar permission was not granted. Reconnect Google Calendar and allow calendar access.");
    if (r.ok || [404, 409, 410, 412].includes(r.status)) return { status: r.status, json: r.json as T | null };
    throw new GcalApiError(`Google Calendar: ${(r.json as GoogleErrorBody | null)?.error?.message ?? `error ${r.status}`}`, { retryable: false, status: r.status });
  }
}
