import "server-only";
import { assertQboEndpointAllowed, integrationRedirectUri, QBO_SCOPES, resolveQboConfig, type QboConfig } from "../config";
import { accessTokenFor, type ConnectionRow, type TokenSet } from "../connections";
import { IntegrationError, ReauthRequiredError } from "../errors";
import { basicAuth, httpRequest, throwIfTransient } from "../http";
import { qboJson } from "./mapping";

/**
 * Intuit OAuth 2.0 + QuickBooks Online Accounting API v3 client (fetch only; tests mock fetch).
 * Access tokens live 60 minutes; refresh tokens rotate (the token endpoint may return a NEW refresh
 * token on every refresh — we always store what comes back) and have a maximum lifetime.
 */
let warned = false;
export function qboConfig(): QboConfig {
  const cfg = resolveQboConfig(process.env);
  if (!cfg.enabled && cfg.requested && !warned) {
    warned = true;
    console.error(`[integrations] QUICKBOOKS_ENABLED=true but QuickBooks stays OFF: ${cfg.disabledReason}`);
  }
  return cfg;
}

export function qboAuthorizeUrl(cfg: QboConfig, state: string): string {
  const u = new URL(cfg.authorizeUrl);
  u.searchParams.set("client_id", cfg.clientId!);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("scope", QBO_SCOPES);
  u.searchParams.set("redirect_uri", integrationRedirectUri("quickbooks", cfg.appUrl));
  u.searchParams.set("state", state);
  return u.toString();
}

interface IntuitTokenResponse { access_token?: string; refresh_token?: string; expires_in?: number; x_refresh_token_expires_in?: number; error?: string }

async function tokenCall(cfg: QboConfig, body: URLSearchParams): Promise<TokenSet> {
  const r = await httpRequest<IntuitTokenResponse>(cfg.tokenUrl, {
    method: "POST",
    headers: { authorization: basicAuth(cfg.clientId!, cfg.clientSecret!), "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body,
  });
  throwIfTransient(r, "QuickBooks sign-in");
  if (!r.ok || !r.json?.access_token) {
    if (r.json?.error === "invalid_grant" || r.status === 401) throw new ReauthRequiredError("QuickBooks no longer accepts this connection (revoked or expired). Reconnect QuickBooks.");
    throw new IntegrationError(`QuickBooks sign-in failed (${r.status}${r.json?.error ? ` ${r.json.error}` : ""})`, { retryable: false, status: r.status });
  }
  return {
    accessToken: r.json.access_token,
    refreshToken: r.json.refresh_token ?? null,
    expiresInSec: Number(r.json.expires_in ?? 3600),
    refreshExpiresInSec: r.json.x_refresh_token_expires_in ? Number(r.json.x_refresh_token_expires_in) : null,
    scopes: QBO_SCOPES,
  };
}

export const exchangeQboCode = (cfg: QboConfig, code: string) =>
  tokenCall(cfg, new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: integrationRedirectUri("quickbooks", cfg.appUrl) }));
export const refreshQbo = (cfg: QboConfig) => (refreshToken: string) => tokenCall(cfg, new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken }));

/** Revokes the refresh token (and with it every access token). Best effort; returns success. */
export async function revokeQbo(cfg: QboConfig, token: string): Promise<boolean> {
  try {
    const r = await httpRequest(cfg.revokeUrl, {
      method: "POST",
      headers: { authorization: basicAuth(cfg.clientId!, cfg.clientSecret!), "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ token }),
      timeoutMs: 10_000,
    });
    return r.ok;
  } catch {
    return false;
  }
}

export interface QboFault { message: string; code: string | null; detail: string | null; type: string | null }
export function parseFault(json: unknown): QboFault | null {
  const f = (json as { Fault?: { type?: string; Error?: { Message?: string; Detail?: string; code?: string }[] } })?.Fault;
  const e = f?.Error?.[0];
  if (!f || !e) return null;
  return { message: e.Message ?? "QuickBooks error", code: e.code ?? null, detail: e.Detail ?? null, type: f.type ?? null };
}

export class QboApiError extends IntegrationError {
  constructor(public fault: QboFault | null, status: number, retryable = false) {
    super(fault ? `QuickBooks: ${fault.detail || fault.message}${fault.code ? ` (code ${fault.code})` : ""}` : `QuickBooks returned ${status}`, { retryable, status, code: fault?.code ?? String(status) });
  }
}

/**
 * One Accounting API call for the connection's company. Adds minorversion and requestid, refreshes
 * the token when needed and once more on a 401, maps 429/5xx to retryable errors and Faults to
 * QboApiError.
 */
export async function qboApi<T = Record<string, unknown>>(
  cfg: QboConfig,
  conn: ConnectionRow,
  method: "GET" | "POST",
  path: string,
  o: { query?: Record<string, string>; body?: unknown; requestId?: string } = {},
): Promise<T> {
  if (!conn.externalAccountId) throw new IntegrationError("No QuickBooks company on this connection.", { retryable: false });
  const u = new URL(`${cfg.apiBase}/v3/company/${encodeURIComponent(conn.externalAccountId)}/${path}`);
  for (const [k, v] of Object.entries(o.query ?? {})) u.searchParams.set(k, v);
  u.searchParams.set("minorversion", String(cfg.minorVersion));
  if (o.requestId) u.searchParams.set("requestid", o.requestId.slice(0, 50));
  assertQboEndpointAllowed(cfg, u.toString(), process.env);

  let token = await accessTokenFor(conn, refreshQbo(cfg));
  for (let attempt = 0; ; attempt++) {
    const r = await httpRequest<T>(u.toString(), {
      method,
      headers: { authorization: `Bearer ${token}`, accept: "application/json", ...(o.body !== undefined ? { "content-type": "application/json" } : {}) },
      body: o.body !== undefined ? qboJson(o.body) : undefined,
    });
    if (r.status === 401 && attempt === 0) {
      token = await accessTokenFor(conn, refreshQbo(cfg), { force: true, staleAccessToken: token });
      continue;
    }
    if (r.status === 401) throw new ReauthRequiredError("QuickBooks rejected the connection. Reconnect QuickBooks.");
    throwIfTransient(r, "QuickBooks");
    if (!r.ok) {
      const fault = parseFault(r.json);
      // 3200/3100: authorization faults surfaced as 403 — the app lost access to this company.
      if (r.status === 403 && fault?.code && ["3100", "3200"].includes(fault.code)) throw new ReauthRequiredError("QuickBooks denied access to this company. Reconnect QuickBooks.");
      throw new QboApiError(fault, r.status, false);
    }
    // QBO can answer 200 with a Fault body (e.g. batch / some validation paths).
    const fault = parseFault(r.json);
    if (fault) throw new QboApiError(fault, r.status, false);
    return (r.json ?? {}) as T;
  }
}

export async function qboQuery<T = Record<string, unknown>>(cfg: QboConfig, conn: ConnectionRow, q: string): Promise<T> {
  return qboApi<T>(cfg, conn, "GET", "query", { query: { query: q } });
}
