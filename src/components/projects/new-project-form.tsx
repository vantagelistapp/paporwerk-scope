"use client";
import Link from "next/link";
import { useActionState, useMemo, useState } from "react";
import { Camera, ClipboardCheck, FilePlus2, Footprints, ListChecks, Zap, type LucideIcon } from "lucide-react";
import { Button, Field, FormError, Input, Select } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { PROJECT_MODES, PROJECT_MODE_LABELS, type ProjectMode } from "@/lib/contracts/domain";
import { createProjectAction, type CreateProjectResult } from "@/app/app/projects/new/actions";

const MODE_META: Record<ProjectMode, { icon: LucideIcon; blurb: string }> = {
  quick_scope: { icon: Zap, blurb: "Talk through a job and leave with a scope of work." },
  walkthrough: { icon: Footprints, blurb: "Room-by-room notes, photos and measurements." },
  condition_report: { icon: ClipboardCheck, blurb: "Record existing conditions for move-in, move-out or turnover." },
  project_documentation: { icon: Camera, blurb: "Dated site visits and before/after photos as work progresses." },
  change_order: { icon: FilePlus2, blurb: "Document added or changed work on a job." },
  punch_list: { icon: ListChecks, blurb: "List what's left to finish, then verify it." },
};

type Opt = { id: string; name: string; address?: string | null; customerId?: string | null };

