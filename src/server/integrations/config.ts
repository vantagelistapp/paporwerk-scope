/**
 * Integrations configuration — pure (no DB, no network), unit-tested in tests/unit/integrations-core.test.ts.
 *
 * Everything is OFF unless explicitly configured:
 *  - QuickBooks Online: QUICKBOOKS_ENABLED=true + QBO_CLIENT_ID + QBO_CLIENT_SECRET. Sandbox by
 *    default. The PRODUCTION API (real companies, real books) is refused unless
 *    QBO_ENVIRONMENT=production AND INTEGRATIONS_LIVE_APPROVED=true.
 *  - Google Calendar: GOOGLE_CALENDAR_ENABLED=true + GOOGLE_CLIENT_ID + GOOGLE_CLIENT_SECRET (the
 *    same OAuth client as "Sign in with Google", with a separate, incremental consent).
 *
 * Endpoint overrides (QBO_OAUTH_BASE, QBO_API_BASE, GOOGLE_OAUTH_BASE, GOOGLE_CALENDAR_API_BASE)
 * exist for tests against a local mock server. They are honoured only outside production or with
 * INTEGRATIONS_ALLOW_ENDPOINT_OVERRIDE=true, and never for a production QuickBooks environment.
 *
 * Endpoints (checked Dec 2026):
 *  - Intuit OAuth 2.0 (same for sandbox and production; discovery document
 *    https://developer.api.intuit.com/.well-known/openid_configuration):
 *    authorize https://appcenter.intuit.com/connect/oauth2,
 *    token https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer,
 *    revoke https://developer.api.intuit.com/v2/oauth2/tokens/revoke.
 *  - QBO Accounting API v3: https://sandbox-quickbooks.api.intuit.com (sandbox) /
 *    https://quickbooks.api.intuit.com (production); `minorversion` ≥ 75 required since Aug 2025.
 *  - Google OAuth: https://accounts.google.com/o/oauth2/v2/auth, https://oauth2.googleapis.com/token,
 *    https://oauth2.googleapis.com/revoke. Calendar API v3: https://www.googleapis.com/calendar/v3.
 */

type EnvLike = Record<string, string | undefined>;
const val = (e: EnvLike, k: string) => {
  const v = e[k];
  return v && v.trim() ? v.trim() : null;
};

export const QBO_PRODUCTION_API = "https://quickbooks.api.intuit.com";
export const QBO_SANDBOX_API = "https://sandbox-quickbooks.api.intuit.com";
export const QBO_SCOPES = "com.intuit.quickbooks.accounting";
/**
 * Least privilege for Calendar: `calendar.app.created` lets us create ONE secondary calendar
 * ("Paporwerk Scope") and manage events only on calendars this app created. We never see the
 * person's other calendars or events. (`calendar.events` would grant edit access to every event
 * on every calendar; `calendar` would add sharing and deleting whole calendars.)
 */
export const GOOGLE_CALENDAR_SCOPE = "https://www.googleapis.com/auth/calendar.app.created";
export const GOOGLE_IDENTITY_SCOPES = "openid email";

export interface QboConfig {
  enabled: boolean;
  /** Operator-facing reason (never contains secrets). Null when enabled. */
  disabledReason: string | null;
  requested: boolean;
  environment: "sandbox" | "production";
  clientId: string | null;
  clientSecret: string | null;
  minorVersion: number;
  authorizeUrl: string;
  tokenUrl: string;
  revokeUrl: string;
  apiBase: string;
  appUrl: string;
  /** True when a test endpoint override is active. */
  overridden: boolean;
}

export interface GoogleCalendarConfig {
  enabled: boolean;
  disabledReason: string | null;
  requested: boolean;
  clientId: string | null;
  clientSecret: string | null;
  authorizeUrl: string;
  tokenUrl: string;
  revokeUrl: string;
  apiBase: string;
  appUrl: string;
  overridden: boolean;
}

const trimSlash = (s: string) => s.replace(/\/+$/, "");
const appUrlOf = (e: EnvLike) => trimSlash(val(e, "APP_URL") ?? "http://localhost:3000");

/** Overrides allowed here? (tests, local dev, or the explicit flag). */
export function overridesAllowed(e: EnvLike): boolean {
  return e.NODE_ENV !== "production" || e.INTEGRATIONS_ALLOW_ENDPOINT_OVERRIDE === "true";
}
function overrideBase(e: EnvLike, k: string): string | null {
  const v = val(e, k);
  if (!v || !overridesAllowed(e)) return null;
  try {
    const u = new URL(v);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return trimSlash(u.toString());
  } catch {
    return null;
  }
}

