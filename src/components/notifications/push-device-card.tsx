"use client";
import { useCallback, useEffect, useState } from "react";
import { BellOff, BellRing, CircleAlert, CircleCheck, Loader2, Send, Smartphone } from "lucide-react";
import { Button } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { currentPlatform, disablePush, enablePush, fetchServerStatus, getPushState, sendTestPush, type PushState, type ServerPushStatus } from "@/lib/push/client";

const COPY: Record<PushState, { title: string; body: string; tone: "ok" | "muted" | "warn" }> = {
  on: { title: "Push is on for this device", body: "You'll get notifications here even when Scope is closed.", tone: "ok" },
  off: { title: "Push is off on this device", body: "Turn it on to hear about reminders, signatures and payments right away.", tone: "muted" },
  blocked: { title: "Notifications are blocked", body: "You (or this device) said no to notifications for Scope. Allow them in your device or browser settings, then come back here.", tone: "warn" },
  unsupported: { title: "This browser can't receive push", body: "Use the Scope app, or Chrome, Edge, Firefox or Safari on a computer. You'll still see everything in the bell.", tone: "muted" },
  needs_install: { title: "Add Scope to your Home Screen first", body: "On iPhone and iPad, push works from the Home Screen app: tap Share, then “Add to Home Screen”, open Scope from there and turn push on.", tone: "muted" },
  not_configured: { title: "Push isn't switched on yet", body: "Your company's Scope account doesn't have push set up yet. Everything still arrives in the bell and your inbox.", tone: "muted" },
};

/** "Enable push on this device" with an honest status and "Send test notification". */
export function PushDeviceCard() {
  const [server, setServer] = useState<ServerPushStatus | null>(null);
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState<"enable" | "disable" | "test" | null>(null);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const [platform, setPlatform] = useState<"ios" | "android" | "web">("web");

  const refresh = useCallback(async () => {
    try {
      const s = await fetchServerStatus();
      setServer(s);
      setState(await getPushState(s));
    } catch {
      setState("unsupported");
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => {
      setPlatform(currentPlatform());
      void refresh();
    }, 0);
    return () => clearTimeout(t);
  }, [refresh]);

  const run = async (kind: "enable" | "disable" | "test") => {
    setBusy(kind);
    setMsg(null);
    try {
      if (kind === "enable") {
        const s = await enablePush(server ?? undefined);
        setState(s);
        if (s === "on") setMsg({ text: "Done. Send a test notification to check it arrives." });
      } else if (kind === "disable") {
        await disablePush();
        setState("off");
      } else {
        const r = await sendTestPush();
        window.dispatchEvent(new Event("scope:notifications-changed"));
        setMsg({ text: r.pushing ? `Test sent to your inbox and ${r.pushing} device${r.pushing === 1 ? "" : "s"}.` : "Test sent to your inbox. No device is getting push yet." });
      }
    } catch (e) {
      setMsg({ text: (e as Error).message || "Something went wrong. Try again.", error: true });
    } finally {
      setBusy(null);
    }
  };

  const c = state ? COPY[state] : null;
  const Icon = state === "on" ? CircleCheck : state === "blocked" ? CircleAlert : state === "off" ? BellOff : Smartphone;
  return (
    <div className="space-y-3" data-testid="push-device" data-state={state ?? "loading"} data-platform={platform}>
      <div className={cn("flex items-start gap-3 rounded-xl px-3.5 py-3", c?.tone === "ok" ? "bg-success-soft" : c?.tone === "warn" ? "bg-warning-soft" : "bg-surface-2")}>
        {state === null ? <Loader2 className="mt-0.5 size-5 shrink-0 animate-spin text-muted" /> : <Icon className={cn("mt-0.5 size-5 shrink-0", c?.tone === "ok" ? "text-success" : c?.tone === "warn" ? "text-warning" : "text-muted")} />}
        <div className="min-w-0">
          <p className="text-[15px] font-medium" data-testid="push-state-title">{c?.title ?? "Checking this device…"}</p>
          {c ? <p className="mt-0.5 text-sm text-muted">{c.body}</p> : null}
        </div>
      </div>
      <div className="flex flex-col gap-2 sm:flex-row">
        {state === "off" ? (
          <Button size="lg" className="w-full sm:w-auto" onClick={() => void run("enable")} disabled={busy !== null}>
            {busy === "enable" ? <Loader2 className="size-5 animate-spin" /> : <BellRing className="size-5" />} Enable push on this device
          </Button>
        ) : null}
        {state === "on" ? (
          <Button size="lg" variant="secondary" className="w-full sm:w-auto" onClick={() => void run("disable")} disabled={busy !== null}>
            {busy === "disable" ? <Loader2 className="size-5 animate-spin" /> : <BellOff className="size-5" />} Turn off on this device
          </Button>
        ) : null}
        <Button size="lg" variant="secondary" className="w-full sm:w-auto" onClick={() => void run("test")} disabled={busy !== null || state === null} data-testid="send-test">
          {busy === "test" ? <Loader2 className="size-5 animate-spin" /> : <Send className="size-5" />} Send test notification
        </Button>
      </div>
      {msg ? <p role="status" className={cn("text-sm", msg.error ? "text-danger" : "text-muted")} data-testid="push-message">{msg.text}</p> : null}
    </div>
  );
}
