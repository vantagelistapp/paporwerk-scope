import "server-only";
import { createHash } from "node:crypto";
import { env, type Env } from "@/server/env";
import { emailVerifiedClaim, signEs256Jwt, verifyIdToken } from "./jwt";

export const OAUTH_PROVIDERS = ["google", "apple"] as const;
export type OAuthProviderId = (typeof OAUTH_PROVIDERS)[number];
export const isOAuthProvider = (p: string): p is OAuthProviderId => (OAUTH_PROVIDERS as readonly string[]).includes(p);
export const PROVIDER_LABEL: Record<OAuthProviderId, string> = { google: "Google", apple: "Apple" };

/** Normalised identity returned by a provider after a verified id_token. */
export interface OAuthProfile {
  provider: OAuthProviderId;
  subject: string;
  email: string | null;
  emailVerified: boolean;
  name: string | null;
  isPrivateEmail?: boolean;
  /**
   * Apple only: the refresh token from the code exchange. Stored encrypted so that deleting the
   * account can revoke it at Apple (App Review guideline 5.1.1(v)). Never logged.
   */
  refreshToken?: string | null;
}

interface ProviderConfig {
  id: OAuthProviderId;
  clientId: string;
  authorizeUrl: string;
  tokenUrl: string;
  jwksUrl: string;
  issuers: string[];
  scope: string;
  /** Apple returns the code via a cross-site POST (required when requesting name/email scopes). */
  responseMode: "query" | "form_post";
  /** PKCE (S256). Used for Google; Apple's documented web flow is a confidential client with state + nonce. */
  pkce: boolean;
  clientSecret: () => string;
  extraParams?: Record<string, string>;
}

export function redirectUri(provider: OAuthProviderId, e: Pick<Env, "APP_URL"> = env()) {
  return `${e.APP_URL.replace(/\/+$/, "")}/api/auth/oauth/${provider}/callback`;
}

