import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createECDH, generateKeyPairSync, randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { makeTenant } from "../helpers/ctx";
import { db } from "@/server/db";
import { auditEvents, jobs, memberships, notifications, pushDevices, users } from "@/server/db/schema";
import type { OrgContext } from "@/server/context";
import type { Role } from "@/lib/contracts/domain";
import { runPendingJobs } from "@/server/jobs";
import { notify } from "@/server/services/notifications";
import {
  getNotificationPreferences, isMyDeviceActive, listMyPushDevices, preferencesOverview, pushConfig, pushStatus, registerPushDevice, runPushSend, saveNotificationPreferences,
  sendTestNotification, unregisterPushDevice,
} from "@/server/services/push";
import { clearProviderCaches, setPushTransport, type HttpResult } from "@/server/push/providers";
import { generateVapidKeys } from "@/server/push/crypto";
import { createInvitation, acceptInvitation } from "@/server/services/team";
import { scopeItems } from "@/server/db/schema";
import { createProject } from "@/server/services/projects";
import { approveRevision, createDocument } from "@/server/services/documents";
import { updateEstimate } from "@/server/services/estimates";
import { createInvoice, notifyPaymentReceived, recordPayment } from "@/server/services/invoices";
import { createSignatureRequest, declineSignature, signDocument } from "@/server/services/signatures";
import { ESIGN_CONSENT_VERSION } from "@/lib/contracts/esign";
import sharp from "sharp";

/* ─────────── Helpers ─────────── */

async function joinAs(owner: OrgContext, role: Role): Promise<OrgContext> {
  const tag = randomUUID().slice(0, 8);
  const [u] = await db.insert(users).values({ email: `push-${tag}@example.test`, name: `${role} ${tag}`, passwordHash: "x" }).returning();
  await db.insert(memberships).values({ orgId: owner.orgId, userId: u.id, role });
  return { orgId: owner.orgId, userId: u.id, role, plan: owner.plan };
}

const fcmToken = () => `fcm_${randomUUID().replace(/-/g, "")}:APA91b${randomUUID().replace(/-/g, "")}`;
const apnsToken = () => (randomUUID() + randomUUID()).replace(/-/g, "");
function webSub() {
  const e = createECDH("prime256v1");
  e.generateKeys();
  return { endpoint: `https://fcm.googleapis.com/fcm/send/${randomUUID()}`, keys: { p256dh: e.getPublicKey().toString("base64url"), auth: Buffer.from(randomUUID().slice(0, 16)).toString("base64url") } };
}

const PUSH_KEYS = ["PUSH_ENABLED", "FCM_SERVICE_ACCOUNT_JSON", "APNS_KEY_ID", "APNS_TEAM_ID", "APNS_PRIVATE_KEY", "APNS_BUNDLE_ID", "APNS_PRODUCTION", "VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT"];
const saved: Record<string, string | undefined> = {};
function pushOff() {
  for (const k of PUSH_KEYS) delete process.env[k];
}
function pushOn() {
  const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const ec = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const v = generateVapidKeys();
  Object.assign(process.env, {
    PUSH_ENABLED: "true",
    FCM_SERVICE_ACCOUNT_JSON: JSON.stringify({ type: "service_account", project_id: "scope-test", client_email: "push@scope-test.iam.gserviceaccount.com", private_key: rsa }),
    APNS_KEY_ID: "ABCDE12345",
    APNS_TEAM_ID: "TEAM123456",
    APNS_PRIVATE_KEY: ec,
    VAPID_PUBLIC_KEY: v.publicKey,
    VAPID_PRIVATE_KEY: v.privateKey,
    VAPID_SUBJECT: "mailto:ops@example.test",
  });
}

