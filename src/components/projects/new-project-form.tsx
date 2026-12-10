"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Camera, Check, ChevronRight, ClipboardCheck, FilePlus2, Footprints, Hammer, LayoutTemplate, ListChecks, Loader2, MapPin, Plus, Trash2, User, X, type LucideIcon,
} from "lucide-react";
import { Button, Field, FormError, Input, Textarea } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { PROJECT_MODES, type ProjectMode } from "@/lib/contracts/domain";
import { uploadPhoto } from "@/components/photos/upload-client";
import { createProjectAction, setProjectCoverAction, type CreateProjectResult } from "@/app/app/projects/new/actions";
import { Sheet } from "./sheet";
import { Sheet as WideSheet } from "@/components/pricing/sheet";
import type { ClientTemplate } from "@/components/templates/types";
import { TemplateLibrary } from "@/components/templates/library";
import { TemplateItemPicker } from "@/components/templates/item-picker";
import { newRequestId, useTemplateItems } from "@/components/templates/use-template-items";
import { WebPurchaseOnly } from "@/components/shell/store-gate";

/** Friendly, contractor-facing names for the project modes (the mode semantics are unchanged). */
export const PROJECT_TYPE_META: Record<ProjectMode, { label: string; icon: LucideIcon; blurb: string }> = {
  quick_scope: { label: "Renovation / Remodel", icon: Hammer, blurb: "Talk through the job and leave with a scope of work." },
  walkthrough: { label: "Property Walkthrough", icon: Footprints, blurb: "Room-by-room notes, photos and measurements." },
  condition_report: { label: "Condition Report", icon: ClipboardCheck, blurb: "Existing conditions for move-in, move-out or turnover." },
  project_documentation: { label: "Progress Documentation", icon: Camera, blurb: "Dated site visits and before/after photos as work progresses." },
  change_order: { label: "Change Order", icon: FilePlus2, blurb: "Document added or changed work on a job." },
  punch_list: { label: "Punch List", icon: ListChecks, blurb: "List what’s left to finish, then verify it." },
};

type Opt = { id: string; name: string; address?: string | null; customerId?: string | null };
type SheetId = "client" | "type" | "location" | "template" | null;