export function NewProjectForm({ properties, customers, defaultMode, defaultPropertyId, limitMessage }: {
  properties: Opt[]; customers: Opt[]; defaultMode: ProjectMode; defaultPropertyId?: string; limitMessage?: string | null;
}) {
  const [state, act, pending] = useActionState<CreateProjectResult | null, FormData>(createProjectAction, null);
  const [mode, setMode] = useState<ProjectMode>(defaultMode);
  const [propertyChoice, setPropertyChoice] = useState(defaultPropertyId ?? "");
  const [newPropName, setNewPropName] = useState("");
  const [newPropAddress, setNewPropAddress] = useState("");
  const [customerChoice, setCustomerChoice] = useState(() => properties.find((p) => p.id === defaultPropertyId)?.customerId ?? "");
  const [name, setName] = useState("");
  const [nameTouched, setNameTouched] = useState(false);

  const propertyLabel = propertyChoice === "new" ? newPropAddress || newPropName : properties.find((p) => p.id === propertyChoice)?.name ?? "";
  const smartName = useMemo(() => {
    const date = new Date().toLocaleDateString("en-US", { month: "short", day: "numeric" });
    return `${PROJECT_MODE_LABELS[mode]} — ${propertyLabel.trim() || date}`;
  }, [mode, propertyLabel]);
  const effectiveName = nameTouched ? name : smartName;

  const err = state && !state.ok ? state : null;
  const limitHit = (err && "limit" in err) || !!limitMessage;

  return (
    <form action={act} className="space-y-8">
      {limitHit && (
        <div role="alert" className="rounded-2xl border border-warning/40 bg-warning-soft px-4 py-3 text-[15px] text-warning">
          {err?.error ?? limitMessage}{" "}
          <Link href="/app/more/plan" className="font-semibold underline underline-offset-2">See plans and usage</Link>
        </div>
      )}
      {err && !("limit" in err) && <FormError message={err.error} />}

      <fieldset>
        <legend className="mb-3 text-sm font-semibold tracking-wide text-muted uppercase">What are you documenting?</legend>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {PROJECT_MODES.map((m) => {
            const Icon = MODE_META[m].icon;
            const selected = mode === m;
            return (
              <label key={m} className={cn(
                "flex cursor-pointer items-start gap-3 rounded-2xl border bg-surface p-4 shadow-card transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring",
                selected ? "border-brand ring-1 ring-brand" : "border-border hover:border-border-strong",
              )}>
                <input type="radio" name="mode" value={m} checked={selected} onChange={() => setMode(m)} className="sr-only" />
                <span className={cn("flex size-11 shrink-0 items-center justify-center rounded-xl", selected ? "bg-brand text-brand-fg" : "bg-surface-2 text-muted")}>
                  <Icon className="size-5" />
                </span>
                <span className="min-w-0">
                  <span className="block text-[15px] font-semibold">{PROJECT_MODE_LABELS[m]}</span>
                  <span className="mt-0.5 block text-sm text-muted">{MODE_META[m].blurb}</span>
                </span>
              </label>
            );
          })}
        </div>
      </fieldset>

      <fieldset className="space-y-4">
        <legend className="mb-3 text-sm font-semibold tracking-wide text-muted uppercase">Property</legend>
        <Field label="Property" htmlFor="np-prop" hint="Optional — you can attach one later.">
          <Select id="np-prop" name="propertyChoice" value={propertyChoice} onChange={(e) => {
            setPropertyChoice(e.target.value);
            const c = properties.find((p) => p.id === e.target.value)?.customerId;
            if (c && !customerChoice) setCustomerChoice(c);
          }}>
            <option value="">No property</option>
            <option value="new">+ New property…</option>
            {properties.map((p) => <option key={p.id} value={p.id}>{p.address ? `${p.name} — ${p.address}` : p.name}</option>)}
          </Select>
        </Field>
        {propertyChoice === "new" && (
          <div className="space-y-4 rounded-2xl border border-border bg-surface-2/50 p-4">
            <Field label="Street address" htmlFor="np-addr">
              <Input id="np-addr" name="propertyAddress" value={newPropAddress} onChange={(e) => setNewPropAddress(e.target.value)} autoComplete="street-address" maxLength={200} placeholder="123 Main St" />
            </Field>
            <div className="grid grid-cols-[1fr_5rem_6.5rem] gap-2">
              <Field label="City" htmlFor="np-city"><Input id="np-city" name="propertyCity" autoComplete="address-level2" maxLength={100} /></Field>
              <Field label="State" htmlFor="np-region"><Input id="np-region" name="propertyRegion" autoComplete="address-level1" maxLength={100} /></Field>
              <Field label="ZIP" htmlFor="np-zip"><Input id="np-zip" name="propertyPostal" autoComplete="postal-code" inputMode="numeric" maxLength={20} /></Field>
            </div>
            <Field label="Property name" htmlFor="np-pname" hint="Optional, e.g. “Oak Ridge Unit 4B”. Defaults to the address.">
              <Input id="np-pname" name="propertyName" value={newPropName} onChange={(e) => setNewPropName(e.target.value)} maxLength={200} />
            </Field>
          </div>
        )}
        <Field label="Customer" htmlFor="np-cust" hint="Optional. Who the documents are prepared for.">
          <Select id="np-cust" name="customerChoice" value={customerChoice} onChange={(e) => setCustomerChoice(e.target.value)}>
            <option value="">No customer</option>
            <option value="new">+ New customer…</option>
            {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        </Field>
        {customerChoice === "new" && (
          <div className="space-y-4 rounded-2xl border border-border bg-surface-2/50 p-4">
            <Field label="Customer name" htmlFor="np-cname"><Input id="np-cname" name="customerName" required maxLength={160} autoComplete="name" /></Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Email" htmlFor="np-cemail"><Input id="np-cemail" name="customerEmail" type="email" inputMode="email" autoComplete="email" maxLength={200} /></Field>
              <Field label="Phone" htmlFor="np-cphone"><Input id="np-cphone" name="customerPhone" type="tel" inputMode="tel" autoComplete="tel" maxLength={60} /></Field>
            </div>
          </div>
        )}
      </fieldset>

      <fieldset className="space-y-4">
        <legend className="mb-3 text-sm font-semibold tracking-wide text-muted uppercase">Name</legend>
        <Field label="Project name" htmlFor="np-name" error={err && "fieldErrors" in err ? err.fieldErrors?.name : undefined}>
          <Input id="np-name" name="name" value={effectiveName} onChange={(e) => { setNameTouched(true); setName(e.target.value); }} required maxLength={200} />
        </Field>
      </fieldset>

      <div className="sticky bottom-20 z-10 lg:static">
        <Button type="submit" size="xl" variant="accent" className="w-full shadow-pop sm:w-auto" disabled={pending}>
          {pending ? "Creating…" : mode === "punch_list" ? "Create & open punch list" : mode === "change_order" ? "Create & open change orders" : "Create & start capturing"}
        </Button>
      </div>
    </form>
  );
}
