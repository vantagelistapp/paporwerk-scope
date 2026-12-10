/**
 * Browser / native-shell side of push (client only). One API for three transports:
 *   - iOS / Android app (Capacitor): @capacitor/push-notifications → APNs device token / FCM token
 *   - browsers and the installed PWA: the Push API + our service worker → Web Push subscription
 * The server decides which platforms are switched on (/api/push/status); nothing registers for a
 * platform the server can't send to (on Android that would also crash without Firebase config).
 */
import { isNativeShell, nativePlatform } from "@/lib/native";

export type PushPlatform = "ios" | "android" | "web";
export type PushState =
  | "on" // this device is registered and the server can send to it
  | "off" // could be enabled with one tap
  | "blocked" // the person (or the OS) denied notification permission
  | "unsupported" // this browser can't do push at all
  | "needs_install" // iPhone/iPad Safari: push only works from the Home Screen app
  | "not_configured"; // the server has no credentials for this platform yet

export interface ServerPushStatus {
  android: boolean;
  ios: boolean;
  web: boolean;
  vapidPublicKey: string | null;
}

const TOKEN_KEY = "scope-push-token";
interface StoredToken {
  platform: PushPlatform;
  token: string;
}
const readStored = (): StoredToken | null => {
  try {
    const v = JSON.parse(localStorage.getItem(TOKEN_KEY) ?? "null");
    return v && typeof v.token === "string" ? v : null;
  } catch {
    return null;
  }
};
const store = (v: StoredToken | null) => {
  try {
    if (v) localStorage.setItem(TOKEN_KEY, JSON.stringify(v));
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* private mode */
  }
};

