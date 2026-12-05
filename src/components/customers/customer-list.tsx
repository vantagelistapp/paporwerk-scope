"use client";
import { useActionState, useState } from "react";
import { Mail, Pencil, Phone, Plus, X } from "lucide-react";
import { Button, Field, FormError, Input, Textarea } from "@/components/ui";
import type { ActionResult } from "@/server/action";
import { saveCustomerAction } from "@/app/app/customers/actions";

export interface CustomerRow {
  id: string; name: string; company: string | null; email: string | null; phone: string | null;
  addressLine1: string | null; city: string | null; region: string | null; postalCode: string | null; notes: string | null;
}

function CustomerForm({ c, onDone, onCancel }: { c?: CustomerRow; onDone: () => void; onCancel: () => void }) {
  const [state, act, pending] = useActionState(async (prev: ActionResult<void> | null, fd: FormData) => {
    const r = await saveCustomerAction(c?.id ?? null, prev, fd);
    if (r.ok) onDone();
    return r;
  }, null);
  const fe = state && !state.ok ? state.fieldErrors : undefined;
  const p = c?.id ?? "new";
  return (
    <form action={act} className="space-y-3">
      <FormError message={state && !state.ok ? state.error : null} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name" htmlFor={`${p}-name`} error={fe?.name}><Input id={`${p}-name`} name="name" defaultValue={c?.name ?? ""} required maxLength={160} autoFocus={!c} /></Field>
        <Field label="Company" htmlFor={`${p}-co`}><Input id={`${p}-co`} name="company" defaultValue={c?.company ?? ""} maxLength={160} /></Field>
        <Field label="Email" htmlFor={`${p}-email`} error={fe?.email}><Input id={`${p}-email`} name="email" type="email" inputMode="email" defaultValue={c?.email ?? ""} maxLength={200} /></Field>
        <Field label="Phone" htmlFor={`${p}-phone`}><Input id={`${p}-phone`} name="phone" type="tel" inputMode="tel" defaultValue={c?.phone ?? ""} maxLength={60} /></Field>
        <Field label="Mailing address" htmlFor={`${p}-addr`} className="sm:col-span-2"><Input id={`${p}-addr`} name="addressLine1" defaultValue={c?.addressLine1 ?? ""} maxLength={200} /></Field>
      </div>
      <div className="grid grid-cols-[1fr_5rem_6.5rem] gap-2">
        <Field label="City" htmlFor={`${p}-city`}><Input id={`${p}-city`} name="city" defaultValue={c?.city ?? ""} maxLength={100} /></Field>
        <Field label="State" htmlFor={`${p}-region`}><Input id={`${p}-region`} name="region" defaultValue={c?.region ?? ""} maxLength={100} /></Field>
        <Field label="ZIP" htmlFor={`${p}-zip`}><Input id={`${p}-zip`} name="postalCode" defaultValue={c?.postalCode ?? ""} maxLength={20} /></Field>
      </div>
      <Field label="Notes" htmlFor={`${p}-notes`}><Textarea id={`${p}-notes`} name="notes" defaultValue={c?.notes ?? ""} maxLength={4000} className="min-h-16" /></Field>
      <div className="flex gap-2">
        <Button type="button" variant="secondary" onClick={onCancel}>Cancel</Button>
        <Button type="submit" disabled={pending}>{pending ? "Saving…" : c ? "Save" : "Add customer"}</Button>
      </div>
    </form>
  );
}

export function CustomerList({ customers, canEdit }: { customers: CustomerRow[]; canEdit: boolean }) {
  const [editing, setEditing] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  return (
    <div className="space-y-3">
      {canEdit && (adding ? (
        <div className="rounded-2xl border border-border bg-surface p-4 shadow-card">
          <div className="mb-2 flex items-center justify-between"><h2 className="font-semibold">New customer</h2>
            <button type="button" aria-label="Close" onClick={() => setAdding(false)} className="flex size-11 items-center justify-center rounded-xl text-muted hover:bg-surface-2"><X className="size-5" /></button></div>
          <CustomerForm onDone={() => setAdding(false)} onCancel={() => setAdding(false)} />
        </div>
      ) : (
        <Button size="lg" onClick={() => setAdding(true)}><Plus className="size-5" /> Add customer</Button>
      ))}
      {customers.length === 0 ? (
        <p className="rounded-2xl border border-dashed border-border-strong px-4 py-10 text-center text-sm text-muted">
          No customers yet. Customers are who your documents are prepared for — add them here or while creating a project.
        </p>
      ) : (
        <ul className="divide-y divide-border rounded-2xl border border-border bg-surface shadow-card">
          {customers.map((c) => (
            <li key={c.id} className="px-4 py-3">
              {editing === c.id ? (
                <CustomerForm c={c} onDone={() => setEditing(null)} onCancel={() => setEditing(null)} />
              ) : (
                <div className="flex items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[15px] font-semibold">{c.name}{c.company ? <span className="font-normal text-muted"> · {c.company}</span> : null}</div>
                    <div className="mt-0.5 flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted">
                      {c.email && <a href={`mailto:${c.email}`} className="inline-flex items-center gap-1 hover:text-text"><Mail className="size-3.5" />{c.email}</a>}
                      {c.phone && <a href={`tel:${c.phone}`} className="inline-flex items-center gap-1 hover:text-text"><Phone className="size-3.5" />{c.phone}</a>}
                      {[c.addressLine1, c.city].filter(Boolean).length > 0 && <span>{[c.addressLine1, c.city, c.region].filter(Boolean).join(", ")}</span>}
                    </div>
                  </div>
                  {canEdit && (
                    <button type="button" aria-label={`Edit ${c.name}`} onClick={() => setEditing(c.id)} className="-mr-2 flex size-11 shrink-0 items-center justify-center rounded-xl text-muted hover:bg-surface-2 hover:text-text">
                      <Pencil className="size-[18px]" />
                    </button>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
