import "server-only";
import { createPrivateKey, createPublicKey, sign, verify, type JsonWebKey, type KeyObject } from "node:crypto";

/**
 * Minimal JOSE helpers built on node:crypto (no third-party JWT library).
 * Supports exactly what Sign in with Google / Apple need: RS256 and ES256 compact JWS.
 */

export class JwtError extends Error {
  constructor(public reason: "malformed" | "alg" | "kid" | "signature" | "iss" | "aud" | "exp" | "iat" | "nonce" | "jwks", message: string) {
    super(message);
  }
}

const b64u = (b: Buffer | string) => Buffer.from(b).toString("base64url");
const b64uJson = (o: unknown) => b64u(JSON.stringify(o));

export interface JwtHeader { alg: string; kid?: string; typ?: string }
export type JwtClaims = Record<string, unknown> & { iss?: string; aud?: string | string[]; sub?: string; exp?: number; iat?: number; nonce?: string };

export function decodeJwt(token: string): { header: JwtHeader; claims: JwtClaims; signingInput: string; signature: Buffer } {
  if (typeof token !== "string" || token.length > 16_384) throw new JwtError("malformed", "Token is not a JWT");
  const parts = token.split(".");
  if (parts.length !== 3 || parts.some((p) => !/^[A-Za-z0-9_-]*$/.test(p))) throw new JwtError("malformed", "Token is not a JWT");
  try {
    const header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8")) as JwtHeader;
    const claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as JwtClaims;
    if (!header || typeof header !== "object" || !claims || typeof claims !== "object" || Array.isArray(claims)) throw new Error("shape");
    return { header, claims, signingInput: `${parts[0]}.${parts[1]}`, signature: Buffer.from(parts[2], "base64url") };
  } catch {
    throw new JwtError("malformed", "Token is not a JWT");
  }
}

const ALGS = { RS256: { kty: "RSA" }, ES256: { kty: "EC" } } as const;
type Alg = keyof typeof ALGS;

/** Verify a compact JWS signature with a public key. ES256 signatures are raw r||s (IEEE P1363), per RFC 7518. */
export function verifySignature(alg: string, signingInput: string, signature: Buffer, key: KeyObject): boolean {
  if (alg === "RS256") return verify("sha256", Buffer.from(signingInput), key, signature);
  if (alg === "ES256") {
    if (signature.length !== 64) return false;
    return verify("sha256", Buffer.from(signingInput), { key, dsaEncoding: "ieee-p1363" }, signature);
  }
  return false;
}

/** Sign an ES256 JWT with a PKCS#8 PEM private key (e.g. an Apple .p8 key). */
export function signEs256Jwt(header: Record<string, unknown>, claims: Record<string, unknown>, pkcs8Pem: string): string {
  const input = `${b64uJson({ ...header, alg: "ES256" })}.${b64uJson(claims)}`;
  const sig = sign("sha256", Buffer.from(input), { key: createPrivateKey(pkcs8Pem), dsaEncoding: "ieee-p1363" });
  return `${input}.${b64u(sig)}`;
}

/* ─────────── JWKS fetch + cache ─────────── */

interface Jwk extends JsonWebKey { kid?: string; kty?: string; use?: string; alg?: string }
const JWKS_TTL_MS = 60 * 60e3; // providers rotate keys slowly and publish new ones in advance
const JWKS_MIN_REFETCH_MS = 60e3; // cooldown between fetch attempts (unknown kid / failures): no amplification
const JWKS_MAX_STALE_MS = 24 * 60 * 60e3; // stale-if-error: keep using last-known keys this long while the endpoint is down
const jwksCache = new Map<string, { keys: Jwk[]; fetchedAt: number }>();
const jwksLastAttempt = new Map<string, number>();

export function clearJwksCache() {
  jwksCache.clear();
  jwksLastAttempt.clear();
}

async function fetchJwks(url: string): Promise<Jwk[]> {
  jwksLastAttempt.set(url, Date.now());
  let res: Response;
  try {
    res = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(8000), cache: "no-store" });
  } catch {
    throw new JwtError("jwks", "Could not reach the sign-in provider's key endpoint");
  }
  if (!res.ok) throw new JwtError("jwks", `Key endpoint returned ${res.status}`);
  const body = (await res.json().catch(() => null)) as { keys?: unknown } | null;
  if (!body || !Array.isArray(body.keys)) throw new JwtError("jwks", "Key endpoint returned no keys");
  const keys = body.keys.filter((k): k is Jwk => !!k && typeof k === "object");
  jwksCache.set(url, { keys, fetchedAt: Date.now() });
  return keys;
}

