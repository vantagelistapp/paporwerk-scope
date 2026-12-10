/**
 * Native-shell detection (isomorphic). The Capacitor app appends "PaporwerkScopeApp/<n>" to the
 * WebView user agent (capacitor.config.ts) and injects `window.Capacitor`.
 */
export const NATIVE_UA_MARK = "PaporwerkScopeApp/";

export const isNativeUserAgent = (ua: string | null | undefined) => !!ua && ua.includes(NATIVE_UA_MARK);

type CapacitorGlobal = { isNativePlatform?: () => boolean; getPlatform?: () => string };

/** Browser only: true inside the iOS / Android app. */
export function isNativeShell(): boolean {
  if (typeof window === "undefined") return false;
  const cap = (window as unknown as { Capacitor?: CapacitorGlobal }).Capacitor;
  if (cap?.isNativePlatform?.()) return true;
  return isNativeUserAgent(navigator.userAgent);
}

/** Browser only: "ios" | "android" | "web". */
export function nativePlatform(): "ios" | "android" | "web" {
  if (typeof window === "undefined") return "web";
  const cap = (window as unknown as { Capacitor?: CapacitorGlobal }).Capacitor;
  const p = cap?.isNativePlatform?.() ? cap.getPlatform?.() : null;
  if (p === "ios" || p === "android") return p;
  if (isNativeUserAgent(navigator.userAgent)) return /android/i.test(navigator.userAgent) ? "android" : "ios";
  return "web";
}