export function NewProjectForm({ properties, customers, defaultMode, defaultPropertyId, limitMessage, templates = null, recentTemplateIds = [], defaultTemplateId }: {
  properties: Opt[]; customers: Opt[]; defaultMode: ProjectMode; defaultPropertyId?: string; limitMessage?: string | null;
  /** Null when the person can't add scope (the "Start from template" step is hidden). */
  templates?: ClientTemplate[] | null; recentTemplateIds?: string[]; defaultTemplateId?: string;
}) {
  const router = useRouter();
  const [mode, setMode] = useState<ProjectMode>(defaultMode);
  const [propertyChoice, setPropertyChoice] = useState(defaultPropertyId ?? "");
  const [newProp, setNewProp] = useState({ address: "", city: "", region: "", postal: "", name: "" });
  const [customerChoice, setCustomerChoice] = useState(() => properties.find((p) => p.id === defaultPropertyId)?.customerId ?? "");
  const [newCustomerName, setNewCustomerName] = useState("");
  const [name, setName] = useState("");
  const [nameTouched, setNameTouched] = useState(false);
  const [sheet, setSheet] = useState<SheetId>(null);

  /* Optional "Start from template": chosen template, picked item keys and an optional room/area. */
  const initialTpl = templates?.find((t) => t.id === defaultTemplateId) ?? null;
  const [tpl, setTpl] = useState<ClientTemplate | null>(initialTpl);
  const [tplKeys, setTplKeys] = useState<Set<string>>(new Set());
  const [tplArea, setTplArea] = useState("");
  const [browsing, setBrowsing] = useState<ClientTemplate | null>(null); // template being previewed in the sheet
  const [browseKeys, setBrowseKeys] = useState<Set<string>>(new Set());
  // Library lists carry summaries only: items load when a template is opened (or preselected via ?template=).
  const initialItems = useTemplateItems(initialTpl?.id, (items) => setTplKeys((prev) => (prev.size ? prev : new Set(items.map((i) => i.key)))));
  const browsed = useTemplateItems(browsing?.id, (items) => setBrowseKeys((prev) => (prev.size ? prev : new Set(items.map((i) => i.key)))));
  // One nonce per form: a repeated submit returns the project already created instead of a second one.
  const requestId = useRef<string | null>(null);

  /* Cover photo: previewed locally, uploaded after the project exists. */
  const [cover, setCover] = useState<{ file: File; url: string } | null>(null);
  const coverInput = useRef<HTMLInputElement>(null);
  useEffect(() => () => { if (cover) URL.revokeObjectURL(cover.url); }, [cover]);
  const [coverStatus, setCoverStatus] = useState<string | null>(null);

  const newPropLabel = [newProp.address, newProp.city].filter(Boolean).join(", ") || newProp.name;
  const propertyLabel = propertyChoice === "new" ? newPropLabel : properties.find((p) => p.id === propertyChoice)?.address || properties.find((p) => p.id === propertyChoice)?.name || "";
  const customerLabel = customerChoice === "new" ? newCustomerName.trim() || "New client" : customers.find((c) => c.id === customerChoice)?.name ?? "";
  const smartName = useMemo(() => {
    const date = new Date().toLocaleDateString("en-US", { month: "short", day: "numeric" });
    const where = propertyChoice === "new" ? newProp.address || newProp.name : properties.find((p) => p.id === propertyChoice)?.name ?? "";
    return `${tpl?.name ?? PROJECT_TYPE_META[mode].label} — ${where.trim() || date}`;
  }, [mode, propertyChoice, newProp.address, newProp.name, properties, tpl]);
  const effectiveName = nameTouched ? name : smartName;

  const [state, act, pending] = useActionState<CreateProjectResult | null, FormData>(async (_prev, fd) => {
    fd.set("hasCover", cover ? "1" : "");
    fd.set("requestId", (requestId.current ??= newRequestId()));
    const r = await createProjectAction(null, fd);
    if (!r.ok || !r.data || !cover) return r;
    // Project exists: upload the cover photo, attach it, then continue.
    const { projectId, dest } = r.data;
    setCoverStatus("Uploading cover photo…");
    const up = await uploadPhoto(cover.file, { projectId }, () => undefined);
    if (up.status === "uploaded") await setProjectCoverAction(projectId, up.photo.id);
    router.push(dest);
    return r;
  }, null);

  const err = state && !state.ok ? state : null;
  const limitHit = (err && "limit" in err) || !!limitMessage;
  const busy = pending || (!!state?.ok && !!cover);
  const tplLoading = !!tpl && tpl.id === initialTpl?.id && tplKeys.size === 0 && initialItems.loading;
  const fieldErr = err && "fieldErrors" in err ? err.fieldErrors : undefined;

  return (
    <form action={act} className="space-y-5">
      {limitHit && (
        <div role="alert" className="rounded-2xl border border-warning/40 bg-warning-soft px-4 py-3 text-[15px] text-warning">
          {err?.error ?? limitMessage}{" "}
          <WebPurchaseOnly inline><Link href="/app/more/plan" className="font-semibold underline underline-offset-2">See plans and usage</Link></WebPurchaseOnly>
        </div>
      )}
      {err && !("limit" in err) && <FormError message={err.error} />}

      {/* Cover photo */}
      <div className="relative -mx-4 sm:mx-0">
        <button
          type="button"
          onClick={() => coverInput.current?.click()}
          className={cn("relative flex aspect-[16/9] w-full items-center justify-center overflow-hidden border-y border-border sm:rounded-2xl sm:border")}
          aria-label={cover ? "Change cover photo" : "Add a cover photo"}
        >
          {cover ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={cover.url} alt="Cover photo preview" className="absolute inset-0 size-full object-cover" />
          ) : (
            <>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/photos/framing-sunset.jpg" alt="" aria-hidden className="absolute inset-0 size-full object-cover object-[60%_45%]" />
              <span className="absolute inset-0 bg-gradient-to-t from-bg/60 via-transparent to-transparent" />
              <span className="absolute bottom-3 left-3 rounded-lg bg-black/55 px-2.5 py-1.5 text-xs font-medium text-white backdrop-blur">Tap to add your cover photo</span>
            </>
          )}
          <span className="absolute right-3 bottom-3 flex size-11 items-center justify-center rounded-xl bg-black/55 text-white backdrop-blur">
            <Camera className="size-5" />
          </span>
        </button>
        {cover ? (
          <button
            type="button"
            onClick={() => setCover(null)}
            aria-label="Remove cover photo"
            className="absolute top-3 right-3 flex size-11 items-center justify-center rounded-xl bg-black/55 text-white backdrop-blur hover:bg-black/70"
          >
            <Trash2 className="size-5" />
          </button>
        ) : null}
        <input
          ref={coverInput}
          type="file"
          accept="image/*"
          className="sr-only"
          tabIndex={-1}
          aria-hidden
          onChange={(e) => {
            const f = e.currentTarget.files?.[0];
            e.currentTarget.value = "";
            if (f) setCover({ file: f, url: URL.createObjectURL(f) });
          }}
        />
      </div>

      <Field label="Project Name" htmlFor="np-name" error={fieldErr?.name}>
        <Input id="np-name" name="name" value={effectiveName} onChange={(e) => { setNameTouched(true); setName(e.target.value); }} required maxLength={200} placeholder="e.g. Riverside Remodel" />
      </Field>

      <PickerRow id="np-client" label="Client" icon={User} value={customerLabel} placeholder="Select or add client" onClick={() => setSheet("client")} />
      <PickerRow id="np-type" label="Project Type" icon={PROJECT_TYPE_META[mode].icon} value={PROJECT_TYPE_META[mode].label} onClick={() => setSheet("type")} />
      {templates ? (
        <div className="space-y-1.5">
          <PickerRow id="np-template" label="Start from template (optional)" icon={LayoutTemplate}
            value={tpl ? `${tpl.name} · ${tplKeys.size} item${tplKeys.size === 1 ? "" : "s"}` : ""} placeholder="Blank project — no template"
            onClick={() => { setBrowsing(tpl); setBrowseKeys(new Set(tplKeys)); setSheet("template"); }} />
          {tpl ? (
            <div className="flex items-center gap-2">
              <Input aria-label="Room or area for template items (optional)" value={tplArea} onChange={(e) => setTplArea(e.target.value)} maxLength={120} placeholder="Room or area (optional), e.g. Kitchen" className="flex-1" />
              <button type="button" onClick={() => { setTpl(null); setTplKeys(new Set()); }} aria-label="Remove template"
                className="flex size-12 shrink-0 items-center justify-center rounded-xl border border-border text-muted hover:bg-surface-2"><X className="size-5" /></button>
            </div>
          ) : null}

      <PickerRow id="np-location" label="Location" icon={MapPin} value={propertyLabel} placeholder="Select or add a property" onClick={() => setSheet("location")} />

        </div>
      ) : null}

      <Field label="Notes (optional)" htmlFor="np-notes">
        <Textarea id="np-notes" name="notes" rows={3} maxLength={8000} placeholder="e.g. Full interior remodel, phase 1…" />
      </Field>

      <div className="sticky bottom-[var(--nav-offset)] z-10 pt-1 lg:static">
        <Button type="submit" size="xl" variant="primary" className="w-full" disabled={busy || tplLoading}>
          {busy ? <Loader2 className="size-5 animate-spin" /> : null}
          {busy ? coverStatus ?? "Creating…" : tpl && tplKeys.size ? `Create with ${tplKeys.size} item${tplKeys.size === 1 ? "" : "s"}` : "Create Project"}
        </Button>
      </div>

      {/* Hidden values for choices made in sheets */}
      <input type="hidden" name="mode" value={mode} />
      <input type="hidden" name="propertyChoice" value={propertyChoice} />
      <input type="hidden" name="customerChoice" value={customerChoice} />
      <input type="hidden" name="templateId" value={tpl && tplKeys.size ? tpl.id : ""} />
      <input type="hidden" name="templateItems" value={tpl ? JSON.stringify([...tplKeys]) : "[]"} />
      <input type="hidden" name="templateArea" value={tpl ? tplArea : ""} />

      {/* Start from template: pick trade → template → items */}
      {templates ? (
        <WideSheet open={sheet === "template"} onClose={() => setSheet(null)} wide title={browsing ? browsing.name : "Start from a template"}
          footer={browsing ? (
            <div className="flex gap-2">
              <Button type="button" variant="secondary" onClick={() => setBrowsing(null)}>Back</Button>
              <Button type="button" className="flex-1" disabled={!browsed.items || browseKeys.size === 0}
                onClick={() => { setTpl(browsing); setTplKeys(new Set(browseKeys)); setSheet(null); }}>
                Use {browseKeys.size} item{browseKeys.size === 1 ? "" : "s"}
              </Button>
            </div>
          ) : null}>
          {browsing ? (
            <div className="space-y-3">
              {browsing.description ? <p className="text-sm text-muted">{browsing.description}</p> : null}
              {browsed.items ? <TemplateItemPicker items={browsed.items} selected={browseKeys} onChange={setBrowseKeys} />
                : browsed.error ? <p role="alert" className="text-sm text-danger">{browsed.error}</p>
                : <p className="text-sm text-muted" aria-live="polite">Loading items…</p>}
              <p className="text-sm text-muted">Items start as drafts. Quantities are never pre-filled — you’ll be asked for each one.</p>
            </div>
          ) : (
            <TemplateLibrary templates={templates} recentIds={recentTemplateIds} compact
              onSelect={(t) => { setBrowsing(t); setBrowseKeys(new Set(t.id === tpl?.id ? tplKeys : [])); }} />
          )}
        </WideSheet>
      ) : null}

      {/* Project type */}
      <Sheet open={sheet === "type"} onClose={() => setSheet(null)} title="Project Type">
        <div className="space-y-2" role="radiogroup" aria-label="Project type">
          {PROJECT_MODES.map((m) => {
            const meta = PROJECT_TYPE_META[m];
            return (
              <ChoiceRow key={m} name="modeChoice" value={m} checked={mode === m} icon={meta.icon} title={meta.label} sub={meta.blurb}
                onChoose={() => { setMode(m); setSheet(null); }} />
            );
          })}
        </div>
      </Sheet>

      {/* Client */}
      <Sheet open={sheet === "client"} onClose={() => setSheet(null)} title="Client">
        <div className="space-y-2" role="radiogroup" aria-label="Client">
          <ChoiceRow name="clientChoice" value="" checked={customerChoice === ""} icon={User} title="No client" sub="You can add one later." onChoose={() => { setCustomerChoice(""); setSheet(null); }} />
          {customers.map((c) => (
            <ChoiceRow key={c.id} name="clientChoice" value={c.id} checked={customerChoice === c.id} icon={User} title={c.name} onChoose={() => { setCustomerChoice(c.id); setSheet(null); }} />
          ))}
          <ChoiceRow name="clientChoice" value="new" checked={customerChoice === "new"} icon={Plus} title="Add a new client" onChoose={() => setCustomerChoice("new")} />
          {customerChoice === "new" && (
            <div className="space-y-4 rounded-2xl border border-border bg-surface-2/50 p-4">
              <Field label="Client name" htmlFor="np-cname">
                <Input id="np-cname" name="customerName" value={newCustomerName} onChange={(e) => setNewCustomerName(e.target.value)} maxLength={160} autoComplete="name" />
              </Field>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Email" htmlFor="np-cemail"><Input id="np-cemail" name="customerEmail" type="email" inputMode="email" autoComplete="email" maxLength={200} /></Field>
                <Field label="Phone" htmlFor="np-cphone"><Input id="np-cphone" name="customerPhone" type="tel" inputMode="tel" autoComplete="tel" maxLength={60} /></Field>
              </div>
              <Button type="button" size="lg" className="w-full" disabled={!newCustomerName.trim()} onClick={() => setSheet(null)}>Done</Button>
            </div>
          )}
        </div>
      </Sheet>

      {/* Location */}
      <Sheet open={sheet === "location"} onClose={() => setSheet(null)} title="Location">
        <div className="space-y-2" role="radiogroup" aria-label="Property">
          <ChoiceRow name="locationChoice" value="" checked={propertyChoice === ""} icon={MapPin} title="No property" sub="You can attach one later." onChoose={() => { setPropertyChoice(""); setSheet(null); }} />
          {properties.map((p) => (
            <ChoiceRow key={p.id} name="locationChoice" value={p.id} checked={propertyChoice === p.id} icon={MapPin} title={p.name} sub={p.address && p.address !== p.name ? p.address : undefined}
              onChoose={() => {
                setPropertyChoice(p.id);
                if (p.customerId && !customerChoice) setCustomerChoice(p.customerId);
                setSheet(null);
              }} />
          ))}
          <ChoiceRow name="locationChoice" value="new" checked={propertyChoice === "new"} icon={Plus} title="Add a new property" onChoose={() => setPropertyChoice("new")} />
          {propertyChoice === "new" && (
            <div className="space-y-4 rounded-2xl border border-border bg-surface-2/50 p-4">
              <Field label="Street address" htmlFor="np-addr">
                <Input id="np-addr" name="propertyAddress" value={newProp.address} onChange={(e) => setNewProp((s) => ({ ...s, address: e.target.value }))} autoComplete="street-address" maxLength={200} placeholder="1234 Riverside Dr" />
              </Field>
              <div className="grid grid-cols-[1fr_5rem_6.5rem] gap-2">
                <Field label="City" htmlFor="np-city"><Input id="np-city" name="propertyCity" value={newProp.city} onChange={(e) => setNewProp((s) => ({ ...s, city: e.target.value }))} autoComplete="address-level2" maxLength={100} /></Field>
                <Field label="State" htmlFor="np-region"><Input id="np-region" name="propertyRegion" value={newProp.region} onChange={(e) => setNewProp((s) => ({ ...s, region: e.target.value }))} autoComplete="address-level1" maxLength={100} /></Field>
                <Field label="ZIP" htmlFor="np-zip"><Input id="np-zip" name="propertyPostal" value={newProp.postal} onChange={(e) => setNewProp((s) => ({ ...s, postal: e.target.value }))} autoComplete="postal-code" inputMode="numeric" maxLength={20} /></Field>
              </div>
              <Field label="Property name" htmlFor="np-pname" hint="Optional, e.g. “Oak Ridge Unit 4B”. Defaults to the address.">
                <Input id="np-pname" name="propertyName" value={newProp.name} onChange={(e) => setNewProp((s) => ({ ...s, name: e.target.value }))} maxLength={200} />
              </Field>
              <Button id="np-location-done" type="button" size="lg" className="w-full" disabled={!newProp.address.trim() && !newProp.name.trim()} onClick={() => setSheet(null)}>Done</Button>
            </div>
          )}
        </div>
      </Sheet>
    </form>
  );
}

