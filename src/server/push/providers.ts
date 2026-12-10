/**
 * Push providers: Firebase Cloud Messaging HTTP v1 (Android), APNs token-based HTTP/2 (iOS) and
 * Web Push with VAPID (installed PWA / desktop browsers). No vendor SDKs: requests are built here and
 * sent through a swappable transport (tests replace it; production uses fetch + node:http2).
 *
 * Every send returns a classified outcome so the caller can retry, prune the token, or give up:
 *   ok        delivered to the provider
 *   invalid   the token / subscription is dead → disable the device
 *   retry     transient (network, 429, 5xx, expired provider credential) → job queue backoff
 *   failed    permanent for this message (bad payload, misconfiguration) → logged, not retried
 */
import { connect } from "node:http2";
import { signJwt, encryptWebPush, type WebPushKeys } from "./crypto";
import { vapidKeyObject, type ApnsConfig, type FcmConfig, type VapidConfig } from "./config";

export interface PushMessage {
  /** Notification id (also the collapse / tag key). */
  id: string;
  title: string;
  body: string | null;
  /** In-app path opened on tap (always /app/notifications/<id>, which marks it read). */
  link: string;
  kind: string;
  /** Category, used as thread / channel grouping. */
  category: string;
  /** iOS badge (unread count) when known. */
  badge?: number;
}

export type SendOutcome = { status: "ok" } | { status: "invalid"; reason: string } | { status: "retry"; reason: string } | { status: "failed"; reason: string };

export interface HttpResult {
  status: number;
  body: string;
  headers?: Record<string, string>;
}
export interface PushTransport {
  fetch(url: string, init: { method: string; headers: Record<string, string>; body: string | Buffer }): Promise<HttpResult>;
  http2(origin: string, path: string, headers: Record<string, string>, body: string): Promise<HttpResult>;
}

const TIMEOUT_MS = 10_000;

export const defaultTransport: PushTransport = {
  async fetch(url, init) {
    const res = await fetch(url, { method: init.method, headers: init.headers, body: init.body as BodyInit, signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" });
    return { status: res.status, body: await res.text().catch(() => ""), headers: Object.fromEntries(res.headers.entries()) };
  },
  http2(origin, path, headers, body) {
    return new Promise((resolve, reject) => {
      const client = connect(origin);
      const timer = setTimeout(() => {
        client.destroy();
        reject(new Error("APNs request timed out"));
      }, TIMEOUT_MS);
      client.on("error", (e) => {
        clearTimeout(timer);
        reject(e);
      });
      const req = client.request({ ":method": "POST", ":path": path, ...headers });
      let status = 0;
      let data = "";
      req.on("response", (h) => (status = Number(h[":status"] ?? 0)));
      req.setEncoding("utf8");
      req.on("data", (c: string) => (data += c));
      req.on("end", () => {
        clearTimeout(timer);
        client.close();
        resolve({ status, body: data });
      });
      req.on("error", (e) => {
        clearTimeout(timer);
        client.destroy();
        reject(e);
      });
      req.end(body);
    });
  },
};

let transport: PushTransport = defaultTransport;
/** Tests only: replace the network layer. Returns a restore function. */
export function setPushTransport(t: PushTransport) {
  const prev = transport;
  transport = t;
  return () => void (transport = prev);
}

const now = () => Math.floor(Date.now() / 1000);
const short = (s: string) => s.replace(/\s+/g, " ").slice(0, 300);

/* ─────────── FCM HTTP v1 ─────────── */

export const FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";

/** The signed assertion exchanged for an OAuth2 access token (RFC 7523 JWT bearer grant). */
export function fcmAssertion(cfg: FcmConfig, iat = now()): string {
  return signJwt("RS256", {}, { iss: cfg.clientEmail, scope: FCM_SCOPE, aud: cfg.tokenUri, iat, exp: iat + 3600 }, cfg.privateKey);
}

const fcmTokens = new Map<string, { token: string; exp: number }>();
export function clearProviderCaches() {
  fcmTokens.clear();
  apnsJwts.clear();
}

async function fcmAccessToken(cfg: FcmConfig): Promise<string> {
  const hit = fcmTokens.get(cfg.clientEmail);
  if (hit && hit.exp - 120 > now()) return hit.token;
  const res = await transport.fetch(cfg.tokenUri, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: fcmAssertion(cfg) }).toString(),
  });
  if (res.status !== 200) throw new ProviderAuthError(`Google OAuth token request failed (${res.status}): ${short(res.body)}`);
  const j = JSON.parse(res.body) as { access_token?: string; expires_in?: number };
  if (!j.access_token) throw new ProviderAuthError("Google OAuth response had no access_token");
  fcmTokens.set(cfg.clientEmail, { token: j.access_token, exp: now() + (j.expires_in ?? 3600) });
  return j.access_token;
}

