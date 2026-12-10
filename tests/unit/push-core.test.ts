import { afterEach, describe, expect, it } from "vitest";
import { createDecipheriv, createECDH, createHmac, createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { resolvePushConfig, publicPushStatus, vapidKeyObject } from "@/server/push/config";
import { encryptWebPush, generateVapidKeys, signJwt } from "@/server/push/crypto";
import {
  apnsHeaders, apnsJwt, buildApnsPayload, buildFcmMessage, buildWebPushPayload, classifyApns, classifyFcm, classifyWebPush, clearProviderCaches, fcmAssertion,
  isAllowedWebPushEndpoint, sendApns, sendFcm, sendWebPush, setPushTransport, vapidJwt, type PushMessage, type PushTransport,
} from "@/server/push/providers";
import { CATEGORY_INFO, categoriesForRole, categoryOf, channelsFor, DEFAULT_PREFS, normalizePrefs } from "@/lib/notifications/categories";
import { appleAppSiteAssociation, assetLinks } from "@/server/native/app-links";
import { isNativeUserAgent } from "@/lib/native";

/* ─────────── Test keys (generated per run; never real credentials) ─────────── */
const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
const rsaPem = rsa.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const ec = generateKeyPairSync("ec", { namedCurve: "P-256" });
const ecPem = ec.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const vapid = generateVapidKeys();
const serviceAccount = JSON.stringify({ type: "service_account", project_id: "scope-test", client_email: "push@scope-test.iam.gserviceaccount.com", private_key: rsaPem, token_uri: "https://oauth2.googleapis.com/token" });
const FULL_ENV = {
  PUSH_ENABLED: "true",
  FCM_SERVICE_ACCOUNT_JSON: serviceAccount,
  APNS_KEY_ID: "ABCDE12345",
  APNS_TEAM_ID: "TEAM123456",
  APNS_PRIVATE_KEY: ecPem.replace(/\n/g, "\\n"),
  APNS_BUNDLE_ID: "com.paporwerk.scope",
  VAPID_PUBLIC_KEY: vapid.publicKey,
  VAPID_PRIVATE_KEY: vapid.privateKey,
  VAPID_SUBJECT: "mailto:ops@example.test",
};

const decodeJwt = (t: string) => {
  const [h, c, s] = t.split(".");
  return { header: JSON.parse(Buffer.from(h, "base64url").toString()), claims: JSON.parse(Buffer.from(c, "base64url").toString()), input: `${h}.${c}`, sig: Buffer.from(s, "base64url") };
};

const msg: PushMessage = { id: "11111111-2222-4333-8444-555555555555", title: "Pat signed SOW-0001", body: "Revision A is signed.", link: "/app/notifications/11111111-2222-4333-8444-555555555555", kind: "signature.signed", category: "signatures", badge: 3 };

/** RFC 8291 decryption (the browser's side) to prove our ciphertext round-trips. */
function decryptWebPush(body: Buffer, uaPrivate: Buffer, uaPublic: Buffer, auth: Buffer): Buffer {
  const salt = body.subarray(0, 16);
  const idlen = body[20];
  const asPublic = body.subarray(21, 21 + idlen);
  const ct = body.subarray(21 + idlen);
  const e = createECDH("prime256v1");
  e.setPrivateKey(uaPrivate);
  const shared = e.computeSecret(asPublic);
  const hmac = (k: Buffer, d: Buffer) => createHmac("sha256", k).update(d).digest();
  const ikm = hmac(hmac(auth, shared), Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic, Buffer.from([1])]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from("Content-Encoding: aes128gcm\0\x01")).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from("Content-Encoding: nonce\0\x01")).subarray(0, 12);
  const d = createDecipheriv("aes-128-gcm", cek, nonce);
  d.setAuthTag(ct.subarray(ct.length - 16));
  const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  expect(plain[plain.length - 1]).toBe(2); // last-record delimiter
  return plain.subarray(0, plain.length - 1);
}

function browserKeys() {
  const e = createECDH("prime256v1");
  e.generateKeys();
  const auth = Buffer.from("0123456789abcdef");
  return { priv: e.getPrivateKey(), pub: e.getPublicKey(), auth, keys: { p256dh: e.getPublicKey().toString("base64url"), auth: auth.toString("base64url") } };
}

