"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { startQueueAutoFlush } from "@/lib/offline/queue";
import { confirmIdentity, getBootstrapAt, getRecentProjects, identitySignedOut, saveBootstrap, type BootstrapPayload } from "@/lib/offline/device-data";

const STALE_MS = 5 * 60 * 1000;

/**
 * Mounted in the signed-in app layout. Keeps this device ready for offline capture:
 *  - records who is signed in (server-rendered; replaces any other account's identity + project list
 *    before the queue flushes — queued captures are stamped with it),
 *  - mirrors recent projects + areas into IndexedDB (GET /api/offline/bootstrap, no-store): at most
 *    every 5 min, or right away when the user opens a project the device doesn't have yet,
 *  - runs the upload queue's auto-flush on every app screen (online / tab visible / 30 s),
 *  - asks the service worker to refresh its precached offline shell (picks up new deploys).
 * Renders nothing; no per-user data ever goes into HTML the service worker caches.
 */
export function OfflineDeviceSync({ userId, orgId, role, canCapture }: { userId: string; orgId: string; role: string; canCapture: boolean }) {
  const pathname = usePathname();
  const openProject = pathname?.match(/^\/app\/projects\/([0-9a-f-]{36})/i)?.[1] ?? null;
  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      try {
        const changed = await confirmIdentity({ userId, orgId, role, canCapture });
        startQueueAutoFlush();
        if (cancelled || !navigator.onLine) return;
        const missing = openProject ? !(await getRecentProjects()).some((p) => p.id === openProject) : false;
        if (!changed && !missing && Date.now() - (await getBootstrapAt()) < STALE_MS) return;
        const res = await fetch("/api/offline/bootstrap", { credentials: "same-origin", cache: "no-store" });
        if (res.status === 401) return void (await identitySignedOut());
        if (!res.ok || cancelled) return;
        const body = (await res.json()) as BootstrapPayload;
        if (body.identity?.userId !== userId || body.identity?.orgId !== orgId) return;
        await saveBootstrap(body);
        navigator.serviceWorker?.controller?.postMessage({ type: "REFRESH_SHELL" });
      } catch {
        /* offline storage unavailable or network blip: try again on the next visit */
      }
    };
    void run();
    const onVis = () => {
      if (document.visibilityState === "visible") void run();
    };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("online", onVis);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("online", onVis);
    };
  }, [userId, orgId, role, canCapture, openProject]);
  return null;
}