/** "\n"-escaped single-line env values → real PEM. */
export function normalizePem(raw: string): string {
  let s = raw.trim().replace(/^["']|["']$/g, "").replace(/\\n/g, "\n").replace(/\r/g, "");
  if (!s.includes("-----BEGIN")) s = `-----BEGIN PRIVATE KEY-----\n${s.replace(/\s+/g, "")}\n-----END PRIVATE KEY-----`;
  return s.endsWith("\n") ? s : `${s}\n`;
}

/**
 * Apple's client_secret: an ES256 JWT signed with the .p8 key.
 * https://developer.apple.com/documentation/accountorganizationaldatasharing/creating-a-client-secret
 */
export function appleClientSecret(o: { teamId: string; clientId: string; keyId: string; privateKey: string }, nowMs = Date.now(), ttlSec = 300): string {
  const iat = Math.floor(nowMs / 1000);
  return signEs256Jwt({ kid: o.keyId }, { iss: o.teamId, iat, exp: iat + ttlSec, aud: "https://appleid.apple.com", sub: o.clientId }, normalizePem(o.privateKey));
}

export function providerConfig(id: OAuthProviderId, e: Env = env()): ProviderConfig | null {
  if (id === "google") {
    if (!e.GOOGLE_CLIENT_ID || !e.GOOGLE_CLIENT_SECRET) return null;
    const secret = e.GOOGLE_CLIENT_SECRET;
    return {
      id, clientId: e.GOOGLE_CLIENT_ID,
      authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
      tokenUrl: "https://oauth2.googleapis.com/token",
      jwksUrl: "https://www.googleapis.com/oauth2/v3/certs",
      issuers: ["https://accounts.google.com", "accounts.google.com"],
      scope: "openid email profile",
      responseMode: "query",
      pkce: true,
      clientSecret: () => secret,
      extraParams: { prompt: "select_account" },
    };
  }
  if (!e.APPLE_CLIENT_ID || !e.APPLE_TEAM_ID || !e.APPLE_KEY_ID || !e.APPLE_PRIVATE_KEY) return null;
  const a = { clientId: e.APPLE_CLIENT_ID, teamId: e.APPLE_TEAM_ID, keyId: e.APPLE_KEY_ID, privateKey: e.APPLE_PRIVATE_KEY };
  return {
    id, clientId: a.clientId,
    authorizeUrl: "https://appleid.apple.com/auth/authorize",
    tokenUrl: "https://appleid.apple.com/auth/token",
    jwksUrl: "https://appleid.apple.com/auth/keys",
    issuers: ["https://appleid.apple.com"],
    scope: "name email",
    responseMode: "form_post",
    pkce: false,
    clientSecret: () => appleClientSecret(a),
  };
}

/** Providers with complete configuration — drives which buttons the UI shows. */
export function configuredProviders(e: Env = env()): OAuthProviderId[] {
  return OAUTH_PROVIDERS.filter((p) => providerConfig(p, e) !== null);
}

export const pkceChallenge = (verifier: string) => createHash("sha256").update(verifier).digest("base64url");

export function authorizeUrl(cfg: ProviderConfig, p: { state: string; nonce: string; verifier: string }, e: Pick<Env, "APP_URL"> = env()): string {
  const u = new URL(cfg.authorizeUrl);
  const q: Record<string, string> = {
    response_type: "code",
    client_id: cfg.clientId,
    redirect_uri: redirectUri(cfg.id, e),
    scope: cfg.scope,
    state: p.state,
    nonce: p.nonce,
    ...(cfg.responseMode === "form_post" ? { response_mode: "form_post" } : {}),
    ...(cfg.pkce ? { code_challenge: pkceChallenge(p.verifier), code_challenge_method: "S256" } : {}),
    ...cfg.extraParams,
  };
  for (const [k, v] of Object.entries(q)) u.searchParams.set(k, v);
  return u.toString();
}

export class OAuthFlowError extends Error {
  constructor(public code: string, message: string) {
    super(message);
  }
}

/** Exchanges the authorization code and verifies the returned id_token. */
export async function exchangeCode(
  cfg: ProviderConfig,
  p: { code: string; verifier: string; nonce: string; appleUser?: string | null },
  e: Pick<Env, "APP_URL"> = env(),
): Promise<OAuthProfile> {
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code: p.code,
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret(),
    redirect_uri: redirectUri(cfg.id, e),
    ...(cfg.pkce ? { code_verifier: p.verifier } : {}),
  });
  let res: Response;
  try {
    res = await fetch(cfg.tokenUrl, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body,
      signal: AbortSignal.timeout(10_000),
      cache: "no-store",
    });
  } catch {
    throw new OAuthFlowError("provider", "Could not reach the sign-in provider");
  }
  const json = (await res.json().catch(() => null)) as { id_token?: unknown; error?: unknown; refresh_token?: unknown } | null;
  if (!res.ok || !json || typeof json.id_token !== "string") {
    console.warn(`oauth ${cfg.id} token exchange failed`, res.status, json && typeof json.error === "string" ? json.error : "");
    throw new OAuthFlowError("provider", "The sign-in provider rejected the request");
  }
  const claims = await verifyIdToken(json.id_token, { jwksUrl: cfg.jwksUrl, issuers: cfg.issuers, audience: cfg.clientId, nonce: p.nonce });
  const email = typeof claims.email === "string" && claims.email.includes("@") ? claims.email.trim().toLowerCase().slice(0, 200) : null;
  let name: string | null = typeof claims.name === "string" ? claims.name : null;
  if (cfg.id === "apple" && p.appleUser) name = appleUserName(p.appleUser) ?? name;
  return {
    provider: cfg.id,
    subject: String(claims.sub),
    email,
    emailVerified: !!email && emailVerifiedClaim(claims.email_verified),
    name: name?.trim().slice(0, 120) || null,
    isPrivateEmail: cfg.id === "apple" ? emailVerifiedClaim(claims.is_private_email) : undefined,
    refreshToken: cfg.id === "apple" && typeof json.refresh_token === "string" && json.refresh_token.length <= 4096 ? json.refresh_token : null,
  };
}

export const APPLE_REVOKE_URL = "https://appleid.apple.com/auth/revoke";

/**
 * Sign in with Apple token revocation (https://developer.apple.com/documentation/sign_in_with_apple/revoke_tokens).
 * Called when an account is deleted, so the app disappears from the person's "Sign in with Apple"
 * list. Best effort: returns false when Apple isn't configured or refuses; never throws.
 */
export async function revokeAppleToken(token: string, e: Env = env()): Promise<boolean> {
  const cfg = providerConfig("apple", e);
  if (!cfg || !token) return false;
  try {
    const res = await fetch(APPLE_REVOKE_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: cfg.clientId, client_secret: cfg.clientSecret(), token, token_type_hint: "refresh_token" }),
      signal: AbortSignal.timeout(10_000),
      cache: "no-store",
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Apple posts a `user` JSON field ONLY on the very first authorization:
 * {"name":{"firstName":"Jane","lastName":"Doe"},"email":"..."}. It is not signed, so we only
 * use it for the display name — never for the email or identity.
 */
export function appleUserName(raw: string): string | null {
  try {
    const u = JSON.parse(raw) as { name?: { firstName?: unknown; lastName?: unknown } };
    const parts = [u?.name?.firstName, u?.name?.lastName].filter((x): x is string => typeof x === "string" && !!x.trim()).map((x) => x.trim());
    return parts.length ? parts.join(" ").slice(0, 120) : null;
  } catch {
    return null;
  }
}
