"use client";
import { useState, useTransition } from "react";
import { CreditCard, Loader2 } from "lucide-react";
import { Button, FormError } from "@/components/ui";
import type { ActionResult } from "@/server/action";

/** Public "Pay now": asks the server for a Stripe Checkout page on the contractor's account, then goes there. */
export function PayNowButton({ token, label, action }: { token: string; label: string; action: (token: string) => Promise<ActionResult<{ url: string }>> }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="space-y-2">
      <Button
        size="lg"
        className="w-full"
        disabled={pending}
        onClick={() =>
          start(async () => {
            setError(null);
            const r = await action(token);
            if (!r.ok) return setError(r.error);
            window.location.assign(r.data.url);
          })
        }
      >
        {pending ? <Loader2 className="size-5 animate-spin" /> : <CreditCard className="size-5" />} {label}
      </Button>
      <FormError message={error} />
    </div>
  );
}
