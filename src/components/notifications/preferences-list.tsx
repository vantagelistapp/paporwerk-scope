"use client";
import { useState, useTransition } from "react";
import { Switch } from "@/components/documents/switch";
import type { ActionResult } from "@/server/action";
import type { NotificationPrefs } from "@/lib/notifications/categories";

type Row = { id: keyof NotificationPrefs; label: string; description: string; inApp: boolean; push: boolean };

/** Category × channel toggles, saved one at a time (optimistic, reverts on error). */
export function PreferencesList({ categories, action }: { categories: Row[]; action: (category: string, channel: "inApp" | "push", value: boolean) => Promise<ActionResult<NotificationPrefs>> }) {
  const [rows, setRows] = useState(categories);
  const [error, setError] = useState<string | null>(null);
  const [, start] = useTransition();

  const set = (id: Row["id"], channel: "inApp" | "push", value: boolean) => {
    setError(null);
    setRows((r) => r.map((x) => (x.id === id ? { ...x, [channel]: value } : x)));
    start(async () => {
      const res = await action(id, channel, value);
      if (!res.ok) {
        setError(res.error);
        setRows((r) => r.map((x) => (x.id === id ? { ...x, [channel]: !value } : x)));
      }
    });
  };

  return (
    <div>
      <div className="mb-1 hidden grid-cols-[minmax(0,1fr)_4.5rem_4.5rem] px-1 text-xs font-semibold tracking-[0.08em] text-muted uppercase sm:grid">
        <span />
        <span className="text-center">In app</span>
        <span className="text-center">Push</span>
      </div>
      <ul className="divide-y divide-border" data-testid="notification-prefs">
        {rows.map((r) => (
          <li key={r.id} className="grid grid-cols-1 gap-3 py-3.5 sm:grid-cols-[minmax(0,1fr)_4.5rem_4.5rem] sm:items-center sm:gap-0" data-testid={`pref-${r.id}`}>
            <div className="min-w-0 pr-2">
              <p className="text-[15px] font-medium">{r.label}</p>
              <p className="mt-0.5 text-sm text-muted">{r.description}</p>
            </div>
            <div className="flex items-center gap-6 sm:contents">
              <label className="flex min-h-11 items-center gap-2.5 sm:justify-center">
                <Switch checked={r.inApp} onChange={(v) => set(r.id, "inApp", v)} label={`${r.label}: in app`} />
                <span className="text-sm text-muted sm:hidden">In app</span>
              </label>
              <label className="flex min-h-11 items-center gap-2.5 sm:justify-center">
                <Switch checked={r.push} onChange={(v) => set(r.id, "push", v)} label={`${r.label}: push`} />
                <span className="text-sm text-muted sm:hidden">Push</span>
              </label>
            </div>
          </li>
        ))}
      </ul>
      {error ? <p role="alert" className="mt-2 text-sm text-danger">{error}</p> : null}
      <p className="mt-2 text-xs text-muted">With both off you won&apos;t hear about it at all. With only push on, it still lands in your inbox, without a badge.</p>
    </div>
  );
}