export function resolveQboConfig(e: EnvLike): QboConfig {
  const requested = e.QUICKBOOKS_ENABLED === "true" || e.QUICKBOOKS_ENABLED === "1";
  const environment = val(e, "QBO_ENVIRONMENT") === "production" ? "production" : "sandbox";
  const mv = Number(val(e, "QBO_MINOR_VERSION") ?? "75");
  const oauthOverride = environment === "sandbox" ? overrideBase(e, "QBO_OAUTH_BASE") : null;
  const apiOverride = environment === "sandbox" ? overrideBase(e, "QBO_API_BASE") : null;
  const base = {
    requested,
    environment: environment as "sandbox" | "production",
    clientId: val(e, "QBO_CLIENT_ID"),
    clientSecret: val(e, "QBO_CLIENT_SECRET"),
    minorVersion: Number.isInteger(mv) && mv >= 75 ? mv : 75,
    authorizeUrl: oauthOverride ? `${oauthOverride}/connect/oauth2` : "https://appcenter.intuit.com/connect/oauth2",
    tokenUrl: oauthOverride ? `${oauthOverride}/oauth2/v1/tokens/bearer` : "https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer",
    revokeUrl: oauthOverride ? `${oauthOverride}/v2/oauth2/tokens/revoke` : "https://developer.api.intuit.com/v2/oauth2/tokens/revoke",
    apiBase: apiOverride ?? (environment === "production" ? QBO_PRODUCTION_API : QBO_SANDBOX_API),
    appUrl: appUrlOf(e),
    overridden: !!(oauthOverride || apiOverride),
  };
  const off = (disabledReason: string): QboConfig => ({ ...base, enabled: false, disabledReason });
  if (!requested) return off("QUICKBOOKS_ENABLED is not true");
  if (!base.clientId || !base.clientSecret) return off("QBO_CLIENT_ID / QBO_CLIENT_SECRET are not set");
  if (environment === "production" && e.INTEGRATIONS_LIVE_APPROVED !== "true")
    return off("QBO_ENVIRONMENT is production but INTEGRATIONS_LIVE_APPROVED is not true — syncing real books needs the owner's approval");
  return { ...base, enabled: true, disabledReason: null };
}

/**
 * Defence in depth: refuses any request to the PRODUCTION QuickBooks API unless the configuration
 * is an approved production one. Called before every Accounting API request.
 */
export function assertQboEndpointAllowed(cfg: Pick<QboConfig, "environment" | "enabled">, url: string, e: EnvLike) {
  const host = new URL(url).host;
  if (host === new URL(QBO_PRODUCTION_API).host && !(cfg.enabled && cfg.environment === "production" && e.INTEGRATIONS_LIVE_APPROVED === "true")) {
    throw new Error("Refusing to call the production QuickBooks API without QBO_ENVIRONMENT=production and INTEGRATIONS_LIVE_APPROVED=true");
  }
}

export function resolveGoogleCalendarConfig(e: EnvLike): GoogleCalendarConfig {
  const requested = e.GOOGLE_CALENDAR_ENABLED === "true" || e.GOOGLE_CALENDAR_ENABLED === "1";
  const oauthOverride = overrideBase(e, "GOOGLE_OAUTH_BASE");
  const apiOverride = overrideBase(e, "GOOGLE_CALENDAR_API_BASE");
  const base = {
    requested,
    clientId: val(e, "GOOGLE_CLIENT_ID"),
    clientSecret: val(e, "GOOGLE_CLIENT_SECRET"),
    authorizeUrl: oauthOverride ? `${oauthOverride}/o/oauth2/v2/auth` : "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: oauthOverride ? `${oauthOverride}/token` : "https://oauth2.googleapis.com/token",
    revokeUrl: oauthOverride ? `${oauthOverride}/revoke` : "https://oauth2.googleapis.com/revoke",
    apiBase: apiOverride ? `${apiOverride}/calendar/v3` : "https://www.googleapis.com/calendar/v3",
    appUrl: appUrlOf(e),
    overridden: !!(oauthOverride || apiOverride),
  };
  const off = (disabledReason: string): GoogleCalendarConfig => ({ ...base, enabled: false, disabledReason });
  if (!requested) return off("GOOGLE_CALENDAR_ENABLED is not true");
  if (!base.clientId || !base.clientSecret) return off("GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET are not set");
  return { ...base, enabled: true, disabledReason: null };
}

export const INTEGRATION_PROVIDERS = ["quickbooks", "google_calendar"] as const;
export type IntegrationProvider = (typeof INTEGRATION_PROVIDERS)[number];
/** URL segment ↔ provider id. */
export const PROVIDER_SLUG: Record<IntegrationProvider, string> = { quickbooks: "quickbooks", google_calendar: "google-calendar" };
export const providerFromSlug = (slug: string): IntegrationProvider | null =>
  (Object.entries(PROVIDER_SLUG).find(([, s]) => s === slug)?.[0] as IntegrationProvider | undefined) ?? null;
export const PROVIDER_LABEL: Record<IntegrationProvider, string> = { quickbooks: "QuickBooks", google_calendar: "Google Calendar" };

export function integrationRedirectUri(provider: IntegrationProvider, appUrl: string) {
  return `${trimSlash(appUrl)}/api/integrations/${PROVIDER_SLUG[provider]}/callback`;
}

/* ─────────── Retry policy (shared by both providers) ─────────── */

export const MAX_SYNC_ATTEMPTS = 6;

/**
 * Delay before attempt `nextAttempt` (2, 3, …): honours Retry-After (capped at 1 h), otherwise
 * exponential backoff 30 s · 2^(n−2) capped at 1 h, with ±20 % jitter (`rand` ∈ [0,1)).
 */
export function retryDelayMs(nextAttempt: number, retryAfterMs: number | null = null, rand: number = Math.random()): number {
  const cap = 60 * 60_000;
  if (retryAfterMs != null && retryAfterMs > 0) return Math.min(cap, Math.ceil(retryAfterMs) + Math.floor(rand * 1000));
  const base = Math.min(cap, 30_000 * 2 ** Math.max(0, nextAttempt - 2));
  return Math.round(base * (0.8 + 0.4 * rand));
}

/** Retry-After header → milliseconds (seconds or an HTTP date). */
export function parseRetryAfter(h: string | null | undefined, now = Date.now()): number | null {
  if (!h) return null;
  if (/^\d+(\.\d+)?$/.test(h.trim())) return Math.round(Number(h.trim()) * 1000);
  const t = Date.parse(h);
  return Number.isNaN(t) ? null : Math.max(0, t - now);
}
