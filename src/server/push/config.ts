/**
 * Push configuration (pure: no DB, no network). Every channel is OFF unless PUSH_ENABLED=true AND
 * that channel's credentials are present and parse. Nothing here ever contains a secret in the
 * human-readable reasons. Unit-tested in tests/unit/push-core.test.ts.
 *
 *   Android (FCM HTTP v1)  FCM_SERVICE_ACCOUNT_JSON (raw JSON or base64 of it)
 *   iOS (APNs, token auth) APNS_KEY_ID, APNS_TEAM_ID, APNS_PRIVATE_KEY (.p8), APNS_BUNDLE_ID, APNS_PRODUCTION
 *   Browser (Web Push)     VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT
 */
import { createECDH, createPrivateKey } from "node:crypto";

type EnvLike = Record<string, string | undefined>;
const val = (e: EnvLike, k: string) => {
  const v = e[k];
  return v && v.trim() ? v.trim() : null;
};
/** Single-line env values may carry literal "\n" sequences. */
export const pemFromEnv = (v: string) => (v.includes("\\n") ? v.replace(/\\n/g, "\n") : v).trim();

export interface FcmConfig {
  projectId: string;
  clientEmail: string;
  privateKey: string;
  tokenUri: string;
}
export interface ApnsConfig {
  keyId: string;
  teamId: string;
  privateKey: string;
  bundleId: string;
  production: boolean;
  host: string;
}
export interface VapidConfig {
  publicKey: string; // base64url, uncompressed P-256 point (65 bytes)
  privateKey: string; // base64url, 32-byte scalar
  subject: string;
}
export type PushPlatform = "android" | "ios" | "web";

export interface PushConfig {
  requested: boolean;
  fcm: FcmConfig | null;
  apns: ApnsConfig | null;
  vapid: VapidConfig | null;
  /** Operator-facing reason per platform when it is off (null when on). */
  reasons: Record<PushPlatform, string | null>;
  /** True when at least one platform can send. */
  any: boolean;
}

export const APNS_HOSTS = { production: "api.push.apple.com", sandbox: "api.sandbox.push.apple.com" } as const;
export const DEFAULT_BUNDLE_ID = "com.paporwerk.scope";

function parseServiceAccount(raw: string): FcmConfig | string {
  let text = raw;
  if (!text.startsWith("{")) {
    try {
      text = Buffer.from(text, "base64").toString("utf8");
    } catch {
      return "FCM_SERVICE_ACCOUNT_JSON is not JSON (or base64 JSON)";
    }
  }
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(text);
  } catch {
    return "FCM_SERVICE_ACCOUNT_JSON is not valid JSON";
  }
  if (j.type !== "service_account") return "FCM_SERVICE_ACCOUNT_JSON is not a service-account key (type must be service_account)";
  const { project_id, client_email, private_key, token_uri } = j as Record<string, string>;
  if (!project_id || !client_email || !private_key) return "FCM_SERVICE_ACCOUNT_JSON lacks project_id / client_email / private_key";
  try {
    createPrivateKey(pemFromEnv(private_key));
  } catch {
    return "FCM_SERVICE_ACCOUNT_JSON private_key does not parse";
  }
  return { projectId: project_id, clientEmail: client_email, privateKey: pemFromEnv(private_key), tokenUri: token_uri || "https://oauth2.googleapis.com/token" };
}

