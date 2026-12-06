"use client";

import { useActionState, useRef } from "react";
import { ChevronRight, Loader2, Zap } from "lucide-react";
import { FormError } from "@/components/ui";
import type { ActionResult } from "@/server/action";

/** "Mon D, h:mm a" in the user's own time zone, e.g. "Dec 5, 3:04 PM". */
function localLabel(d = new Date()) {
  const date = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" }).format(d);
  const time = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" }).format(d).replace(/ /g, " ");
  return `${date}, ${time}`;
}

export function QuickScopeButton({ action }: { action: (prev: unknown, fd: FormData) => Promise<ActionResult> }) {
  const [state, formAction, pending] = useActionState(action, null);
  const labelRef = useRef<HTMLInputElement>(null);
  const stamp = () => {
    if (labelRef.current) labelRef.current.value = localLabel();
  };
  return (
    <form action={formAction}>
      <input ref={labelRef} type="hidden" name="label" defaultValue="" />
      <button
        type="submit"
        disabled={pending}
        onClick={stamp}
        className="flex min-h-16 w-full items-center gap-3 rounded-2xl border border-border bg-surface px-4 py-3 text-left shadow-card transition hover:border-brand/50 active:scale-[0.99] disabled:opacity-80"
      >
        <span className="inline-flex size-11 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand">
          {pending ? <Loader2 className="size-6 animate-spin" /> : <Zap className="size-6" strokeWidth={2} />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block font-semibold text-text">Quick Scope</span>
          <span className="block text-sm text-muted">Start talking now — organize it later</span>
        </span>
        <ChevronRight className="size-5 shrink-0 text-subtle" />
      </button>
      {state && !state.ok ? <FormError message={state.error} /> : null}
    </form>
  );
}