async function api(path: string, method: string, body?: unknown) {
  const res = await fetch(path, { method, headers: body ? { "content-type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined, credentials: "same-origin", cache: "no-store" });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error(typeof data.error === "string" ? data.error : `Request failed (${res.status})`);
  return data;
}

export async function fetchServerStatus(): Promise<ServerPushStatus> {
  return (await api("/api/push/status", "GET")) as unknown as ServerPushStatus;
}

export function currentPlatform(): PushPlatform {
  return isNativeShell() ? nativePlatform() : "web";
}

function deviceLabel(platform: PushPlatform): string {
  const ua = navigator.userAgent;
  if (platform === "ios") return /ipad/i.test(ua) ? "iPad app" : "iPhone app";
  if (platform === "android") return "Android app";
  const browser = /edg\//i.test(ua) ? "Edge" : /firefox|fxios/i.test(ua) ? "Firefox" : /chrome|crios/i.test(ua) ? "Chrome" : /safari/i.test(ua) ? "Safari" : "Browser";
  const os = /iphone/i.test(ua) ? "iPhone" : /ipad/i.test(ua) ? "iPad" : /android/i.test(ua) ? "Android" : /mac os/i.test(ua) ? "Mac" : /windows/i.test(ua) ? "Windows" : /linux/i.test(ua) ? "Linux" : "";
  const standalone = matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return `${browser}${os ? ` on ${os}` : ""}${standalone ? " (home screen)" : ""}`;
}

/* ─────────── Web Push ─────────── */

const isIosSafari = () => /iphone|ipad|ipod/i.test(navigator.userAgent);
const isStandalone = () => matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;

function webSupport(): "ok" | "unsupported" | "needs_install" {
  const has = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  if (isIosSafari() && !isStandalone()) return "needs_install";
  return has ? "ok" : "unsupported";
}

async function swRegistration(timeoutMs = 4000): Promise<ServiceWorkerRegistration | null> {
  if (!("serviceWorker" in navigator)) return null;
  const existing = await navigator.serviceWorker.getRegistration("/").catch(() => undefined);
  if (existing?.active) return existing;
  return Promise.race([navigator.serviceWorker.ready, new Promise<null>((r) => setTimeout(() => r(null), timeoutMs))]);
}

function keyBytes(b64url: string): Uint8Array<ArrayBuffer> {
  const s = atob(b64url.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (b64url.length % 4)) % 4));
  const out = new Uint8Array(new ArrayBuffer(s.length));
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

async function webState(server: ServerPushStatus): Promise<PushState> {
  // Server first: with no keys nothing the person does here would help.
  if (!server.web || !server.vapidPublicKey) return "not_configured";
  const sup = webSupport();
  if (sup !== "ok") return sup;
  if (Notification.permission === "denied") return "blocked";
  const reg = await swRegistration(1500);
  const sub = await reg?.pushManager.getSubscription().catch(() => null);
  if (!sub || Notification.permission !== "granted") return "off";
  const r = await api("/api/push/devices/lookup", "POST", { platform: "web", token: sub.endpoint }).catch(() => ({ active: false }));
  return r.active ? "on" : "off";
}

async function enableWeb(server: ServerPushStatus): Promise<PushState> {
  if (!server.web || !server.vapidPublicKey) return "not_configured";
  const sup = webSupport();
  if (sup !== "ok") return sup;
  const perm = await Notification.requestPermission();
  if (perm !== "granted") return perm === "denied" ? "blocked" : "off";
  const reg = await swRegistration();
  if (!reg) throw new Error("The app's background service isn't running yet. Reload the page and try again.");
  let sub = await reg.pushManager.getSubscription();
  // A subscription made with another server key can't be reused.
  const want = server.vapidPublicKey;
  const have = sub?.options.applicationServerKey ? btoa(String.fromCharCode(...new Uint8Array(sub.options.applicationServerKey))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") : null;
  if (sub && have !== want) {
    await sub.unsubscribe().catch(() => undefined);
    sub = null;
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(want) });
  const j = sub.toJSON() as { endpoint: string; keys?: { p256dh: string; auth: string } };
  const prev = readStored();
  await api("/api/push/devices", "POST", { platform: "web", token: j.endpoint, keys: j.keys, label: deviceLabel("web"), previousToken: prev?.platform === "web" && prev.token !== j.endpoint ? prev.token : null });
  store({ platform: "web", token: j.endpoint });
  return "on";
}

async function disableWeb(reason: "user" | "signed_out") {
  const reg = await swRegistration(1500);
  const sub = await reg?.pushManager.getSubscription().catch(() => null);
  const token = sub?.endpoint ?? readStored()?.token;
  if (token) await api("/api/push/devices", "DELETE", { platform: "web", token, reason }).catch(() => undefined);
  if (reason === "user") await sub?.unsubscribe().catch(() => undefined);
  store(null);
}

/* ─────────── Native (Capacitor) ─────────── */

const nativePush = () => import("@capacitor/push-notifications").then((m) => m.PushNotifications);

async function appVersion(): Promise<string | null> {
  try {
    const { App } = await import("@capacitor/app");
    const i = await App.getInfo();
    return `${i.version} (${i.build})`;
  } catch {
    return null;
  }
}

/** Registers with APNs / FCM and resolves with the device token (or rejects on error / timeout). */
async function nativeToken(): Promise<string> {
  const PN = await nativePush();
  return new Promise<string>((resolve, reject) => {
    const handles: Promise<{ remove: () => Promise<void> }>[] = [];
    const done = (fn: () => void) => {
      clearTimeout(t);
      handles.forEach((h) => void h.then((x) => x.remove()).catch(() => undefined));
      fn();
    };
    const t = setTimeout(() => done(() => reject(new Error("The phone didn't return a push token. Check the network and try again."))), 15000);
    handles.push(PN.addListener("registration", (tok) => done(() => resolve(tok.value))));
    handles.push(PN.addListener("registrationError", (e) => done(() => reject(new Error(e.error || "Push registration failed")))));
    PN.register().catch((e) => done(() => reject(e)));
  });
}

async function nativeState(platform: "ios" | "android", server: ServerPushStatus): Promise<PushState> {
  if (!server[platform]) return "not_configured";
  const PN = await nativePush();
  const p = await PN.checkPermissions();
  if (p.receive === "denied") return "blocked";
  if (p.receive !== "granted") return "off";
  const stored = readStored();
  if (!stored || stored.platform !== platform) return "off";
  const r = await api("/api/push/devices/lookup", "POST", { platform, token: stored.token }).catch(() => ({ active: false }));
  return r.active ? "on" : "off";
}

async function enableNative(platform: "ios" | "android", server: ServerPushStatus, prompt: boolean): Promise<PushState> {
  if (!server[platform]) return "not_configured";
  const PN = await nativePush();
  let p = await PN.checkPermissions();
  if (p.receive !== "granted" && prompt) p = await PN.requestPermissions();
  if (p.receive === "denied") return "blocked";
  if (p.receive !== "granted") return "off";
  const token = await nativeToken();
  const prev = readStored();
  await api("/api/push/devices", "POST", { platform, token, label: deviceLabel(platform), appVersion: await appVersion(), previousToken: prev?.platform === platform && prev.token !== token ? prev.token : null });
  store({ platform, token });
  return "on";
}

/* ─────────── Public API ─────────── */

export async function getPushState(server?: ServerPushStatus): Promise<PushState> {
  const s = server ?? (await fetchServerStatus());
  const p = currentPlatform();
  return p === "web" ? webState(s) : nativeState(p, s);
}

/** "Enable push on this device" (asks for permission). */
export async function enablePush(server?: ServerPushStatus): Promise<PushState> {
  const s = server ?? (await fetchServerStatus());
  const p = currentPlatform();
  return p === "web" ? enableWeb(s) : enableNative(p, s, true);
}

/** "Turn off on this device". */
export async function disablePush(): Promise<void> {
  const p = currentPlatform();
  if (p === "web") return disableWeb("user");
  const stored = readStored();
  if (stored) await api("/api/push/devices", "DELETE", { platform: stored.platform, token: stored.token, reason: "user" }).catch(() => undefined);
  store(null);
  await (await nativePush()).unregister().catch(() => undefined);
}

/** On sign-out: stop pushing this account's notifications to this device. Never throws. */
export async function forgetPushOnThisDevice(): Promise<void> {
  try {
    const stored = readStored();
    if (currentPlatform() === "web") await disableWeb("signed_out");
    else if (stored) await api("/api/push/devices", "DELETE", { platform: stored.platform, token: stored.token, reason: "signed_out" }).catch(() => undefined);
    store(null);
  } catch {
    /* best effort */
  }
}

/**
 * App launch in the native shell: if the person already allowed notifications, refresh the token
 * silently (APNs / FCM rotate tokens). Never prompts.
 */
export async function refreshNativeRegistration(): Promise<void> {
  const p = currentPlatform();
  if (p === "web") return;
  const s = await fetchServerStatus().catch(() => null);
  if (!s?.[p]) return;
  const stored = readStored();
  if (!stored) return; // never enabled on this device (or turned off): don't re-register by surprise
  await enableNative(p, s, false).catch(() => undefined);
}

export async function sendTestPush(): Promise<{ devices: number; pushing: number }> {
  return (await api("/api/push/test", "POST", {})) as unknown as { devices: number; pushing: number };
}
