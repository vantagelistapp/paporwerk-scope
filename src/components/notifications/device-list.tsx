"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Globe, Loader2, Smartphone, X } from "lucide-react";
import { relativeTime } from "@/components/projects/format";

type Device = { id: string; platform: string; label: string | null; appVersion: string | null; lastSeenAt: string; lastSuccessAt: string | null; lastError: string | null; failureCount: number };

/** My devices that get push, with "Remove". */
export function DeviceList({ devices }: { devices: Device[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const remove = async (id: string) => {
    setBusy(id);
    await fetch("/api/push/devices", { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ id }) }).catch(() => undefined);
    setBusy(null);
    router.refresh();
  };
  return (
    <ul className="divide-y divide-border rounded-xl border border-border" data-testid="push-devices">
      {devices.map((d) => (
        <li key={d.id} className="flex min-h-14 items-center gap-3 py-2 pr-1.5 pl-3.5">
          <span className="text-muted [&>svg]:size-5">{d.platform === "web" ? <Globe /> : <Smartphone />}</span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[15px] font-medium">{d.label ?? (d.platform === "web" ? "Browser" : d.platform === "ios" ? "iPhone app" : "Android app")}</span>
            <span className="block truncate text-xs text-muted">
              {d.lastSuccessAt ? `Last push ${relativeTime(new Date(d.lastSuccessAt))}` : `Added ${relativeTime(new Date(d.lastSeenAt))}`}
              {d.appVersion ? ` · v${d.appVersion}` : ""}
              {d.failureCount > 0 && d.lastError ? ` · last try failed` : ""}
            </span>
          </span>
          <button type="button" onClick={() => void remove(d.id)} disabled={busy !== null} aria-label={`Remove ${d.label ?? "device"}`} className="flex size-11 shrink-0 items-center justify-center rounded-xl text-muted hover:bg-surface-2 hover:text-text disabled:opacity-50">
            {busy === d.id ? <Loader2 className="size-5 animate-spin" /> : <X className="size-5" />}
          </button>
        </li>
      ))}
    </ul>
  );
}