describe("push configuration: every channel OFF unless configured", () => {
  it("is off with no env, and off without PUSH_ENABLED even when credentials are present", () => {
    const none = resolvePushConfig({});
    expect(none).toMatchObject({ requested: false, fcm: null, apns: null, vapid: null, any: false });
    expect(none.reasons.android).toMatch(/PUSH_ENABLED/);
    expect(resolvePushConfig({ ...FULL_ENV, PUSH_ENABLED: "false" }).any).toBe(false);
  });
  it("turns on each platform only with valid credentials", () => {
    const c = resolvePushConfig(FULL_ENV);
    expect(c.any).toBe(true);
    expect(c.fcm).toMatchObject({ projectId: "scope-test", clientEmail: "push@scope-test.iam.gserviceaccount.com" });
    expect(c.apns).toMatchObject({ keyId: "ABCDE12345", teamId: "TEAM123456", bundleId: "com.paporwerk.scope", production: false, host: "api.sandbox.push.apple.com" });
    expect(c.apns!.privateKey).toContain("\n-----END PRIVATE KEY-----");
    expect(resolvePushConfig({ ...FULL_ENV, APNS_PRODUCTION: "true" }).apns!.host).toBe("api.push.apple.com");
    expect(c.vapid).toMatchObject({ publicKey: vapid.publicKey });
    expect(publicPushStatus(c)).toEqual({ android: true, ios: true, web: true, vapidPublicKey: vapid.publicKey });
    expect(JSON.stringify(publicPushStatus(c))).not.toContain(vapid.privateKey);
  });
  it("accepts a base64 service account and explains bad credentials without leaking them", () => {
    expect(resolvePushConfig({ ...FULL_ENV, FCM_SERVICE_ACCOUNT_JSON: Buffer.from(serviceAccount).toString("base64") }).fcm?.projectId).toBe("scope-test");
    const bad = resolvePushConfig({ ...FULL_ENV, FCM_SERVICE_ACCOUNT_JSON: '{"type":"authorized_user"}', APNS_KEY_ID: "short", VAPID_SUBJECT: "ops@example.test" });
    expect(bad.fcm).toBeNull();
    expect(bad.reasons.android).toMatch(/service-account/);
    expect(bad.reasons.ios).toMatch(/10-character/);
    expect(bad.reasons.web).toMatch(/mailto/);
    const other = generateVapidKeys();
    expect(resolvePushConfig({ ...FULL_ENV, VAPID_PRIVATE_KEY: other.privateKey }).reasons.web).toMatch(/does not match/);
    const rsaAsApns = resolvePushConfig({ ...FULL_ENV, APNS_PRIVATE_KEY: rsaPem });
    expect(rsaAsApns.reasons.ios).toMatch(/EC/);
    for (const r of Object.values(bad.reasons)) expect(r ?? "").not.toContain("PRIVATE KEY");
  });
});

