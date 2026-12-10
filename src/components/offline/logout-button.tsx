"use client";

import { useState, useTransition } from "react";
import { CloudUpload, Loader2, LogOut, Trash2, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui";
import { logoutAction } from "@/app/(auth)/actions";
import { clearDeviceUserData } from "@/lib/offline/device-data";
import { discardMine, flushQueue, unsyncedCount } from "@/lib/offline/queue";
import { forgetPushOnThisDevice } from "@/lib/push/client";

/**
 * Log out without silently destroying unsynced captures. With nothing waiting it logs straight out
 * (clearing this account's offline project list). Otherwise it explains what's waiting and offers:
 * sync now, keep them on the device (they stay tied to this account and sync on its next sign-in;
 * another account can't upload them), or delete them.
 */
export function LogoutButton() {
  const [waiting, setWaiting] = useState<number | null>(null);
  const [busy, setBusy] = useState<"check" | "sync" | "out" | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [, start] = useTransition();

  const logout = async (deleteQueued: boolean) => {
    setBusy("out");
    try {
      if (deleteQueued) await discardMine();
      await clearDeviceUserData();
      // Stop this account's pushes reaching this phone / browser once signed out.
      await forgetPushOnThisDevice();
    } catch {
      /* storage unavailable: nothing to clear */
    }
    start(() => logoutAction());
  };

  const begin = async () => {
    setBusy("check");
    const n = await unsyncedCount().catch(() => 0);
    setBusy(null);
    if (n > 0) setWaiting(n);
    else await logout(false);
  };

  const syncNow = async () => {
    setBusy("sync");
    setNote(null);
    await flushQueue();
    const n = await unsyncedCount().catch(() => 0);
    setBusy(null);
    if (n === 0) {
      setNote("Everything synced. Logging out…");
      await logout(false);
    } else {
      setWaiting(n);
      setNote(navigator.onLine ? "Some items still couldn’t upload. Check them on the project’s Capture screen." : "You’re offline, so nothing could upload yet.");
    }
  };

  if (waiting === null)
    return (
      <Button type="button" variant="secondary" size="lg" className="w-full sm:w-auto" onClick={() => void begin()} disabled={busy !== null}>
        {busy ? <Loader2 className="size-5 animate-spin" /> : <LogOut className="size-5" />} Log out
      </Button>
    );

  return (
    <div role="alertdialog" aria-labelledby="logout-warn-title" className="space-y-4 rounded-2xl border border-warning/40 bg-surface p-4 shadow-card">
      <div className="flex gap-3">
        <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-warning-soft text-warning">
          <TriangleAlert className="size-5" />
        </span>
        <div>
          <p id="logout-warn-title" className="font-semibold text-text">
            {waiting} {waiting === 1 ? "capture hasn’t" : "captures haven’t"} synced yet
          </p>
          <p className="mt-1 text-sm text-muted">
            They’re saved only on this device. If you keep them, they stay tied to your account and sync the next time you sign in here. Nobody else who signs in on this device can upload them.
          </p>
        </div>
      </div>
      {note ? <p className="text-sm text-muted">{note}</p> : null}
      <div className="grid gap-2 sm:grid-cols-3">
        <Button size="lg" onClick={() => void syncNow()} disabled={busy !== null}>
          {busy === "sync" ? <Loader2 className="size-5 animate-spin" /> : <CloudUpload className="size-5" />} Sync now
        </Button>
        <Button size="lg" variant="secondary" onClick={() => void logout(false)} disabled={busy !== null}>
          <LogOut className="size-5" /> Keep & log out
        </Button>
        <Button
          size="lg"
          variant="ghost"
          className="text-danger"
          disabled={busy !== null}
          onClick={() => {
            if (window.confirm(`Delete ${waiting} unsynced ${waiting === 1 ? "capture" : "captures"}? This can’t be undone.`)) void logout(true);
          }}
        >
          <Trash2 className="size-5" /> Delete & log out
        </Button>
      </div>
      <button type="button" className="h-11 text-sm font-medium text-muted hover:text-text" onClick={() => setWaiting(null)} disabled={busy !== null}>
        Cancel
      </button>
    </div>
  );
}
