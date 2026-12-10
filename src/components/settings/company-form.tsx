"use client";
import { useActionState, useState } from "react";
import { Check } from "lucide-react";
import { Button, Card, CardBody, CardHeader, Field, FormError, Input, Select, Textarea } from "@/components/ui";
import { COMMON_TIME_ZONES, DEFAULT_TIME_ZONE } from "@/lib/schedule/time";
import { updateCompanyAction } from "@/app/app/more/company/actions";

export interface CompanyValues {
  name: string; legalName: string | null; email: string | null; phone: string | null; website: string | null;
  addressLine1: string | null; addressLine2: string | null; city: string | null; region: string | null; postalCode: string | null; country: string | null;
  licenseText: string | null; brandColor: string; documentFooter: string | null;
  defaultTaxRatePct: string | null; defaultMarkupPct: string | null; defaultWastePct: string | null; currency: string;
  timeZone: string | null;
}
/** "8.2500" → "8.25", "0.0000" → "0" */
const trimPct = (v: string | null) => (v ? v.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "") : "0");

/** `zones`: the full IANA list, computed on the server (browser and server lists can differ). */
export function CompanyForm({ values: v, canEdit, zones = [] }: { values: CompanyValues; canEdit: boolean; zones?: string[] }) {
  const [state, act, pending] = useActionState(updateCompanyAction, null);
  const [color, setColor] = useState(v.brandColor);
  const fe = state && !state.ok ? state.fieldErrors : undefined;
  const validHex = /^#[0-9a-fA-F]{6}$/.test(color);
  return (
    <form action={act} className="space-y-6">
      <fieldset disabled={!canEdit} className="space-y-6">
        <Card>
          <CardHeader title="Business" />
          <CardBody className="space-y-4">
            <Field label="Company name" htmlFor="c-name" error={fe?.name}><Input id="c-name" name="name" defaultValue={v.name} required maxLength={160} autoComplete="organization" /></Field>
            <Field label="Legal name" htmlFor="c-legal" hint="If different from the name customers know you by."><Input id="c-legal" name="legalName" defaultValue={v.legalName ?? ""} maxLength={200} /></Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Email" htmlFor="c-email" error={fe?.email}><Input id="c-email" name="email" type="email" inputMode="email" defaultValue={v.email ?? ""} maxLength={200} /></Field>
              <Field label="Phone" htmlFor="c-phone"><Input id="c-phone" name="phone" type="tel" inputMode="tel" defaultValue={v.phone ?? ""} maxLength={60} /></Field>
            </div>
            <Field label="Website" htmlFor="c-web"><Input id="c-web" name="website" inputMode="url" defaultValue={v.website ?? ""} maxLength={200} placeholder="example.com" /></Field>
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Address" />
          <CardBody className="space-y-4">
            <Field label="Street address" htmlFor="c-a1"><Input id="c-a1" name="addressLine1" defaultValue={v.addressLine1 ?? ""} autoComplete="address-line1" maxLength={200} /></Field>
            <Field label="Suite, unit (optional)" htmlFor="c-a2"><Input id="c-a2" name="addressLine2" defaultValue={v.addressLine2 ?? ""} autoComplete="address-line2" maxLength={200} /></Field>
            <div className="grid grid-cols-[1fr_5rem_6.5rem] gap-2">
              <Field label="City" htmlFor="c-city"><Input id="c-city" name="city" defaultValue={v.city ?? ""} autoComplete="address-level2" maxLength={100} /></Field>
              <Field label="State" htmlFor="c-region"><Input id="c-region" name="region" defaultValue={v.region ?? ""} autoComplete="address-level1" maxLength={100} /></Field>
              <Field label="ZIP" htmlFor="c-zip"><Input id="c-zip" name="postalCode" defaultValue={v.postalCode ?? ""} autoComplete="postal-code" maxLength={20} /></Field>
            </div>
            <Field label="Country" htmlFor="c-country"><Input id="c-country" name="country" defaultValue={v.country ?? ""} autoComplete="country-name" maxLength={60} /></Field>
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Documents" description="How your reports look and what they say at the bottom." />
          <CardBody className="space-y-4">
            <Field label="Brand color" htmlFor="c-color-hex" error={fe?.brandColor} hint="Used for headings and accents on PDFs.">
              <div className="flex items-center gap-3">
                <input type="color" aria-label="Pick brand color" value={validHex ? color : "#1F3A5F"} onChange={(e) => setColor(e.target.value.toUpperCase())}
                  className="h-12 w-16 shrink-0 cursor-pointer rounded-xl border border-border bg-surface p-1" />
                <Input id="c-color-hex" name="brandColor" value={color} onChange={(e) => setColor(e.target.value)} maxLength={7} className="font-mono uppercase" pattern="#[0-9A-Fa-f]{6}" />
              </div>
            </Field>
            <Field label="License / registration" htmlFor="c-lic" hint="Printed exactly as you enter it. Only include licenses you actually hold.">
              <Textarea id="c-lic" name="licenseText" defaultValue={v.licenseText ?? ""} maxLength={1000} className="min-h-16" placeholder="e.g. State Contractor License #123456" />
            </Field>
            <Field label="Document footer" htmlFor="c-footer" hint="Short note on every page, e.g. payment terms or a thank-you.">
              <Textarea id="c-footer" name="documentFooter" defaultValue={v.documentFooter ?? ""} maxLength={1000} className="min-h-16" />
            </Field>
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Pricing defaults" description="Pre-filled on new estimates. You can change them per project." />
          <CardBody className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <Field label="Tax rate %" htmlFor="c-tax" error={fe?.defaultTaxRatePct}><Input id="c-tax" name="defaultTaxRatePct" inputMode="decimal" defaultValue={trimPct(v.defaultTaxRatePct)} maxLength={8} /></Field>
            <Field label="Markup %" htmlFor="c-markup" error={fe?.defaultMarkupPct}><Input id="c-markup" name="defaultMarkupPct" inputMode="decimal" defaultValue={trimPct(v.defaultMarkupPct)} maxLength={8} /></Field>
            <Field label="Waste %" htmlFor="c-waste" error={fe?.defaultWastePct}><Input id="c-waste" name="defaultWastePct" inputMode="decimal" defaultValue={trimPct(v.defaultWastePct)} maxLength={8} /></Field>
            <Field label="Currency" htmlFor="c-cur" error={fe?.currency}><Input id="c-cur" name="currency" defaultValue={v.currency} maxLength={3} className="uppercase" /></Field>
          </CardBody>
        </Card>
        <Card id="time-zone" className="scroll-mt-4">
          <CardHeader title="Schedule" description="Days on the schedule, reminders and calendar links use this time zone." />
          <CardBody>
            <Field label="Time zone" htmlFor="c-tz" error={fe?.timeZone} hint={v.timeZone ? undefined : `Not set yet: the first scheduled event uses that person's device time zone (until then ${DEFAULT_TIME_ZONE.replace(/_/g, " ")}).`}>
              <Select id="c-tz" name="timeZone" defaultValue={v.timeZone ?? ""}>
                {!v.timeZone && <option value="">Not set</option>}
                <optgroup label="Common">
                  {COMMON_TIME_ZONES.map((z) => <option key={z.id} value={z.id}>{z.label}</option>)}
                </optgroup>
                <optgroup label="All time zones">
                  {[...new Set([...zones, ...(v.timeZone ? [v.timeZone] : [])])].filter((z) => !COMMON_TIME_ZONES.some((c) => c.id === z)).map((z) => <option key={z} value={z}>{z.replace(/_/g, " ")}</option>)}
                </optgroup>
              </Select>
            </Field>
          </CardBody>
        </Card>
      </fieldset>

      {canEdit && (
        <div className="sticky bottom-[var(--nav-offset)] z-10 space-y-3 lg:static">
          <FormError message={state && !state.ok ? state.error : null} />
          <div className="flex items-center gap-3">
            <Button type="submit" size="lg" className="shadow-pop lg:shadow-card" disabled={pending}>{pending ? "Saving…" : "Save company profile"}</Button>
            {state?.ok && !pending && <span className="inline-flex items-center gap-1 text-sm text-success"><Check className="size-4" /> Saved</span>}
          </div>
        </div>
      )}
    </form>
  );
}