function PickerRow({ id, label, icon: Icon, value, placeholder, onClick }: { id: string; label: string; icon: LucideIcon; value: string; placeholder?: string; onClick: () => void }) {
  return (
    <div className="space-y-1.5">
      <span id={`${id}-label`} className="block text-sm font-medium text-text">{label}</span>
      <button
        id={id}
        type="button"
        onClick={onClick}
        aria-labelledby={`${id}-label ${id}`}
        className="flex h-12 w-full items-center gap-3 rounded-xl border border-border bg-surface px-3.5 text-left text-[16px] shadow-card hover:border-border-strong focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/20 focus-visible:outline-none"
      >
        <Icon className="size-5 shrink-0 text-muted" />
        <span className={cn("min-w-0 flex-1 truncate", value ? "text-text" : "text-subtle")}>{value || placeholder}</span>
        <ChevronRight className="size-5 shrink-0 text-subtle" />
      </button>
    </div>
  );
}

function ChoiceRow({ name, value, checked, icon: Icon, title, sub, onChoose }: { name: string; value: string; checked: boolean; icon: LucideIcon; title: ReactNode; sub?: ReactNode; onChoose: () => void }) {
  return (
    <label
      className={cn(
        "flex min-h-14 cursor-pointer items-center gap-3 rounded-2xl border bg-surface px-3.5 py-3 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring",
        checked ? "border-brand ring-1 ring-brand" : "border-border hover:border-border-strong",
      )}
    >
      {/* Not named for submission: the chosen value goes into the form's hidden inputs. */}
      <input type="radio" name={`ui-${name}`} value={value} checked={checked} onChange={onChoose} onClick={() => checked && onChoose()} className="sr-only" />
      <span className={cn("flex size-10 shrink-0 items-center justify-center rounded-xl", checked ? "bg-brand-soft text-brand" : "bg-surface-2 text-muted")}>
        <Icon className="size-5" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[15px] font-semibold">{title}</span>
        {sub ? <span className="mt-0.5 block text-sm text-muted">{sub}</span> : null}
      </span>
      {checked ? <Check className="size-5 shrink-0 text-brand" /> : null}
    </label>
  );
}
