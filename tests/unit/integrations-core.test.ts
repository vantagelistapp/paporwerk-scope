import { describe, expect, it } from "vitest";
import {
  assertQboEndpointAllowed, integrationRedirectUri, parseRetryAfter, providerFromSlug, QBO_PRODUCTION_API, QBO_SANDBOX_API, resolveGoogleCalendarConfig, resolveQboConfig, retryDelayMs,
} from "@/server/integrations/config";
import { decryptToken, encryptToken, encryptedKeyId, TokenDecryptError, tokenKeys } from "@/server/integrations/crypto";
import { flowCookieValue, parseFlowCookie, signState, verifyState } from "@/server/integrations/oauth-state";

const QBO_ON = { QUICKBOOKS_ENABLED: "true", QBO_CLIENT_ID: "ABfakeclient", QBO_CLIENT_SECRET: "fakesecret", APP_URL: "https://scope.test/" };

describe("QuickBooks config + live guard", () => {
  it("is off by default and says why", () => {
    const c = resolveQboConfig({});
    expect(c.enabled).toBe(false);
    expect(c.disabledReason).toMatch(/QUICKBOOKS_ENABLED/);
    expect(resolveQboConfig({ QUICKBOOKS_ENABLED: "true" }).disabledReason).toMatch(/QBO_CLIENT_ID/);
  });
  it("defaults to the sandbox API with minor version 75", () => {
    const c = resolveQboConfig(QBO_ON);
    expect(c.enabled).toBe(true);
    expect(c.environment).toBe("sandbox");
    expect(c.apiBase).toBe(QBO_SANDBOX_API);
    expect(c.minorVersion).toBe(75);
    expect(c.tokenUrl).toBe("https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer");
    expect(c.authorizeUrl).toBe("https://appcenter.intuit.com/connect/oauth2");
    expect(c.revokeUrl).toBe("https://developer.api.intuit.com/v2/oauth2/tokens/revoke");
    expect(resolveQboConfig({ ...QBO_ON, QBO_MINOR_VERSION: "40" }).minorVersion).toBe(75);
  });
  it("refuses production unless INTEGRATIONS_LIVE_APPROVED=true", () => {
    const off = resolveQboConfig({ ...QBO_ON, QBO_ENVIRONMENT: "production" });
    expect(off.enabled).toBe(false);
    expect(off.disabledReason).toMatch(/INTEGRATIONS_LIVE_APPROVED/);
    const on = resolveQboConfig({ ...QBO_ON, QBO_ENVIRONMENT: "production", INTEGRATIONS_LIVE_APPROVED: "true" });
    expect(on.enabled).toBe(true);
    expect(on.apiBase).toBe(QBO_PRODUCTION_API);
  });
  it("blocks any request to the production API host without approval (defence in depth)", () => {
    const sandbox = resolveQboConfig(QBO_ON);
    expect(() => assertQboEndpointAllowed(sandbox, `${QBO_PRODUCTION_API}/v3/company/1/invoice`, QBO_ON)).toThrow(/production QuickBooks/);
    expect(() => assertQboEndpointAllowed(sandbox, `${QBO_SANDBOX_API}/v3/company/1/invoice`, QBO_ON)).not.toThrow();
    const live = { ...QBO_ON, QBO_ENVIRONMENT: "production", INTEGRATIONS_LIVE_APPROVED: "true" };
    expect(() => assertQboEndpointAllowed(resolveQboConfig(live), `${QBO_PRODUCTION_API}/v3/company/1/invoice`, live)).not.toThrow();
  });
  it("honours test endpoint overrides only outside production or with the flag, never for production QBO", () => {
    const o = { ...QBO_ON, QBO_OAUTH_BASE: "http://127.0.0.1:4555", QBO_API_BASE: "http://127.0.0.1:4555" };
    expect(resolveQboConfig({ ...o, NODE_ENV: "test" }).apiBase).toBe("http://127.0.0.1:4555");
    expect(resolveQboConfig({ ...o, NODE_ENV: "production" }).apiBase).toBe(QBO_SANDBOX_API);
    expect(resolveQboConfig({ ...o, NODE_ENV: "production", INTEGRATIONS_ALLOW_ENDPOINT_OVERRIDE: "true" }).tokenUrl).toBe("http://127.0.0.1:4555/oauth2/v1/tokens/bearer");
    const prod = resolveQboConfig({ ...o, NODE_ENV: "test", QBO_ENVIRONMENT: "production", INTEGRATIONS_LIVE_APPROVED: "true" });
    expect(prod.apiBase).toBe(QBO_PRODUCTION_API);
    expect(prod.overridden).toBe(false);
  });
  it("redirect URIs and slugs", () => {
    expect(integrationRedirectUri("quickbooks", "https://scope.test/")).toBe("https://scope.test/api/integrations/quickbooks/callback");
    expect(integrationRedirectUri("google_calendar", "https://scope.test")).toBe("https://scope.test/api/integrations/google-calendar/callback");
    expect(providerFromSlug("google-calendar")).toBe("google_calendar");
    expect(providerFromSlug("google_calendar")).toBeNull();
  });
});

