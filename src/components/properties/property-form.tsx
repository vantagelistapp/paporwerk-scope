"use client";
import { useActionState, useState } from "react";
import { Pencil } from "lucide-react";
import { Button, Field, FormError, Input, Select, Textarea } from "@/components/ui";
import type { ActionResult } from "@/server/action";
import { Sheet } from "@/components/projects/sheet";
import { createPropertyAction, updatePropertyAction } from "@/app/app/properties/actions";

export const PROPERTY_TYPES = [
  ["residential", "Single-family residential"], ["multifamily", "Multifamily"], ["commercial", "Commercial"],
  ["industrial", "Industrial"], ["land", "Land"], ["other", "Other"],
] as const;

export interface PropertyValues {
  name: string; propertyType: string | null; customerId: string | null; addressLine1: string | null; addressLine2: string | null;
  city: string | null; region: string | null; postalCode: string | null; country: string | null; notes: string | null;
}
type Opt = { id: string; name: string };

function Fields({ v, customers, fieldErrors }: { v?: Partial<PropertyValues>; customers: Opt[]; fieldErrors?: Record<string, string> }) {
  return (
    <>
      <Field label="Property name" htmlFor="pf-name" hint="A short label, e.g. “Oak Ridge Unit 4B” or the street address." error={fieldErrors?.name}>
        <Input id="pf-name" name="name" defaultValue={v?.name ?? ""} required maxLength={200} />
      </Field>
      <Field label="Street address" htmlFor="pf-a1"><Input id="pf-a1" name="addressLine1" defaultValue={v?.addressLine1 ?? ""} autoComplete="address-line1" maxLength={200} /></Field>
      <Field label="Unit, suite (optional)" htmlFor="pf-a2"><Input id="pf-a2" name="addressLine2" defaultValue={v?.addressLine2 ?? ""} autoComplete="address-line2" maxLength={200} /></Field>
      <div className="grid grid-cols-[1fr_5rem_6.5rem] gap-2">
        <Field label="City" htmlFor="pf-city"><Input id="pf-city" name="city" defaultValue={v?.city ?? ""} autoComplete="address-level2" maxLength={100} /></Field>
        <Field label="State" htmlFor="pf-region"><Input id="pf-region" name="region" defaultValue={v?.region ?? ""} autoComplete="address-level1" maxLength={100} /></Field>
        <Field label="ZIP" htmlFor="pf-zip"><Input id="pf-zip" name="postalCode" defaultValue={v?.postalCode ?? ""} autoComplete="postal-code" maxLength={20} /></Field>
      </div>
      <input type="hidden" name="country" value={v?.country ?? ""} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Type" htmlFor="pf-type">
          <Select id="pf-type" name="propertyType" defaultValue={v?.propertyType ?? ""}>
            <option value="">Not specified</option>
            {PROPERTY_TYPES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </Select>
        </Field>
        <Field label="Owner / customer" htmlFor="pf-cust">
          <Select id="pf-cust" name="customerId" defaultValue={v?.customerId ?? ""}>
            <option value="">None</option>
            {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        </Field>
      </div>
      <Field label="Notes" htmlFor="pf-notes" hint="Access codes, parking, gate instructions…">
        <Textarea id="pf-notes" name="notes" defaultValue={v?.notes ?? ""} maxLength={4000} />
      </Field>
    </>
  );
}

export function NewPropertyForm({ customers }: { customers: Opt[] }) {
  const [state, act, pending] = useActionState(createPropertyAction, null);
  const fe = state && !state.ok ? state.fieldErrors : undefined;
  return (
    <form action={act} className="space-y-4">
      <FormError message={state && !state.ok ? state.error : null} />
      <Fields customers={customers} fieldErrors={fe} />
      <Button type="submit" size="lg" className="w-full sm:w-auto" disabled={pending}>{pending ? "Saving…" : "Save property"}</Button>
    </form>
  );
}

export function EditPropertyButton({ id, values, customers }: { id: string; values: PropertyValues; customers: Opt[] }) {
  const [open, setOpen] = useState(false);
  const [state, act, pending] = useActionState(async (prev: ActionResult<void> | null, fd: FormData) => {
    const r = await updatePropertyAction(id, prev, fd);
    if (r.ok) setOpen(false);
    return r;
  }, null);
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}><Pencil className="size-4" /> Edit</Button>
      <Sheet open={open} onClose={() => setOpen(false)} title="Edit property">
        <form action={act} className="space-y-4" key={open ? "o" : "c"}>
          <FormError message={state && !state.ok ? state.error : null} />
          <Fields v={values} customers={customers} fieldErrors={state && !state.ok ? state.fieldErrors : undefined} />
          <div className="flex gap-2 pt-1">
            <Button type="button" variant="secondary" size="lg" className="flex-1" onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" size="lg" className="flex-1" disabled={pending}>{pending ? "Saving…" : "Save"}</Button>
          </div>
        </form>
      </Sheet>
    </>
  );
}
