/**
 * Push crypto on node:crypto only (no SDKs): RS256/ES256 JWTs for FCM / APNs / VAPID and the Web
 * Push message encryption of RFC 8291 (aes128gcm content coding, RFC 8188). Pure; unit-tested
 * against the RFC 8291 Appendix A test vector in tests/unit/push-core.test.ts.
 */
import { createCipheriv, createECDH, createHmac, createPrivateKey, randomBytes, sign, type KeyObject } from "node:crypto";

const b64u = (b: Buffer | string) => Buffer.from(b).toString("base64url");
const b64uJson = (o: unknown) => b64u(JSON.stringify(o));

/** Compact JWS. ES256 signatures are raw r||s (IEEE P1363) as JOSE requires. */
export function signJwt(alg: "RS256" | "ES256", header: Record<string, unknown>, claims: Record<string, unknown>, key: string | KeyObject): string {
  const input = `${b64uJson({ ...header, alg, typ: "JWT" })}.${b64uJson(claims)}`;
  const k = typeof key === "string" ? createPrivateKey(key) : key;
  const sig = alg === "ES256" ? sign("sha256", Buffer.from(input), { key: k, dsaEncoding: "ieee-p1363" }) : sign("sha256", Buffer.from(input), k);
  return `${input}.${b64u(sig)}`;
}

const hmac = (key: Buffer, data: Buffer) => createHmac("sha256", key).update(data).digest();

export interface WebPushKeys {
  /** Browser's P-256 public key (base64url, 65 bytes uncompressed). */
  p256dh: string;
  /** Browser's 16-byte auth secret (base64url). */
  auth: string;
}

/**
 * RFC 8291 message encryption: one aes128gcm record (payloads here are < 4 KB). `salt` and the
 * application-server key pair are random unless given (tests pass the RFC's fixed values).
 */
export function encryptWebPush(plaintext: Buffer, keys: WebPushKeys, opts: { salt?: Buffer; asPrivateKey?: Buffer; recordSize?: number } = {}): Buffer {
  const uaPublic = Buffer.from(keys.p256dh, "base64url");
  const authSecret = Buffer.from(keys.auth, "base64url");
  if (uaPublic.length !== 65 || uaPublic[0] !== 4) throw new Error("Invalid p256dh key");
  if (authSecret.length !== 16) throw new Error("Invalid auth secret");
  const ecdh = createECDH("prime256v1");
  if (opts.asPrivateKey) ecdh.setPrivateKey(opts.asPrivateKey);
  else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(uaPublic);
  const salt = opts.salt ?? randomBytes(16);
  const rs = opts.recordSize ?? 4096;
  if (plaintext.length + 17 + 86 > rs) throw new Error("Push payload too large for one record");

  // RFC 8291 §3.4
  const prkKey = hmac(authSecret, shared);
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic]);
  const ikm = hmac(prkKey, Buffer.concat([keyInfo, Buffer.from([1])]));
  // RFC 8188 §2.2 / §2.3
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from("Content-Encoding: aes128gcm\0\x01")).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from("Content-Encoding: nonce\0\x01")).subarray(0, 12);

  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  const body = Buffer.concat([cipher.update(Buffer.concat([plaintext, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(rs, 16);
  header.writeUInt8(asPublic.length, 20);
  return Buffer.concat([header, asPublic, body]);
}

/** Generates a VAPID key pair as base64url (public: 65-byte uncompressed point, private: 32 bytes). */
export function generateVapidKeys(): { publicKey: string; privateKey: string } {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const d = ecdh.getPrivateKey();
  const priv = d.length === 32 ? d : Buffer.concat([Buffer.alloc(32 - d.length), d]); // keep the leading zeros
  return { publicKey: b64u(ecdh.getPublicKey()), privateKey: b64u(priv) };
}
