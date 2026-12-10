"use client";
import { useEffect } from "react";
import { isNativeShell, nativePlatform } from "@/lib/native";
import { purchaseUiAllowed } from "@/lib/store-policy";

/** Only same-origin in-app paths are followed from a notification or an app link. */
function safePath(link: unknown): string | null {
  if (typeof link !== "string") return null;
  try {
    const u = new URL(link, location.origin);
    if (u.origin !== location.origin) return null;
    const path = u.pathname + u.search + u.hash;
    return /^\/(app|sign|invoice|invite|share)(\/|$|\?)/.test(path) && !path.includes("//") ? path : null;
  } catch {
    return null;
  }
}

/**
 * Glue between the web app and the iOS / Android shell (no-op in a normal browser):
 * marks <html> with `native-shell` (CSS hooks; the install prompt hides itself), follows taps on
 * push notifications and app / universal links into the right screen, handles the Android back
 * button, keeps the status bar readable with the current theme and hides the splash screen once the
 * page is up. Plugins are imported lazily, so browsers never download them.
 */
export function NativeBridge() {
  useEffect(() => {
    if (!isNativeShell()) return;
    const root = document.documentElement;
    root.classList.add("native-shell", `native-${nativePlatform()}`);
    // Normally already set before paint by the root layout (user agent); this also covers a shell
    // detected only through window.Capacitor.
    if (!purchaseUiAllowed(nativePlatform())) root.classList.add("store-restricted");
    const cleanups: (() => void)[] = [];
    let alive = true;
    const go = (link: unknown) => {
      const p = safePath(link);
      if (p && p !== location.pathname + location.search) location.assign(p);
    };

    void (async () => {
      const [{ App }, { SplashScreen }, { StatusBar, Style }, { PushNotifications }] = await Promise.all([
        import("@capacitor/app"),
        import("@capacitor/splash-screen"),
        import("@capacitor/status-bar"),
        import("@capacitor/push-notifications"),
      ]);
      if (!alive) return;
      SplashScreen.hide().catch(() => undefined);

      // Status bar text: light on the dark theme, dark on the light theme.
      const syncBar = () => StatusBar.setStyle({ style: root.classList.contains("dark") ? Style.Dark : Style.Light }).catch(() => undefined);
      void syncBar();
      const mo = new MutationObserver(syncBar);
      mo.observe(root, { attributes: true, attributeFilter: ["class"] });
      cleanups.push(() => mo.disconnect());

      const back = await App.addListener("backButton", ({ canGoBack }) => {
        if (canGoBack) history.back();
        else App.minimizeApp().catch(() => undefined);
      });
      const links = await App.addListener("appUrlOpen", ({ url }) => go(url));
      const tap = await PushNotifications.addListener("pushNotificationActionPerformed", (a) => go(a.notification?.data?.link));
      // A push that arrives while the app is open: refresh the bell instead of showing a banner twice.
      const fg = await PushNotifications.addListener("pushNotificationReceived", () => window.dispatchEvent(new Event("scope:notifications-changed")));
      cleanups.push(() => void back.remove(), () => void links.remove(), () => void tap.remove(), () => void fg.remove());

      // Token refresh on launch for people who already turned push on (never prompts).
      const { refreshNativeRegistration } = await import("@/lib/push/client");
      if (alive && location.pathname.startsWith("/app")) void refreshNativeRegistration();
    })().catch(() => undefined);

    return () => {
      alive = false;
      cleanups.forEach((c) => c());
    };
  }, []);
  return null;
}