class ProviderAuthError extends Error {}

export function buildFcmMessage(token: string, m: PushMessage) {
  return {
    message: {
      token,
      notification: { title: m.title, ...(m.body ? { body: m.body } : {}) },
      // Data values must be strings. The app reads `link` when the notification is tapped.
      data: { link: m.link, notificationId: m.id, kind: m.kind },
      android: { priority: "HIGH", collapse_key: m.category, notification: { tag: m.id, channel_id: "default", default_sound: true } },
    },
  };
}

export async function sendFcm(cfg: FcmConfig, token: string, m: PushMessage): Promise<SendOutcome> {
  let access: string;
  try {
    access = await fcmAccessToken(cfg);
  } catch (e) {
    return { status: "retry", reason: short(String((e as Error).message)) };
  }
  let res: HttpResult;
  try {
    res = await transport.fetch(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(cfg.projectId)}/messages:send`, {
      method: "POST",
      headers: { authorization: `Bearer ${access}`, "content-type": "application/json" },
      body: JSON.stringify(buildFcmMessage(token, m)),
    });
  } catch (e) {
    return { status: "retry", reason: `network: ${short(String((e as Error).message))}` };
  }
  return classifyFcm(res, cfg);
}

export function classifyFcm(res: HttpResult, cfg?: FcmConfig): SendOutcome {
  if (res.status === 200) return { status: "ok" };
  let code = "";
  try {
    const j = JSON.parse(res.body) as { error?: { status?: string; message?: string; details?: { errorCode?: string }[] } };
    code = j.error?.details?.find((d) => d.errorCode)?.errorCode ?? j.error?.status ?? "";
  } catch {
    /* non-JSON */
  }
  const reason = `FCM ${res.status}${code ? ` ${code}` : ""}`;
  if (res.status === 404 || code === "UNREGISTERED") return { status: "invalid", reason };
  // A token from another Firebase project, or one FCM says is malformed.
  if (code === "SENDER_ID_MISMATCH" || (res.status === 400 && code === "INVALID_ARGUMENT" && /registration token|token/i.test(res.body))) return { status: "invalid", reason };
  if (res.status === 401) {
    if (cfg) fcmTokens.delete(cfg.clientEmail);
    return { status: "retry", reason };
  }
  if (res.status === 429 || res.status >= 500) return { status: "retry", reason };
  return { status: "failed", reason: `${reason}: ${short(res.body)}` };
}

/* ─────────── APNs (token-based, HTTP/2) ─────────── */

const apnsJwts = new Map<string, { jwt: string; iat: number }>();
/** Provider token: ES256, kid = key id, iss = team id. Apple wants it refreshed every 20–60 minutes. */
export function apnsJwt(cfg: ApnsConfig, iat = now()): string {
  return signJwt("ES256", { kid: cfg.keyId }, { iss: cfg.teamId, iat }, cfg.privateKey);
}
function cachedApnsJwt(cfg: ApnsConfig) {
  const k = `${cfg.teamId}:${cfg.keyId}`;
  const hit = apnsJwts.get(k);
  if (hit && now() - hit.iat < 40 * 60) return hit.jwt;
  const iat = now();
  const jwt = apnsJwt(cfg, iat);
  apnsJwts.set(k, { jwt, iat });
  return jwt;
}

export function buildApnsPayload(m: PushMessage) {
  return {
    aps: { alert: { title: m.title, ...(m.body ? { body: m.body } : {}) }, sound: "default", "thread-id": m.category, ...(typeof m.badge === "number" ? { badge: m.badge } : {}) },
    link: m.link,
    notificationId: m.id,
    kind: m.kind,
  };
}

export function apnsHeaders(cfg: ApnsConfig, m: PushMessage, jwt: string): Record<string, string> {
  return {
    authorization: `bearer ${jwt}`,
    "apns-topic": cfg.bundleId,
    "apns-push-type": "alert",
    "apns-priority": "10",
    "apns-expiration": String(now() + 24 * 3600),
    "apns-collapse-id": m.id.slice(0, 64),
    "content-type": "application/json",
  };
}

export async function sendApns(cfg: ApnsConfig, token: string, m: PushMessage): Promise<SendOutcome> {
  if (!/^[0-9a-f]{64,200}$/i.test(token)) return { status: "invalid", reason: "not an APNs device token" };
  let res: HttpResult;
  try {
    res = await transport.http2(`https://${cfg.host}`, `/3/device/${token}`, apnsHeaders(cfg, m, cachedApnsJwt(cfg)), JSON.stringify(buildApnsPayload(m)));
  } catch (e) {
    return { status: "retry", reason: `network: ${short(String((e as Error).message))}` };
  }
  return classifyApns(res, cfg);
}

