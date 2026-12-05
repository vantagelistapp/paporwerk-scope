"use client";
import { useActionState, useState } from "react";
import { Plus } from "lucide-react";
import { Button, Field, FormError, Input, Select } from "@/components/ui";
import { Sheet } from "@/components/pricing/sheet";
import { CO_REASON_LABELS } from "./labels";

type State = { ok: true; data: null } | { ok: false; error: string; fieldErrors?: Record<string, string> } | null;

export function NewChangeOrderButton({ action, nextNumber }: { action: (prev: unknown, fd: FormData) => Promise<State>; nextNumber: number }) {
  const [open, setOpen] = useState(false);
  const [state, act, pending] = useActionState(action, null);
  return (
    <>
      <Button onClick={() => setOpen(true)}><Plus className="size-4" /> New change order</Button>
      <Sheet open={open} onClose={() => setOpen(false)} title={`New change order #${nextNumber}`}>
        <form action={act} className="space-y-4">
          <FormError message={state && !state.ok ? state.error : null} />
          <Field label="Title" htmlFor="co-title" hint="Short summary, e.g. “Replace rotted subfloor in hall bath”.">
            <Input id="co-title" name="title" required maxLength={200} autoFocus />
          </Field>
          <Field label="Reason" htmlFor="co-reason">
            <Select id="co-reason" name="reason" defaultValue="customer_request">
              {Object.entries(CO_REASON_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </Select>
          </Field>
          <Button type="submit" size="lg" className="w-full" disabled={pending}>{pending ? "Creating…" : "Create draft"}</Button>
        </form>
      </Sheet>
    </>
  );
}