/**
 * Candidate verification keys for (kid, alg). Fresh cache → used as is. Expired cache → refetch,
 * but if that fails keep serving the stale keys (up to JWKS_MAX_STALE_MS). A kid we don't know
 * triggers one refetch (key rotation), rate-limited by JWKS_MIN_REFETCH_MS. Without a kid, every
 * key of the right type is a candidate and the caller tries each.
 */
export async function getJwks(jwksUrl: string, kid: string | undefined, alg: Alg): Promise<KeyObject[]> {
  const match = (keys: Jwk[]) =>
    keys.filter((k) => (kid ? k.kid === kid : true) && k.kty === ALGS[alg].kty && (!k.use || k.use === "sig") && (!k.alg || k.alg === alg));
  const now = Date.now();
  const cached = jwksCache.get(jwksUrl);
  const coolingDown = () => Date.now() - (jwksLastAttempt.get(jwksUrl) ?? 0) < JWKS_MIN_REFETCH_MS;

  let keys: Jwk[] | undefined = cached && now - cached.fetchedAt < JWKS_TTL_MS ? cached.keys : undefined;
  if (!keys) {
    if (!cached) keys = await fetchJwks(jwksUrl);
    else if (coolingDown() && now - cached.fetchedAt < JWKS_MAX_STALE_MS) keys = cached.keys; // a refresh just failed: don't hammer the endpoint
    else {
      try {
        keys = await fetchJwks(jwksUrl);
      } catch (e) {
        if (now - cached.fetchedAt >= JWKS_MAX_STALE_MS) throw e;
        console.warn(`JWKS refresh failed for ${jwksUrl}; using cached keys`);
        keys = cached.keys;
      }
    }
  }
  let found = match(keys);
  if (!found.length && kid && !coolingDown()) {
    try {
      found = match(await fetchJwks(jwksUrl));
    } catch {
      /* fall through to "kid not found" */
    }
  }
  const out: KeyObject[] = [];
  for (const jwk of found) {
    try {
      out.push(createPublicKey({ key: jwk, format: "jwk" }));
    } catch {
      /* skip malformed key */
    }
  }
  if (!out.length) throw new JwtError("kid", "Signing key not found");
  return out;
}

/* ─────────── ID token verification ─────────── */

export interface VerifyIdTokenOptions {
  jwksUrl: string;
  issuers: string[];
  audience: string;
  nonce: string;
  /** Allowed clock skew in seconds (default 60). */
  skewSec?: number;
  now?: number;
}

/**
 * Verifies an OIDC id_token: algorithm allow-list (RS256/ES256 only, never "none"/HS*),
 * signature against the provider JWKS, iss, aud, exp, iat and nonce.
 * email_verified is returned normalised for the caller to enforce (it is a policy decision).
 */
export async function verifyIdToken(token: string, o: VerifyIdTokenOptions): Promise<JwtClaims> {
  const { header, claims, signingInput, signature } = decodeJwt(token);
  if (header.alg !== "RS256" && header.alg !== "ES256") throw new JwtError("alg", `Unsupported algorithm ${String(header.alg)}`);
  const keys = await getJwks(o.jwksUrl, header.kid, header.alg);
  const alg = header.alg;
  if (!keys.some((key) => verifySignature(alg, signingInput, signature, key))) throw new JwtError("signature", "Bad signature");
  const now = Math.floor((o.now ?? Date.now()) / 1000);
  const skew = o.skewSec ?? 60;
  if (typeof claims.iss !== "string" || !o.issuers.includes(claims.iss)) throw new JwtError("iss", "Wrong issuer");
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.includes(o.audience)) throw new JwtError("aud", "Wrong audience");
  if (Array.isArray(claims.aud) && claims.aud.length > 1 && claims.azp !== undefined && claims.azp !== o.audience) throw new JwtError("aud", "Wrong authorized party");
  if (typeof claims.exp !== "number" || claims.exp + skew < now) throw new JwtError("exp", "Token expired");
  if (typeof claims.iat === "number" && claims.iat - skew > now) throw new JwtError("iat", "Token issued in the future");
  if (typeof claims.sub !== "string" || !claims.sub) throw new JwtError("malformed", "Token has no subject");
  if (typeof claims.nonce !== "string" || !safeStrEq(claims.nonce, o.nonce)) throw new JwtError("nonce", "Nonce mismatch");
  return claims;
}

/** Google sends a boolean; Apple sends "true"/"false" strings. */
export function emailVerifiedClaim(v: unknown): boolean {
  return v === true || v === "true";
}

function safeStrEq(a: string, b: string) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