/** Fake provider network: records sends; `respond` decides the status per token. */
function fakeNetwork(respond: (token: string, platform: "android" | "ios" | "web") => number = () => 200) {
  const sent: { platform: string; token: string }[] = [];
  const restore = setPushTransport({
    fetch: async (url, init): Promise<HttpResult> => {
      if (url.includes("oauth2")) return { status: 200, body: JSON.stringify({ access_token: "ya29.t", expires_in: 3600 }) };
      if (url.includes("fcm.googleapis.com/v1/")) {
        const token = JSON.parse(String(init.body)).message.token as string;
        sent.push({ platform: "android", token });
        const s = respond(token, "android");
        return { status: s, body: s === 404 ? JSON.stringify({ error: { status: "NOT_FOUND", details: [{ errorCode: "UNREGISTERED" }] } }) : "{}" };
      }
      sent.push({ platform: "web", token: url });
      const s = respond(url, "web");
      return { status: s === 200 ? 201 : s, body: "" };
    },
    http2: async (_origin, path) => {
      const token = path.replace("/3/device/", "");
      sent.push({ platform: "ios", token });
      const s = respond(token, "ios");
      return { status: s, body: s === 410 ? '{"reason":"Unregistered"}' : "" };
    },
  });
  return { sent, restore };
}

const pushJobsFor = async (orgId: string) => db.select().from(jobs).where(and(eq(jobs.orgId, orgId), inArray(jobs.type, ["notifications.deliver", "push.send"])));
/** Runs queued jobs, making backed-off retries due again first. */
async function drain(times = 1) {
  for (let i = 0; i < times; i++) {
    await db.update(jobs).set({ runAt: new Date(Date.now() - 1000) }).where(eq(jobs.status, "queued"));
    await runPendingJobs(50);
  }
}

