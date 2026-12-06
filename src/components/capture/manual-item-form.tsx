"use client";

import { useActionState, useEffect, useState } from "react";
import { Loader2, Plus } from "lucide-react";
import { Button, Field, FormError, Input, Select, Textarea } from "@/components/ui";
import { PRIORITIES, TRADES, TRADE_LABELS, UNITS, UNIT_LABELS } from "@/lib/contracts/domain";
import { createCaptureItemAction } from "@/app/app/projects/[id]/capture/item/actions";
import type { AreaOpt } from "./capture-kit";

const PRIORITY_LABEL: Record<(typeof PRIORITIES)[number], string> = { low: "Low", normal: "Normal", high: "High", urgent: "Urgent" };

/** Add Item Manually: the essentials up front, details and specifications below. Opens the item when saved. */
export function ManualItemForm({ projectId, areas }: { projectId: string; areas: AreaOpt[] }) {
  const [state, act, pending] = useActionState(createCaptureItemAction.bind(null, projectId), null);
  const [areaId, setAreaId] = useState("");
  useEffect(() => {
    // Default to the area chosen on the capture hub (stored on this device).
    try {
      const saved = localStorage.getItem(`scope:capture:area:${projectId}`);
      // eslint-disable-next-line react-hooks/set-state-in-effect
      if (saved && areas.some((a) => a.id === saved)) setAreaId(saved);
    } catch {
      /* ignore */
    }
  }, [projectId, areas]);
  const err = state && !state.ok ? state : null;

  return (
    <form action={act} className="space-y-5">
      <FormError message={err?.error} />
      <Field label="What needs to be done" htmlFor="mi-action" error={err?.fieldErrors?.proposedAction}>
        <Input id="mi-action" name="proposedAction" required maxLength={1000} autoFocus placeholder="e.g. Replace drywall" />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Trade" htmlFor="mi-trade">
          <Select id="mi-trade" name="trade" defaultValue="general">
            {TRADES.map((t) => (
              <option key={t} value={t}>
                {TRADE_LABELS[t]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Location" htmlFor="mi-area">
          <Select id="mi-area" name="areaId" value={areaId} onChange={(e) => setAreaId(e.target.value)}>
            <option value="">No specific area</option>
            {areas.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <div className="grid grid-cols-[1fr_7rem] gap-3">
        <Field label="Quantity" htmlFor="mi-qty" error={err?.fieldErrors?.quantity}>
          <Input id="mi-qty" name="quantity" inputMode="decimal" autoComplete="off" placeholder="e.g. 32" />
        </Field>
        <Field label="Unit" htmlFor="mi-unit">
          <Select id="mi-unit" name="unit" defaultValue="">
            <option value="">—</option>
            {UNITS.map((u) => (
              <option key={u} value={u}>
                {UNIT_LABELS[u].short.toLowerCase()}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <Field label="Priority" htmlFor="mi-priority">
        <Select id="mi-priority" name="priority" defaultValue="normal">
          {PRIORITIES.map((p) => (
            <option key={p} value={p}>
              {PRIORITY_LABEL[p]}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Existing condition (optional)" htmlFor="mi-cond">
        <Textarea id="mi-cond" name="existingCondition" rows={2} maxLength={4000} placeholder="What you observed" />
      </Field>
      <Field label="Specifications (optional)" htmlFor="mi-spec">
        <Textarea id="mi-spec" name="materialSpec" rows={2} maxLength={4000} placeholder="e.g. 1/2&quot; drywall, level 4 finish, match existing texture" />
      </Field>
      <Field label="Notes (optional)" htmlFor="mi-notes">
        <Textarea id="mi-notes" name="notes" rows={2} maxLength={4000} />
      </Field>
      <div className="sticky bottom-[var(--nav-offset)] z-10 pt-1 lg:static">
        <Button type="submit" size="xl" className="w-full" disabled={pending}>
          {pending ? <Loader2 className="size-5 animate-spin" /> : <Plus className="size-5" />}
          {pending ? "Adding…" : "Add Item"}
        </Button>
      </div>
    </form>
  );
}