describe("Google Calendar config", () => {
  it("needs the flag and the Google client", () => {
    expect(resolveGoogleCalendarConfig({ GOOGLE_CLIENT_ID: "x", GOOGLE_CLIENT_SECRET: "y" }).enabled).toBe(false);
    expect(resolveGoogleCalendarConfig({ GOOGLE_CALENDAR_ENABLED: "true" }).disabledReason).toMatch(/GOOGLE_CLIENT_ID/);
    const c = resolveGoogleCalendarConfig({ GOOGLE_CALENDAR_ENABLED: "true", GOOGLE_CLIENT_ID: "x", GOOGLE_CLIENT_SECRET: "y" });
    expect(c.enabled).toBe(true);
    expect(c.apiBase).toBe("https://www.googleapis.com/calendar/v3");
    expect(c.tokenUrl).toBe("https://oauth2.googleapis.com/token");
  });
});

describe("token encryption (AES-256-GCM)", () => {
  const env = { INTEGRATIONS_ENCRYPTION_KEY: "a".repeat(64) };
  it("round-trips and never stores plaintext", () => {
    const keys = tokenKeys(env);
    const enc = encryptToken("refresh-token-123", "integration:c1:refresh", keys);
    expect(enc).not.toContain("refresh-token-123");
    expect(enc.startsWith(`v1.${keys[0].id}.`)).toBe(true);
    expect(decryptToken(enc, "integration:c1:refresh", keys)).toBe("refresh-token-123");
    // Random IV: two encryptions differ.
    expect(encryptToken("x", "a", keys)).not.toBe(encryptToken("x", "a", keys));
  });
  it("detects tampering with ciphertext, tag, IV or the bound row/field", () => {
    const keys = tokenKeys(env);
    const enc = encryptToken("secret-token", "integration:c1:access", keys);
    const parts = enc.split(".");
    const flip = (s: string) => {
      const b = Buffer.from(s, "base64url");
      b[0] ^= 1;
      return b.toString("base64url");
    };
    for (const i of [2, 3, 4]) {
      const bad = [...parts];
      bad[i] = flip(bad[i]);
      expect(() => decryptToken(bad.join("."), "integration:c1:access", keys)).toThrow(TokenDecryptError);
    }
    expect(() => decryptToken(enc, "integration:c2:access", keys)).toThrow(TokenDecryptError);
    expect(() => decryptToken(enc, "integration:c1:refresh", keys)).toThrow(TokenDecryptError);
    expect(() => decryptToken("garbage", "x", keys)).toThrow(TokenDecryptError);
  });
  it("decrypts with a previous key during rotation and refuses unknown keys", () => {
    const oldKeys = tokenKeys({ INTEGRATIONS_ENCRYPTION_KEY: "old-secret-that-is-long-enough-to-stretch-0001" });
    const enc = encryptToken("tok", "aad", oldKeys);
    const rotated = tokenKeys({ INTEGRATIONS_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"), INTEGRATIONS_ENCRYPTION_KEY_PREVIOUS: "old-secret-that-is-long-enough-to-stretch-0001" });
    expect(rotated).toHaveLength(2);
    expect(decryptToken(enc, "aad", rotated)).toBe("tok");
    expect(encryptedKeyId(encryptToken("tok", "aad", rotated))).toBe(rotated[0].id);
    expect(() => decryptToken(enc, "aad", tokenKeys({ INTEGRATIONS_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64") }))).toThrow(/not configured/);
  });
  it("derives a key from APP_SECRET (HKDF) when no dedicated key is set; rejects short keys", () => {
    const a = tokenKeys({ APP_SECRET: "x".repeat(40) });
    const b = tokenKeys({ APP_SECRET: "y".repeat(40) });
    expect(a[0].id).not.toBe(b[0].id);
    expect(a[0].key).toHaveLength(32);
    expect(() => tokenKeys({ INTEGRATIONS_ENCRYPTION_KEY: "short" })).toThrow(/32/);
  });
});

describe("OAuth state", () => {
  const secret = "s".repeat(40);
  const base = { p: "quickbooks" as const, o: "org-1", u: "user-1", s: "session-hash-1" };
  const expect0 = { provider: "quickbooks" as const, sessionId: "session-hash-1", orgId: "org-1", userId: "user-1" };
  it("accepts a fresh state from the same session with the matching cookie nonce", () => {
    const { state, claims } = signState(base, secret, 1_000_000);
    expect(verifyState(state, { ...expect0, cookieNonce: claims.n }, secret, 1_000_000 + 60_000)).toMatchObject({ ok: true });
  });
  it("rejects expired, tampered, foreign-session, wrong-provider, wrong-nonce and wrong-user states", () => {
    const { state, claims } = signState(base, secret, 1_000_000);
    const ok = { ...expect0, cookieNonce: claims.n };
    expect(verifyState(state, ok, secret, 1_000_000 + 11 * 60_000)).toEqual({ ok: false, reason: "expired" });
    const [body, mac] = state.split(".");
    const forged = Buffer.from(JSON.stringify({ ...claims, u: "attacker" })).toString("base64url");
    expect(verifyState(`${forged}.${mac}`, ok, secret, 1_000_000)).toEqual({ ok: false, reason: "signature" });
    expect(verifyState(`${body}.${mac}`, ok, "other-secret".repeat(4), 1_000_000)).toEqual({ ok: false, reason: "signature" });
    expect(verifyState(state, { ...ok, sessionId: "another-session" }, secret, 1_000_000)).toEqual({ ok: false, reason: "session" });
    expect(verifyState(state, { ...ok, sessionId: null }, secret, 1_000_000)).toEqual({ ok: false, reason: "session" });
    expect(verifyState(state, { ...ok, userId: "user-2" }, secret, 1_000_000)).toEqual({ ok: false, reason: "session" });
    expect(verifyState(state, { ...ok, provider: "google_calendar" }, secret, 1_000_000)).toEqual({ ok: false, reason: "provider" });
    expect(verifyState(state, { ...ok, cookieNonce: "nope" }, secret, 1_000_000)).toEqual({ ok: false, reason: "nonce" });
    expect(verifyState(state, { ...ok, cookieNonce: null }, secret, 1_000_000)).toEqual({ ok: false, reason: "nonce" });
    expect(verifyState(null, ok, secret)).toEqual({ ok: false, reason: "missing" });
    expect(verifyState("a.b.c", ok, secret)).toEqual({ ok: false, reason: "malformed" });
  });
  it("flow cookie carries nonce + PKCE verifier", () => {
    expect(parseFlowCookie(flowCookieValue("n1", "v1"))).toEqual({ nonce: "n1", verifier: "v1" });
    expect(parseFlowCookie(flowCookieValue("n1", null))).toEqual({ nonce: "n1", verifier: null });
    expect(parseFlowCookie("")).toBeNull();
  });
});

describe("retry policy", () => {
  it("backs off exponentially with jitter, capped at an hour", () => {
    expect(retryDelayMs(2, null, 0.5)).toBe(30_000);
    expect(retryDelayMs(3, null, 0.5)).toBe(60_000);
    expect(retryDelayMs(5, null, 0.5)).toBe(240_000);
    expect(retryDelayMs(2, null, 0)).toBe(24_000);
    expect(retryDelayMs(20, null, 0.5)).toBe(3_600_000);
  });
  it("honours Retry-After (seconds or HTTP date)", () => {
    expect(parseRetryAfter("7")).toBe(7000);
    expect(parseRetryAfter(new Date(10_000 + 5000).toUTCString(), 10_000)).toBeGreaterThanOrEqual(4000);
    expect(parseRetryAfter(null)).toBeNull();
    expect(retryDelayMs(2, 7000, 0)).toBe(7000);
    expect(retryDelayMs(2, 99 * 3_600_000, 0)).toBe(3_600_000);
  });
});