describe("JWT signing (verified with the matching public keys)", () => {
  it("FCM OAuth assertion: RS256, service-account issuer, messaging scope, 1 h lifetime", () => {
    const cfg = resolvePushConfig(FULL_ENV).fcm!;
    const j = decodeJwt(fcmAssertion(cfg, 1_700_000_000));
    expect(j.header).toEqual({ alg: "RS256", typ: "JWT" });
    expect(j.claims).toEqual({ iss: cfg.clientEmail, scope: "https://www.googleapis.com/auth/firebase.messaging", aud: "https://oauth2.googleapis.com/token", iat: 1_700_000_000, exp: 1_700_003_600 });
    expect(verify("sha256", Buffer.from(j.input), rsa.publicKey, j.sig)).toBe(true);
    expect(verify("sha256", Buffer.from(j.input + "x"), rsa.publicKey, j.sig)).toBe(false);
  });
  it("APNs provider token: ES256 (raw r||s), kid = key id, iss = team id", () => {
    const cfg = resolvePushConfig(FULL_ENV).apns!;
    const j = decodeJwt(apnsJwt(cfg, 1_700_000_000));
    expect(j.header).toEqual({ kid: "ABCDE12345", alg: "ES256", typ: "JWT" });
    expect(j.claims).toEqual({ iss: "TEAM123456", iat: 1_700_000_000 });
    expect(j.sig.length).toBe(64);
    expect(verify("sha256", Buffer.from(j.input), { key: ec.publicKey, dsaEncoding: "ieee-p1363" }, j.sig)).toBe(true);
  });
  it("VAPID: ES256 for the push service origin, 12 h expiry, signed with the VAPID key", () => {
    const cfg = resolvePushConfig(FULL_ENV).vapid!;
    const j = decodeJwt(vapidJwt(cfg, "https://fcm.googleapis.com/fcm/send/abc:def", 1_700_000_000));
    expect(j.claims).toEqual({ aud: "https://fcm.googleapis.com", exp: 1_700_000_000 + 12 * 3600, sub: "mailto:ops@example.test" });
    const pub = createPublicKey(vapidKeyObject(cfg));
    expect(verify("sha256", Buffer.from(j.input), { key: pub, dsaEncoding: "ieee-p1363" }, j.sig)).toBe(true);
  });
  it("signJwt RS256 / ES256 round trip", () => {
    const t = decodeJwt(signJwt("ES256", { kid: "k" }, { a: 1 }, ecPem));
    expect(verify("sha256", Buffer.from(t.input), { key: ec.publicKey, dsaEncoding: "ieee-p1363" }, t.sig)).toBe(true);
  });
});

