import "server-only";
import { headers } from "next/headers";
import { isNativeUserAgent } from "@/lib/native";
import { purchaseUiAllowed, shellPlatformFromUserAgent, type ShellPlatform } from "@/lib/store-policy";
import { configuredProviders } from "@/server/auth/oauth/providers";

/** True when the current request comes from the iOS / Android app's WebView. */
export async function isNativeRequest(): Promise<boolean> {
  return isNativeUserAgent((await headers()).get("user-agent"));
}

/**
 * Sign-in buttons to show. Google refuses OAuth inside embedded WebViews ("disallowed_useragent"),
 * so the native app hides "Continue with Google" (email + Apple keep working there).
 */
export async function signInProviders() {
  const all = configuredProviders();
  return (await isNativeRequest()) ? all.filter((p) => p !== "google") : all;
}

/** "ios" | "android" | "web" for the current request (from the app's user-agent mark). */
export async function requestShellPlatform(): Promise<ShellPlatform> {
  return shellPlatformFromUserAgent((await headers()).get("user-agent"));
}

/**
 * False inside the store apps (src/lib/store-policy.ts): no prices, upgrade buttons or links to web
 * checkout may be rendered, and checkout / billing-portal actions refuse.
 */
export async function purchaseUiAllowedForRequest(): Promise<boolean> {
  return purchaseUiAllowed(await requestShellPlatform());
}
