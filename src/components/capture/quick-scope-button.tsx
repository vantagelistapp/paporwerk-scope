"use client";

import { useActionState, useRef } from "react";
import { Loader2, Zap } from "lucide-react";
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
        className="flex w-full items-center gap-4 rounded-3xl bg-accent px-5 py-5 text-left text-white shadow-pop transition active:scale-[0.99] disabled:opacity-80"
      >
        <span className="inline-flex size-14 shrink-0 items-center justify-center rounded-2xl bg-white/15">
          {pending ? <Loader2 className="size-7 animate-spin" /> : <Zap className="size-7" strokeWidth={2.4} />}
        </span>
        <span className="min-w-0">
          <span className="block text-xl font-semibold">Quick Scope</span>
          <span className="block text-[15px] text-white/85">Start talking now — organize it later</span>
        </span>
      </button>
      {state && !state.ok ? <FormError message={state.error} /> : null}
    </form>
  );
}