describe("Web Push encryption (RFC 8291)", () => {
  it("matches the RFC 8291 Appendix A test vector byte for byte", () => {
    const out = encryptWebPush(
      Buffer.from("When I grow up, I want to be a watermelon"),
      { p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", auth: "BTBZMqHH6r4Tts7J_aSIgg" },
      { salt: Buffer.from("DGv6ra1nlYgDCS1FRnbzlw", "base64url"), asPrivateKey: Buffer.from("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw", "base64url") },
    );
    expect(out.toString("base64url")).toBe(
      "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
    );
  });
  it("random keys round-trip through the browser-side decryption; bad keys are rejected", () => {
    const b = browserKeys();
    const payload = Buffer.from(JSON.stringify(buildWebPushPayload(msg)));
    const enc = encryptWebPush(payload, b.keys);
    expect(enc.readUInt32BE(16)).toBe(4096);
    expect(decryptWebPush(enc, b.priv, b.pub, b.auth).toString()).toBe(payload.toString());
    expect(() => encryptWebPush(payload, { p256dh: "AAAA", auth: b.keys.auth })).toThrow(/p256dh/);
    expect(() => encryptWebPush(Buffer.alloc(5000), b.keys)).toThrow(/too large/);
  });
  it("VAPID key generation yields usable 65/32-byte keys", () => {
    const k = generateVapidKeys();
    expect(Buffer.from(k.publicKey, "base64url")).toHaveLength(65);
    expect(Buffer.from(k.privateKey, "base64url")).toHaveLength(32);
    expect(() => vapidKeyObject(k)).not.toThrow();
  });
});

describe("payload builders", () => {
  it("FCM v1 message: notification + string data + Android high priority on the default channel", () => {
    const m = buildFcmMessage("tok-123", msg);
    expect(m.message.token).toBe("tok-123");
    expect(m.message.notification).toEqual({ title: msg.title, body: msg.body });
    expect(m.message.data).toEqual({ link: msg.link, notificationId: msg.id, kind: msg.kind });
    expect(Object.values(m.message.data).every((v) => typeof v === "string")).toBe(true);
    expect(m.message.android).toMatchObject({ priority: "HIGH", notification: { channel_id: "default", tag: msg.id } });
    expect(buildFcmMessage("t", { ...msg, body: null }).message.notification).toEqual({ title: msg.title });
  });
  it("APNs payload + headers: alert, badge, thread id, topic = bundle id, alert push type", () => {
    expect(buildApnsPayload(msg)).toEqual({ aps: { alert: { title: msg.title, body: msg.body }, sound: "default", "thread-id": "signatures", badge: 3 }, link: msg.link, notificationId: msg.id, kind: msg.kind });
    const cfg = resolvePushConfig(FULL_ENV).apns!;
    const h = apnsHeaders(cfg, msg, "JWT");
    expect(h).toMatchObject({ authorization: "bearer JWT", "apns-topic": "com.paporwerk.scope", "apns-push-type": "alert", "apns-priority": "10", "apns-collapse-id": msg.id });
  });
  it("Web Push payload is small and carries the in-app link", () => {
    const p = buildWebPushPayload(msg);
    expect(p).toEqual({ id: msg.id, title: msg.title, body: msg.body, link: msg.link, kind: msg.kind, tag: msg.id });
    expect(JSON.stringify(p).length).toBeLessThan(3000);
  });
});

describe("provider response classification", () => {
  it("FCM: 200 ok, UNREGISTERED / 404 → prune, 429/5xx/401 → retry, other 4xx → failed", () => {
    expect(classifyFcm({ status: 200, body: "{}" }).status).toBe("ok");
    expect(classifyFcm({ status: 404, body: JSON.stringify({ error: { status: "NOT_FOUND", details: [{ errorCode: "UNREGISTERED" }] } }) }).status).toBe("invalid");
    expect(classifyFcm({ status: 400, body: JSON.stringify({ error: { status: "INVALID_ARGUMENT", message: "The registration token is not a valid FCM registration token" } }) }).status).toBe("invalid");
    expect(classifyFcm({ status: 403, body: JSON.stringify({ error: { details: [{ errorCode: "SENDER_ID_MISMATCH" }] } }) }).status).toBe("invalid");
    expect(classifyFcm({ status: 503, body: "" }).status).toBe("retry");
    expect(classifyFcm({ status: 429, body: "" }).status).toBe("retry");
    expect(classifyFcm({ status: 401, body: "" }).status).toBe("retry");
    expect(classifyFcm({ status: 400, body: JSON.stringify({ error: { status: "INVALID_ARGUMENT", message: "Invalid JSON payload" } }) }).status).toBe("failed");
  });
  it("APNs: 410 / BadDeviceToken → prune, expired provider token → retry, 5xx → retry", () => {
    expect(classifyApns({ status: 200, body: "" }).status).toBe("ok");
    expect(classifyApns({ status: 410, body: '{"reason":"Unregistered"}' }).status).toBe("invalid");
    expect(classifyApns({ status: 400, body: '{"reason":"BadDeviceToken"}' }).status).toBe("invalid");
    expect(classifyApns({ status: 400, body: '{"reason":"DeviceTokenNotForTopic"}' }).status).toBe("invalid");
    expect(classifyApns({ status: 403, body: '{"reason":"ExpiredProviderToken"}' }).status).toBe("retry");
    expect(classifyApns({ status: 503, body: "" }).status).toBe("retry");
    expect(classifyApns({ status: 400, body: '{"reason":"PayloadTooLarge"}' }).status).toBe("failed");
  });
  it("Web Push: 201 ok, 404/410 → prune, 429/5xx → retry", () => {
    expect(classifyWebPush({ status: 201, body: "" }).status).toBe("ok");
    expect(classifyWebPush({ status: 410, body: "" }).status).toBe("invalid");
    expect(classifyWebPush({ status: 404, body: "" }).status).toBe("invalid");
    expect(classifyWebPush({ status: 429, body: "" }).status).toBe("retry");
    expect(classifyWebPush({ status: 413, body: "" }).status).toBe("failed");
  });
  it("only known push services are accepted as Web Push endpoints", () => {
    expect(isAllowedWebPushEndpoint("https://fcm.googleapis.com/fcm/send/abc")).toBe(true);
    expect(isAllowedWebPushEndpoint("https://updates.push.services.mozilla.com/wpush/v2/x")).toBe(true);
    expect(isAllowedWebPushEndpoint("https://web.push.apple.com/QAbc")).toBe(true);
    expect(isAllowedWebPushEndpoint("https://wns2-par02p.notify.windows.com/w/?token=x")).toBe(true);
    expect(isAllowedWebPushEndpoint("http://fcm.googleapis.com/x")).toBe(false);
    expect(isAllowedWebPushEndpoint("https://evil.example/fcm.googleapis.com")).toBe(false);
    expect(isAllowedWebPushEndpoint("https://169.254.169.254/latest")).toBe(false);
    expect(isAllowedWebPushEndpoint("https://fcm.googleapis.com:8443/x")).toBe(false);
  });
});

describe("senders over a fake transport (no network)", () => {
  let restore: (() => void) | null = null;
  afterEach(() => {
    restore?.();
    restore = null;
    clearProviderCaches();
  });

  it("FCM: exchanges the assertion for an access token once, then posts the v1 message", async () => {
    const calls: { url: string; headers: Record<string, string>; body: string }[] = [];
    restore = setPushTransport({
      fetch: async (url, init) => {
        calls.push({ url, headers: init.headers, body: String(init.body) });
        if (url.includes("oauth2")) return { status: 200, body: JSON.stringify({ access_token: "ya29.test", expires_in: 3600 }) };
        return { status: 200, body: '{"name":"projects/scope-test/messages/1"}' };
      },
      http2: async () => ({ status: 500, body: "" }),
    });
    const cfg = resolvePushConfig(FULL_ENV).fcm!;
    expect(await sendFcm(cfg, "tok-1", msg)).toEqual({ status: "ok" });
    expect(await sendFcm(cfg, "tok-2", msg)).toEqual({ status: "ok" });
    expect(calls.filter((c) => c.url.includes("oauth2"))).toHaveLength(1);
    expect(new URLSearchParams(calls[0].body).get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");
    const send = calls[1];
    expect(send.url).toBe("https://fcm.googleapis.com/v1/projects/scope-test/messages:send");
    expect(send.headers.authorization).toBe("Bearer ya29.test");
    expect(JSON.parse(send.body).message.token).toBe("tok-1");
  });

  it("FCM: an OAuth failure is a retry, never a prune", async () => {
    restore = setPushTransport({ fetch: async () => ({ status: 400, body: '{"error":"invalid_grant"}' }), http2: async () => ({ status: 500, body: "" }) });
    expect((await sendFcm(resolvePushConfig(FULL_ENV).fcm!, "tok", msg)).status).toBe("retry");
  });

  it("APNs: HTTP/2 POST /3/device/<token> to the sandbox host with a bearer provider token", async () => {
    const seen: { origin: string; path: string; headers: Record<string, string>; body: string }[] = [];
    restore = setPushTransport({ fetch: async () => ({ status: 500, body: "" }), http2: async (origin, path, headers, body) => (seen.push({ origin, path, headers, body }), { status: 200, body: "" }) });
    const token = "a".repeat(64);
    expect(await sendApns(resolvePushConfig(FULL_ENV).apns!, token, msg)).toEqual({ status: "ok" });
    expect(seen[0].origin).toBe("https://api.sandbox.push.apple.com");
    expect(seen[0].path).toBe(`/3/device/${token}`);
    const jwt = decodeJwt(seen[0].headers.authorization.replace("bearer ", ""));
    expect(verify("sha256", Buffer.from(jwt.input), { key: ec.publicKey, dsaEncoding: "ieee-p1363" }, jwt.sig)).toBe(true);
    expect(JSON.parse(seen[0].body).aps.alert.title).toBe(msg.title);
    expect((await sendApns(resolvePushConfig(FULL_ENV).apns!, "not-hex", msg)).status).toBe("invalid");
  });

  it("Web Push: encrypted aes128gcm body + VAPID authorization the browser can decrypt", async () => {
    const b = browserKeys();
    let got: { url: string; headers: Record<string, string>; body: Buffer } | null = null;
    const t: PushTransport = { fetch: async (url, init) => ((got = { url, headers: init.headers, body: init.body as Buffer }), { status: 201, body: "" }), http2: async () => ({ status: 500, body: "" }) };
    restore = setPushTransport(t);
    const cfg = resolvePushConfig(FULL_ENV).vapid!;
    expect(await sendWebPush(cfg, "https://fcm.googleapis.com/fcm/send/sub-1", b.keys, msg)).toEqual({ status: "ok" });
    expect(got!.headers["content-encoding"]).toBe("aes128gcm");
    expect(got!.headers.authorization).toMatch(new RegExp(`^vapid t=[\\w-]+\\.[\\w-]+\\.[\\w-]+, k=${cfg.publicKey}$`));
    expect(JSON.parse(decryptWebPush(got!.body, b.priv, b.pub, b.auth).toString())).toMatchObject({ title: msg.title, link: msg.link });
    expect((await sendWebPush(cfg, "https://evil.example/push", b.keys, msg)).status).toBe("invalid");
  });

  it("network errors are retries", async () => {
    restore = setPushTransport({ fetch: async () => Promise.reject(new Error("ECONNRESET")), http2: async () => Promise.reject(new Error("GOAWAY")) });
    const c = resolvePushConfig(FULL_ENV);
    expect((await sendWebPush(c.vapid!, "https://fcm.googleapis.com/fcm/send/x", browserKeys().keys, msg)).status).toBe("retry");
    expect((await sendApns(c.apns!, "b".repeat(64), msg)).status).toBe("retry");
  });
});

describe("notification categories + preferences", () => {
  it("maps kinds to categories", () => {
    expect(categoryOf("schedule.reminder")).toBe("schedule");
    expect(categoryOf("signature.change_order_signed")).toBe("signatures");
    expect(categoryOf("invoice.paid")).toBe("payments");
    expect(categoryOf("team.joined")).toBe("team");
    expect(categoryOf("system.test")).toBe("system");
  });
  it("normalizes stored prefs and always delivers system notifications", () => {
    expect(normalizePrefs(null)).toEqual(DEFAULT_PREFS);
    const p = normalizePrefs({ payments: { push: false }, bogus: { push: false }, schedule: { inApp: "no" } });
    expect(p.payments).toEqual({ inApp: true, push: false });
    expect(p.schedule).toEqual({ inApp: true, push: true });
    expect(Object.keys(p)).not.toContain("bogus");
    expect(channelsFor(p, "invoice.paid")).toEqual({ inApp: true, push: false });
    expect(channelsFor(normalizePrefs({ schedule: { inApp: false, push: false } }), "system.test")).toEqual({ inApp: true, push: true });
  });
  it("field techs never see money / document categories", () => {
    expect(categoriesForRole("field_tech").map((c) => c.id)).toEqual(["schedule", "team"]);
    expect(categoriesForRole("owner").map((c) => c.id)).toEqual(CATEGORY_INFO.map((c) => c.id));
  });
});

describe("app links + native detection", () => {
  it("assetlinks.json / apple-app-site-association are off until configured and validate their input", () => {
    expect(assetLinks({})).toBeNull();
    expect(appleAppSiteAssociation({})).toBeNull();
    const fp = Array.from({ length: 32 }, (_, i) => (i * 7).toString(16).padStart(2, "0").toUpperCase()).join(":");
    expect(assetLinks({ APP_LINKS_ANDROID_PACKAGE: "com.paporwerk.scope", APP_LINKS_ANDROID_SHA256: "nope" })).toBeNull();
    expect(assetLinks({ APP_LINKS_ANDROID_PACKAGE: "com.paporwerk.scope", APP_LINKS_ANDROID_SHA256: fp.toLowerCase() })).toEqual([
      { relation: ["delegate_permission/common.handle_all_urls"], target: { namespace: "android_app", package_name: "com.paporwerk.scope", sha256_cert_fingerprints: [fp] } },
    ]);
    const aasa = appleAppSiteAssociation({ APP_LINKS_IOS_APP_IDS: "ABCDE12345.com.paporwerk.scope" })!;
    expect(aasa.applinks.details[0].appIDs).toEqual(["ABCDE12345.com.paporwerk.scope"]);
    expect(aasa.applinks.details[0].components.map((c) => c["/"])).toEqual(["/sign/*", "/invoice/*", "/invite/*", "/app/*"]);
    expect(appleAppSiteAssociation({ APP_LINKS_IOS_APP_IDS: "com.paporwerk.scope" })).toBeNull();
  });
  it("recognises the native shell user agent", () => {
    expect(isNativeUserAgent("Mozilla/5.0 (iPhone) AppleWebKit Mobile/15E148 PaporwerkScopeApp/1")).toBe(true);
    expect(isNativeUserAgent("Mozilla/5.0 (iPhone) Safari")).toBe(false);
    expect(isNativeUserAgent(null)).toBe(false);
  });
});
