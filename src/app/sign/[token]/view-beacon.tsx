"use client";
import { useEffect } from "react";

/**
 * Records "opened by signer" from the browser, not from the server render: only after hydration,
 * while the page is visible, and after a real interaction (scroll, tap, click or key). Link
 * scanners and chat unfurlers that merely GET the URL never trigger it. Fires at most once per load.
 */
export function ViewBeacon({ token, recordView }: { token: string; recordView: (token: string) => Promise<void> }) {
  useEffect(() => {
    let sent = false;
    const events = ["scroll", "pointerdown", "keydown", "touchstart", "wheel"] as const;
    const fire = () => {
      if (sent || document.visibilityState !== "visible") return;
      sent = true;
      cleanup();
      void recordView(token).catch(() => undefined);
    };
    const cleanup = () => events.forEach((e) => window.removeEventListener(e, fire));
    events.forEach((e) => window.addEventListener(e, fire, { passive: true }));
    return cleanup;
  }, [token, recordView]);
  return null;
}
