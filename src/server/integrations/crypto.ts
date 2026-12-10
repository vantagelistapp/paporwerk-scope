/**
 * Encryption at rest for integration OAuth tokens: AES-256-GCM with a random 96-bit IV per value and
 * Additional Authenticated Data binding each ciphertext to its row and column (a token copied into
 * another connection or field fails to decrypt).
 *
 * Key: INTEGRATIONS_ENCRYPTION_KEY — 32 raw bytes given as 64 hex chars or base64, or any other
 * secret of 32+ chars stretched with HKDF-SHA256. Unset: HKDF-SHA256(APP_SECRET) with a dedicated
 * salt/info, so the token key is never the same bytes as the HMAC secret.
 *
 * Format: `v1.<keyId>.<iv>.<ciphertext>.<tag>` (base64url parts). keyId = first 8 hex chars of
 * sha256(key), so after a rotation we know which key to use.
 *
 * Rotation (docs/INTEGRATIONS_SETUP.md): set the new INTEGRATIONS_ENCRYPTION_KEY, move the old one to
 * INTEGRATIONS_ENCRYPTION_KEY_PREVIOUS (comma-separated list), deploy, run
 * `npm run integrations:rotate-key` (re-encrypts every stored token with the new key), then drop the
 * previous key. Tokens are also re-encrypted with the current key whenever they are refreshed.
 */
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";

type EnvLike = Record<string, string | undefined>;
export interface TokenKey { id: string; key: Buffer }

export class TokenDecryptError extends Error {}

const HKDF_SALT = "paporwerk-scope/integrations";
const HKDF_INFO = "oauth-token-encryption/v1";
const DEV_SECRET = "dev-only-secret-change-me-dev-only-secret-change-me";

function keyFromSecret(raw: string): Buffer {
  const s = raw.trim();
  if (/^[0-9a-f]{64}$/i.test(s)) return Buffer.from(s, "hex");
  if (/^[A-Za-z0-9+/_-]{43}=?$/.test(s)) {
    const b = Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64");
    if (b.length === 32) return b;
  }
  if (s.length < 32) throw new Error("INTEGRATIONS_ENCRYPTION_KEY must be 32 bytes (64 hex chars / base64) or a secret of at least 32 characters");
  return Buffer.from(hkdfSync("sha256", Buffer.from(s), Buffer.from(HKDF_SALT), Buffer.from(HKDF_INFO), 32));
}
const keyId = (k: Buffer) => createHash("sha256").update(k).digest("hex").slice(0, 8);
const toKey = (k: Buffer): TokenKey => ({ id: keyId(k), key: k });

/** Current key first, then previous keys (decrypt only). */
export function tokenKeys(e: EnvLike = process.env): TokenKey[] {
  const primary = e.INTEGRATIONS_ENCRYPTION_KEY?.trim()
    ? keyFromSecret(e.INTEGRATIONS_ENCRYPTION_KEY)
    : Buffer.from(hkdfSync("sha256", Buffer.from(e.APP_SECRET?.trim() || DEV_SECRET), Buffer.from(HKDF_SALT), Buffer.from(`${HKDF_INFO}/app-secret`), 32));
  const prev = (e.INTEGRATIONS_ENCRYPTION_KEY_PREVIOUS ?? "").split(",").map((s) => s.trim()).filter(Boolean).map(keyFromSecret);
  const seen = new Set<string>();
  return [primary, ...prev].map(toKey).filter((k) => (seen.has(k.id) ? false : (seen.add(k.id), true)));
}

const b64u = (b: Buffer) => b.toString("base64url");

export function encryptToken(plain: string, aad: string, keys: TokenKey[] = tokenKeys()): string {
  const k = keys[0];
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", k.key, iv);
  c.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return ["v1", k.id, b64u(iv), b64u(ct), b64u(c.getAuthTag())].join(".");
}

export function decryptToken(enc: string, aad: string, keys: TokenKey[] = tokenKeys()): string {
  const parts = enc.split(".");
  if (parts.length !== 5 || parts[0] !== "v1") throw new TokenDecryptError("Unrecognised token format");
  const [, kid, iv, ct, tag] = parts;
  const k = keys.find((x) => x.id === kid);
  if (!k) throw new TokenDecryptError("The key that encrypted this token is not configured");
  try {
    const d = createDecipheriv("aes-256-gcm", k.key, Buffer.from(iv, "base64url"));
    d.setAAD(Buffer.from(aad));
    d.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([d.update(Buffer.from(ct, "base64url")), d.final()]).toString("utf8");
  } catch {
    throw new TokenDecryptError("Token failed authentication (tampered or wrong key)");
  }
}

/** keyId of a stored value (null for unrecognised). */
export const encryptedKeyId = (enc: string | null | undefined) => (enc && enc.startsWith("v1.") ? enc.split(".")[1] ?? null : null);

export const tokenAad = (connectionId: string, field: "access" | "refresh") => `integration:${connectionId}:${field}`;