function parseApns(e: EnvLike): ApnsConfig | string {
  const keyId = val(e, "APNS_KEY_ID");
  const teamId = val(e, "APNS_TEAM_ID");
  const key = val(e, "APNS_PRIVATE_KEY");
  if (!keyId || !teamId || !key) return "APNS_KEY_ID, APNS_TEAM_ID and APNS_PRIVATE_KEY are not all set";
  if (!/^[A-Z0-9]{10}$/.test(keyId) || !/^[A-Z0-9]{10}$/.test(teamId)) return "APNS_KEY_ID / APNS_TEAM_ID must be 10-character Apple ids";
  const privateKey = pemFromEnv(key);
  try {
    const k = createPrivateKey(privateKey);
    if (k.asymmetricKeyType !== "ec") return "APNS_PRIVATE_KEY is not an EC (.p8) key";
  } catch {
    return "APNS_PRIVATE_KEY does not parse (paste the whole .p8 file)";
  }
  const production = val(e, "APNS_PRODUCTION") === "true";
  return { keyId, teamId, privateKey, bundleId: val(e, "APNS_BUNDLE_ID") ?? DEFAULT_BUNDLE_ID, production, host: production ? APNS_HOSTS.production : APNS_HOSTS.sandbox };
}

function parseVapid(e: EnvLike): VapidConfig | string {
  const publicKey = val(e, "VAPID_PUBLIC_KEY");
  const privateKey = val(e, "VAPID_PRIVATE_KEY");
  const subject = val(e, "VAPID_SUBJECT");
  if (!publicKey || !privateKey || !subject) return "VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT are not all set (npm run push:vapid generates keys)";
  if (!/^(mailto:|https:\/\/)/.test(subject)) return "VAPID_SUBJECT must be a mailto: or https: URL";
  const pub = Buffer.from(publicKey, "base64url");
  const priv = Buffer.from(privateKey, "base64url");
  if (pub.length !== 65 || pub[0] !== 4 || priv.length !== 32) return "VAPID keys are not base64url P-256 keys (65-byte public, 32-byte private)";
  try {
    vapidKeyObject({ publicKey, privateKey });
  } catch {
    return "VAPID_PRIVATE_KEY does not match VAPID_PUBLIC_KEY";
  }
  return { publicKey, privateKey, subject };
}

/** Private KeyObject from raw VAPID keys (JWK import). Throws when the private key isn't the public key's. */
export function vapidKeyObject(v: Pick<VapidConfig, "publicKey" | "privateKey">) {
  const pub = Buffer.from(v.publicKey, "base64url");
  const d = Buffer.from(v.privateKey, "base64url");
  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(d);
  if (!ecdh.getPublicKey().equals(pub)) throw new Error("VAPID key mismatch");
  return createPrivateKey({ key: { kty: "EC", crv: "P-256", x: pub.subarray(1, 33).toString("base64url"), y: pub.subarray(33, 65).toString("base64url"), d: v.privateKey }, format: "jwk" });
}

export function resolvePushConfig(e: EnvLike): PushConfig {
  const requested = e.PUSH_ENABLED === "true" || e.PUSH_ENABLED === "1";
  const off = "PUSH_ENABLED is not true";
  const f = requested && val(e, "FCM_SERVICE_ACCOUNT_JSON") ? parseServiceAccount(val(e, "FCM_SERVICE_ACCOUNT_JSON")!) : requested ? "FCM_SERVICE_ACCOUNT_JSON is not set" : off;
  const a = requested ? parseApns(e) : off;
  const v = requested ? parseVapid(e) : off;
  const fcm = typeof f === "string" ? null : f;
  const apns = typeof a === "string" ? null : a;
  const vapid = typeof v === "string" ? null : v;
  return {
    requested,
    fcm,
    apns,
    vapid,
    reasons: { android: typeof f === "string" ? f : null, ios: typeof a === "string" ? a : null, web: typeof v === "string" ? v : null },
    any: !!(fcm || apns || vapid),
  };
}

/** What the browser / app may know (no secrets). */
export interface PublicPushStatus {
  android: boolean;
  ios: boolean;
  web: boolean;
  vapidPublicKey: string | null;
}
export const publicPushStatus = (c: PushConfig): PublicPushStatus => ({ android: !!c.fcm, ios: !!c.apns, web: !!c.vapid, vapidPublicKey: c.vapid?.publicKey ?? null });
