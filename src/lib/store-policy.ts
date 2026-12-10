/**
 * App Store / Google Play purchase rules for the native shell (pure, isomorphic).
 *
 * Scope's subscriptions are sold on the website (Stripe). Inside the store apps we take the
 * conservative route that both stores accept for a free companion app to a paid web service
 * (Apple guideline 3.1.3(f) "Free stand-alone apps", Google Play's equivalent): the app shows the
 * current plan and usage, but no prices, no buy / upgrade / "See plans" buttons and no links or
 * calls to action that lead to buying on the web. Reasoning and the Dec 2026 rule check are in
 * docs/NATIVE_APP.md §9.
 *
 * To relax this later for one platform (e.g. US-storefront link-outs), drop it from
 * PURCHASE_RESTRICTED_PLATFORMS; the server gating, the pre-paint CSS class and the tests all
 * follow this list.
 */
import { NATIVE_UA_MARK } from "@/lib/native";

export type ShellPlatform = "ios" | "android" | "web";

export const PURCHASE_RESTRICTED_PLATFORMS: readonly ShellPlatform[] = ["ios", "android"];

/** Which shell a request / page comes from, from the user agent alone (server and browser). */
export function shellPlatformFromUserAgent(ua: string | null | undefined): ShellPlatform {
  if (!ua || !ua.includes(NATIVE_UA_MARK)) return "web";
  return /android/i.test(ua) ? "android" : "ios";
}

/** True when prices, upgrade buttons and links to web checkout may be shown. */
export const purchaseUiAllowed = (platform: ShellPlatform) => !PURCHASE_RESTRICTED_PLATFORMS.includes(platform);

/** Marketing pages that exist mainly to sell plans (prices, "Compare plans"): not opened inside the store apps. */
export const STORE_BLOCKED_PATHS = ["/pricing", "/about"] as const;
export const isStoreBlockedPath = (pathname: string) => STORE_BLOCKED_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));

/** Neutral line shown where plan changes would be offered on the web (no link, no price, no call to action). */
export const STORE_PLAN_NOTE = "Plan changes aren't available in the app.";
/** Shown instead of an upgrade card when a feature isn't on the company's plan. */
export const STORE_FEATURE_NOTE = "This isn't included in your company's current plan.";

/**
 * Inline script (runs before first paint, see app/layout.tsx): adds `native-shell`,
 * `native-<platform>` and, where purchases are restricted, `store-restricted` to <html>, so
 * `.store-web` / `.store-native` swap without a flash (globals.css).
 */
export function storeClassScript(): string {
  return `(()=>{try{var u=navigator.userAgent||"";if(u.indexOf(${JSON.stringify(NATIVE_UA_MARK)})<0)return;var p=/android/i.test(u)?"android":"ios";var c=document.documentElement.classList;c.add("native-shell","native-"+p);if(${JSON.stringify(PURCHASE_RESTRICTED_PLATFORMS)}.indexOf(p)>=0)c.add("store-restricted")}catch(e){}})()`;
}