beforeAll(() => {
  for (const k of PUSH_KEYS) saved[k] = process.env[k];
});
afterAll(() => {
  for (const k of PUSH_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});
afterEach(() => {
  pushOff();
  clearProviderCaches();
});

/* ─────────── Devices ─────────── */

describe("push devices: register / unregister", () => {
  it("registers idempotently, refreshes metadata, and never returns tokens", async () => {
    const a = await makeTenant();
    const token = fcmToken();
    const d1 = await registerPushDevice(a, { platform: "android", token, appVersion: "1.0 (1)", label: "Android app" });
    const d2 = await registerPushDevice(a, { platform: "android", token, appVersion: "1.0 (2)", label: "Android app" });
    expect(d2.id).toBe(d1.id);
    expect(d2.appVersion).toBe("1.0 (2)");
    const list = await listMyPushDevices(a);
    expect(list).toHaveLength(1);
    expect(JSON.stringify(list)).not.toContain(token);
    expect(await isMyDeviceActive(a, "android", token)).toBe(true);
    // Only the first registration is audited (launch-time refreshes are not).
    const audits = await db.select().from(auditEvents).where(and(eq(auditEvents.orgId, a.orgId), eq(auditEvents.action, "push_device.register")));
    expect(audits).toHaveLength(1);
  });

  it("validates tokens per platform (APNs hex, Web Push endpoint + keys on a known push service)", async () => {
    const a = await makeTenant();
    await expect(registerPushDevice(a, { platform: "ios", token: "not-hex-token-123" })).rejects.toThrow(/APNs/);
    await expect(registerPushDevice(a, { platform: "web", token: "https://evil.example/push/abc" , keys: webSub().keys })).rejects.toThrow(/push service/);
    await expect(registerPushDevice(a, { platform: "web", token: webSub().endpoint })).rejects.toThrow(/p256dh/);
    await expect(registerPushDevice(a, { platform: "android", token: fcmToken(), keys: webSub().keys })).rejects.toThrow(/Only Web Push/);
    const ios = await registerPushDevice(a, { platform: "ios", token: apnsToken().toUpperCase() });
    expect(ios.token).toBe(ios.token.toLowerCase());
    const w = webSub();
    expect((await registerPushDevice(a, { platform: "web", token: w.endpoint, keys: w.keys })).webKeys).toEqual(w.keys);
  });

  it("token rotation disables the previous token; a token re-registered by someone else moves to them", async () => {
    const a = await makeTenant();
    const b = await joinAs(a, "member");
    const old = fcmToken();
    const fresh = fcmToken();
    await registerPushDevice(a, { platform: "android", token: old });
    await registerPushDevice(a, { platform: "android", token: fresh, previousToken: old });
    const [oldRow] = await db.select().from(pushDevices).where(eq(pushDevices.token, old));
    expect(oldRow.disabledReason).toBe("rotated");
    expect(await isMyDeviceActive(a, "android", old)).toBe(false);
    // Same phone, another person signs in.
    await registerPushDevice(b, { platform: "android", token: fresh });
    expect(await listMyPushDevices(a)).toHaveLength(0);
    expect(await listMyPushDevices(b)).toHaveLength(1);
    // A rotation claim can't disable someone else's token.
    const bTok = fcmToken();
    await registerPushDevice(b, { platform: "android", token: bTok });
    await registerPushDevice(a, { platform: "android", token: fcmToken(), previousToken: bTok });
    expect(await isMyDeviceActive(b, "android", bTok)).toBe(true);
  });

  it("unregister is idempotent and limited to my own devices; another org gets not-found (0)", async () => {
    const a = await makeTenant();
    const other = await makeTenant();
    const teammate = await joinAs(a, "admin");
    const token = fcmToken();
    const d = await registerPushDevice(a, { platform: "android", token });
    expect(await unregisterPushDevice(other, { platform: "android", token })).toBe(0);
    expect(await unregisterPushDevice(other, { id: d.id })).toBe(0);
    expect(await unregisterPushDevice(teammate, { id: d.id })).toBe(0); // even an admin can't switch off my phone
    expect(await listMyPushDevices(other)).toHaveLength(0);
    expect(await isMyDeviceActive(other, "android", token)).toBe(false);
    expect(await unregisterPushDevice(a, { platform: "android", token }, "signed_out")).toBe(1);
    expect(await unregisterPushDevice(a, { platform: "android", token })).toBe(0);
    expect(await unregisterPushDevice(a, { id: "not-a-uuid" })).toBe(0);
    const [row] = await db.select().from(pushDevices).where(eq(pushDevices.id, d.id));
    expect(row.disabledReason).toBe("signed_out");
    // Registering again re-enables it.
    await registerPushDevice(a, { platform: "android", token });
    expect(await isMyDeviceActive(a, "android", token)).toBe(true);
  });
});

/* ─────────── Preferences ─────────── */

describe("notification preferences", () => {
  it("are per person and org, merge partial updates, and are honoured by notify()", async () => {
    const a = await makeTenant();
    const tech = await joinAs(a, "field_tech");
    expect((await getNotificationPreferences(tech)).schedule).toEqual({ inApp: true, push: true });
    expect((await preferencesOverview(tech)).map((c) => c.id)).toEqual(["schedule", "team"]);
    await saveNotificationPreferences(tech, { schedule: { push: false } });
    await saveNotificationPreferences(tech, { team: { inApp: false, push: false } });
    expect(await getNotificationPreferences(tech)).toMatchObject({ schedule: { inApp: true, push: false }, team: { inApp: false, push: false } });
    expect((await getNotificationPreferences(a)).schedule.push).toBe(true); // someone else's are untouched
    await expect(saveNotificationPreferences(tech, { bogus: { push: true } } as never)).rejects.toThrow();

    // Both channels off → nothing stored for that person.
    expect(await notify(a, [tech.userId], { kind: "team.joined", title: "X joined" })).toHaveLength(0);
    // In-app off, push on → stored already read (no badge).
    await saveNotificationPreferences(tech, { team: { inApp: false, push: true } });
    const [row] = await notify(a, [tech.userId], { kind: "team.joined", title: "Y joined" });
    expect(row.readAt).not.toBeNull();
    // System notifications ignore preferences.
    expect(await notify(a, [tech.userId], { kind: "system.test", title: "Test" })).toHaveLength(1);
  });
});

/* ─────────── Delivery ─────────── */

describe("push delivery channel", () => {
  it("is OFF without credentials: nothing is queued and status says so", async () => {
    pushOff();
    const a = await makeTenant();
    await registerPushDevice(a, { platform: "android", token: fcmToken() });
    expect(pushConfig().any).toBe(false);
    expect(pushStatus()).toEqual({ android: false, ios: false, web: false, vapidPublicKey: null });
    await notify(a, [a.userId], { kind: "schedule.assigned", title: "Scheduled" });
    expect(await pushJobsFor(a.orgId)).toHaveLength(0);
    const t = await sendTestNotification(a);
    expect(t).toMatchObject({ devices: 1, pushing: 0 });
    const [n] = await db.select().from(notifications).where(eq(notifications.id, t.notificationId));
    expect(n).toMatchObject({ kind: "system.test", userId: a.userId, readAt: null });
  });

  it("sends to every active device of the recipient on configured platforms, honouring push preferences", async () => {
    pushOn();
    const net = fakeNetwork();
    try {
      const a = await makeTenant();
      const tech = await joinAs(a, "field_tech");
      const other = await makeTenant();
      const and1 = fcmToken();
      const ios1 = apnsToken();
      const w = webSub();
      await registerPushDevice(tech, { platform: "android", token: and1 });
      await registerPushDevice(tech, { platform: "ios", token: ios1 });
      await registerPushDevice(tech, { platform: "web", token: w.endpoint, keys: w.keys });
      const otherTok = fcmToken();
      await registerPushDevice(other, { platform: "android", token: otherTok });

      const [n] = await notify(a, [tech.userId, other.userId], { kind: "schedule.assigned", title: "You're scheduled: Oak Ave", link: "/app/schedule" });
      await drain(2);
      expect(net.sent.map((s) => s.platform).sort()).toEqual(["android", "ios", "web"]);
      expect(net.sent.some((s) => s.token === otherTok)).toBe(false); // other org's user never gets it
      const devs = await db.select().from(pushDevices).where(and(eq(pushDevices.orgId, a.orgId), eq(pushDevices.userId, tech.userId)));
      expect(devs.every((d) => d.lastSuccessAt)).toBe(true);
      expect(n.userId).toBe(tech.userId);

      // Push off for the category → in-app only.
      net.sent.length = 0;
      await saveNotificationPreferences(tech, { schedule: { push: false } });
      await notify(a, [tech.userId], { kind: "schedule.changed", title: "Moved" });
      await drain(2);
      expect(net.sent).toHaveLength(0);
    } finally {
      net.restore();
    }
  });

  it("prunes tokens the provider reports invalid and retries transient failures with backoff", async () => {
    pushOn();
    const dead = fcmToken();
    const flaky = apnsToken();
    let flakyCalls = 0;
    const net = fakeNetwork((token) => (token === dead ? 404 : token === flaky ? (++flakyCalls < 3 ? 503 : 200) : 200));
    try {
      const a = await makeTenant();
      await registerPushDevice(a, { platform: "android", token: dead });
      await registerPushDevice(a, { platform: "ios", token: flaky });
      await notify(a, [a.userId], { kind: "schedule.reminder", title: "Coming up" });
      await drain(1);
      const [deadRow] = await db.select().from(pushDevices).where(eq(pushDevices.token, dead));
      expect(deadRow).toMatchObject({ disabledReason: "invalid_token" });
      expect(deadRow.lastError).toMatch(/UNREGISTERED/);
      expect((await db.select().from(auditEvents).where(and(eq(auditEvents.orgId, a.orgId), eq(auditEvents.action, "push_device.pruned")))).length).toBe(1);
      const [flakyRow] = await db.select().from(pushDevices).where(eq(pushDevices.token, flaky));
      expect(flakyRow.failureCount).toBeGreaterThan(0);
      const [job] = (await pushJobsFor(a.orgId)).filter((j) => j.type === "push.send" && (j.payload as { deviceId: string }).deviceId === flakyRow.id);
      expect(job).toMatchObject({ status: "queued", attempts: 1 });
      expect(job.lastError).toMatch(/APNs 503/);
      expect(job.runAt.getTime()).toBeGreaterThan(Date.now());
      await drain(3);
      const [after] = await db.select().from(jobs).where(eq(jobs.id, job.id));
      expect(after.status).toBe("done");
      expect(flakyCalls).toBe(3);
      const [ok] = await db.select().from(pushDevices).where(eq(pushDevices.token, flaky));
      expect(ok).toMatchObject({ failureCount: 0, disabledAt: null });
      // A pruned device gets nothing next time.
      net.sent.length = 0;
      await notify(a, [a.userId], { kind: "schedule.reminder", title: "Again" });
      await drain(1);
      expect(net.sent.map((s) => s.token)).toEqual([flaky]);
    } finally {
      net.restore();
    }
  });

  it("gives up after the last attempt and skips devices that changed hands or were switched off", async () => {
    pushOn();
    const net = fakeNetwork(() => 503);
    try {
      const a = await makeTenant();
      const b = await joinAs(a, "member");
      const tok = fcmToken();
      const dev = await registerPushDevice(a, { platform: "android", token: tok });
      await notify(a, [a.userId], { kind: "schedule.reminder", title: "Soon" });
      await drain(6);
      const [job] = (await pushJobsFor(a.orgId)).filter((j) => j.type === "push.send");
      expect(job).toMatchObject({ status: "failed", attempts: 5 });

      const [n] = await notify(a, [a.userId], { kind: "schedule.reminder", title: "Later" });
      await registerPushDevice(b, { platform: "android", token: tok }); // the phone now belongs to b
      expect(await runPushSend({ notificationId: n.id, deviceId: dev.id })).toBe("skipped");
      expect(await runPushSend({ notificationId: "x", deviceId: dev.id })).toBe("skipped");
    } finally {
      net.restore();
    }
  });

  it("test notification reaches the inbox and my devices", async () => {
    pushOn();
    const net = fakeNetwork();
    try {
      const a = await makeTenant();
      await registerPushDevice(a, { platform: "ios", token: apnsToken() });
      const r = await sendTestNotification(a);
      expect(r).toMatchObject({ devices: 1, pushing: 1 });
      await drain(2);
      expect(net.sent).toHaveLength(1);
    } finally {
      net.restore();
    }
  });
});

/* ─────────── Events that notify ─────────── */

describe("events notify the right people", () => {
  it("invite accepted → inviter + admins, never the person who joined", async () => {
    const owner = await makeTenant({ plan: "business" });
    const admin = await joinAs(owner, "admin");
    const tech = await joinAs(owner, "field_tech");
    const tag = randomUUID().slice(0, 8);
    const [joiner] = await db.insert(users).values({ email: `joiner-${tag}@example.test`, name: "Jo Joiner", passwordHash: "x" }).returning();
    const inv = await createInvitation(owner, { email: joiner.email, role: "field_tech" });
    await acceptInvitation(new URL(inv.url).pathname.split("/").pop()!, joiner.id);
    const rows = await db.select().from(notifications).where(and(eq(notifications.orgId, owner.orgId), eq(notifications.kind, "team.joined")));
    expect(rows.map((r) => r.userId).sort()).toEqual([owner.userId, admin.userId].sort());
    expect(rows[0].title).toBe("Jo Joiner joined the team");
    expect(rows.some((r) => r.userId === tech.userId || r.userId === joiner.id)).toBe(false);
  });

  it("payment recorded / paid in full → invoice creator + admins who see money, never the recorder or field techs", async () => {
    const owner = await makeTenant({ plan: "business" });
    const est = await joinAs(owner, "member");
    const tech = await joinAs(owner, "field_tech");
    const project = await createProject(owner, { name: "Elm St roof" });
    await updateEstimate(owner, project.id, { taxRatePct: "0", defaultMarkupPct: "0" });
    await db.insert(scopeItems).values({ orgId: owner.orgId, projectId: project.id, trade: "roofing", proposedAction: "Replace shingles", quantity: "10", unit: "sq", quantityStatus: "confirmed", pricingEnabled: true, status: "proposed", laborUnitCost: "100", sortOrder: 0 });
    const { revision } = await createDocument(owner, project.id, { kind: "scope_of_work", options: { includePricing: true } });
    await approveRevision(owner, revision.id, { confirmWarnings: true });
    const inv = await createInvoice(est, project.id, { type: "deposit", percent: "50" });
    await recordPayment(est, inv.id, { amount: "200", method: "check", receivedOn: new Date().toISOString().slice(0, 10) });
    let rows = await db.select().from(notifications).where(and(eq(notifications.orgId, owner.orgId), sql`${notifications.kind} like 'invoice.%'`));
    expect(rows.map((r) => [r.userId, r.kind])).toEqual([[owner.userId, "invoice.payment"]]);
    expect(rows[0]).toMatchObject({ title: "Payment recorded: $200.00", link: `/app/invoices/${inv.id}` });
    await recordPayment(owner, inv.id, { amount: "300", method: "cash", receivedOn: new Date().toISOString().slice(0, 10) });
    rows = await db.select().from(notifications).where(and(eq(notifications.orgId, owner.orgId), eq(notifications.kind, "invoice.paid")));
    expect(rows.map((r) => r.userId)).toEqual([est.userId]); // the creator; the owner recorded it
    expect(rows[0].title).toBe(`Invoice ${inv.number} paid in full`);
    expect((await db.select().from(notifications).where(eq(notifications.userId, tech.userId))).length).toBe(0);
    // Online payments (Stripe webhook, no actor) reach everyone eligible.
    await notifyPaymentReceived({ orgId: owner.orgId }, { ...inv, status: "sent", balanceDue: "100" }, { id: randomUUID(), amount: "50" }, "online");
    rows = await db.select().from(notifications).where(and(eq(notifications.orgId, owner.orgId), eq(notifications.kind, "invoice.payment_online")));
    expect(rows.map((r) => r.userId).sort()).toEqual([owner.userId, est.userId].sort());
    expect(rows[0].title).toBe("Online payment received: $50.00");
  });

  it("client signed / declined → the sender + admins (document viewers only)", async () => {
    const owner = await makeTenant();
    const est = await joinAs(owner, "member");
    const tech = await joinAs(owner, "field_tech");
    const project = await createProject(owner, { name: "14 Oak Ave kitchen" });
    await db.insert(scopeItems).values({ orgId: owner.orgId, projectId: project.id, trade: "drywall", proposedAction: "Patch ceiling", quantity: "40", unit: "sf", quantityStatus: "confirmed" });
    const { document, revision } = await createDocument(owner, project.id, { kind: "scope_of_work" });
    await approveRevision(owner, revision.id, { confirmWarnings: true });
    const { token } = await createSignatureRequest(est, revision.id, { signerName: "Pat Client" });
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="200"><path d="M20 150 C 80 20, 160 180, 240 60 S 400 160, 560 40" stroke="#000" stroke-width="6" fill="none"/></svg>`;
    const signature = `data:image/png;base64,${(await sharp(Buffer.from(svg)).png().toBuffer()).toString("base64")}`;
    await signDocument(token, { typedName: "Pat Client", consent: true, consentVersion: ESIGN_CONSENT_VERSION, signature, snapshotSha256: revision.snapshotSha256, timezone: null }, { ip: null, userAgent: null });
    const rows = await db.select().from(notifications).where(and(eq(notifications.orgId, owner.orgId), eq(notifications.kind, "signature.signed")));
    expect(rows.map((r) => r.userId).sort()).toEqual([owner.userId, est.userId].sort());
    expect(rows[0].title).toContain("Pat Client signed");
    expect(rows[0].link).toBe(`/app/documents/${document.id}`);
    expect(rows.some((r) => r.userId === tech.userId)).toBe(false);

    const second = await createDocument(owner, project.id, { kind: "scope_of_work" });
    await approveRevision(owner, second.revision.id, { confirmWarnings: true });
    const req2 = await createSignatureRequest(owner, second.revision.id, { signerName: "Sam Client" });
    await declineSignature(req2.token, { reason: "Too high", snapshotSha256: second.revision.snapshotSha256 }, { ip: null, userAgent: null });
    const declined = await db.select().from(notifications).where(and(eq(notifications.orgId, owner.orgId), eq(notifications.kind, "signature.declined")));
    expect(declined.map((r) => r.userId)).toEqual([owner.userId]);
  });

  it("membership lookups stay inside the org", async () => {
    const a = await makeTenant();
    const b = await makeTenant();
    const rows = await notify(a, [b.userId], { kind: "invoice.paid", title: "Paid" });
    expect(rows).toHaveLength(0);
    const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(notifications).where(eq(notifications.userId, b.userId));
    expect(n).toBe(0);
  });
});