export function classifyApns(res: HttpResult, cfg?: ApnsConfig): SendOutcome {
  if (res.status === 200) return { status: "ok" };
  let reasonCode = "";
  try {
    reasonCode = (JSON.parse(res.body) as { reason?: string }).reason ?? "";
  } catch {
    /* empty body */
  }
  const reason = `APNs ${res.status}${reasonCode ? ` ${reasonCode}` : ""}`;
  if (res.status === 410 || ["BadDeviceToken", "Unregistered", "DeviceTokenNotForTopic", "ExpiredToken"].includes(reasonCode)) return { status: "invalid", reason };
  if (res.status === 403 && ["ExpiredProviderToken", "InvalidProviderToken"].includes(reasonCode)) {
    if (cfg) apnsJwts.delete(`${cfg.teamId}:${cfg.keyId}`);
    return { status: "retry", reason };
  }
  if (res.status === 429 || res.status >= 500) return { status: "retry", reason };
  return { status: "failed", reason };
}

/* ─────────── Web Push (RFC 8030 + 8291 + 8292 VAPID) ─────────── */

export function vapidJwt(cfg: VapidConfig, endpoint: string, iat = now()): string {
  const aud = new URL(endpoint).origin;
  return signJwt("ES256", {}, { aud, exp: iat + 12 * 3600, sub: cfg.subject }, vapidKeyObject(cfg));
}

export function buildWebPushPayload(m: PushMessage) {
  return { id: m.id, title: m.title, body: m.body ?? "", link: m.link, kind: m.kind, tag: m.id };
}

/** Push services only accept https endpoints; this list keeps the server from posting to arbitrary hosts. */
export function isAllowedWebPushEndpoint(endpoint: string): boolean {
  let u: URL;
  try {
    u = new URL(endpoint);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" || u.username || u.password || u.port) return false;
  const h = u.hostname.toLowerCase();
  return [
    "fcm.googleapis.com", "android.googleapis.com", // Chrome, Edge (Android), Opera, Samsung
    "updates.push.services.mozilla.com", // Firefox
    "web.push.apple.com", // Safari / iOS home-screen apps
  ].includes(h) || h.endsWith(".notify.windows.com") || h.endsWith(".push.apple.com") || h.endsWith(".push.services.mozilla.com");
}

export async function sendWebPush(cfg: VapidConfig, endpoint: string, keys: WebPushKeys, m: PushMessage): Promise<SendOutcome> {
  if (!isAllowedWebPushEndpoint(endpoint)) return { status: "invalid", reason: "endpoint host is not a known push service" };
  let body: Buffer;
  try {
    body = encryptWebPush(Buffer.from(JSON.stringify(buildWebPushPayload(m))), keys);
  } catch (e) {
    return { status: "invalid", reason: `subscription keys: ${short(String((e as Error).message))}` };
  }
  let res: HttpResult;
  try {
    res = await transport.fetch(endpoint, {
      method: "POST",
      headers: {
        authorization: `vapid t=${vapidJwt(cfg, endpoint)}, k=${cfg.publicKey}`,
        "content-encoding": "aes128gcm",
        "content-type": "application/octet-stream",
        ttl: String(24 * 3600),
        urgency: "high",
        topic: m.id.replace(/-/g, "").slice(0, 32),
      },
      body,
    });
  } catch (e) {
    return { status: "retry", reason: `network: ${short(String((e as Error).message))}` };
  }
  return classifyWebPush(res);
}

export function classifyWebPush(res: HttpResult): SendOutcome {
  if (res.status >= 200 && res.status < 300) return { status: "ok" };
  const reason = `Web Push ${res.status}`;
  if (res.status === 404 || res.status === 410) return { status: "invalid", reason };
  if (res.status === 429 || res.status >= 500) return { status: "retry", reason };
  return { status: "failed", reason: `${reason}: ${short(res.body)}` };
}
