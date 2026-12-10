"use client";
import { useActionState, useState } from "react";
import type { ActionResult } from "@/server/action";
import Link from "next/link";
import { Pencil } from "lucide-react";
import { Button, Field, FormError, Input, Select, Textarea } from "@/components/ui";
import { Sheet } from "./sheet";
import { updateProjectAction } from "@/app/app/projects/[id]/actions";
import { WebPurchaseOnly } from "@/components/shell/store-gate";

type Opt = { id: string; name: string };
export interface EditableProject {
  id: string; name: string; description: string | null; status: string; organizeBy: string; propertyId: string | null; customerId: string | null;
}

export function EditProjectButton({ project, properties, customers }: { project: EditableProject; properties: Opt[]; customers: Opt[] }) {
  const [open, setOpen] = useState(false);
  const [state, act, pending] = useActionState(async (prev: ActionResult<void> | null, fd: FormData) => {
    const r = await updateProjectAction(project.id, prev, fd);
    if (r.ok) setOpen(false);
    return r;
  }, null);
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}>
        <Pencil className="size-4" /> Edit project
      </Button>
      <Sheet open={open} onClose={() => setOpen(false)} title="Edit project">
        <form action={act} className="space-y-4" key={open ? "open" : "closed"}>
          <FormError message={state && !state.ok ? state.error : null} />
          {state && !state.ok && /limit/i.test(state.error) && (
            <WebPurchaseOnly><Link href="/app/more/plan" className="inline-block text-sm font-medium text-brand underline underline-offset-2">See plans and usage</Link></WebPurchaseOnly>
          )}
          <Field label="Project name" htmlFor="ep-name" error={state && !state.ok ? state.fieldErrors?.name : undefined}>
            <Input id="ep-name" name="name" defaultValue={project.name} required maxLength={200} />
          </Field>
          <Field label="Description" htmlFor="ep-desc" hint="Optional. Shown on documents as project notes.">
            <Textarea id="ep-desc" name="description" defaultValue={project.description ?? ""} maxLength={4000} />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Status" htmlFor="ep-status">
              <Select id="ep-status" name="status" defaultValue={project.status}>
                {project.status === "draft" && <option value="draft">Draft</option>}
                <option value="active">Active</option>
                <option value="completed">Completed</option>
                <option value="archived">Archived</option>
              </Select>
            </Field>
            <Field label="Organize scope by" htmlFor="ep-org">
              <Select id="ep-org" name="organizeBy" defaultValue={project.organizeBy}>
                <option value="area">Area / room</option>
                <option value="trade">Trade</option>
                <option value="sequence">Work sequence</option>
              </Select>
            </Field>
          </div>
          <Field label="Property" htmlFor="ep-prop">
            <Select id="ep-prop" name="propertyId" defaultValue={project.propertyId ?? ""}>
              <option value="">No property</option>
              {properties.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
          </Field>
          <Field label="Customer" htmlFor="ep-cust">
            <Select id="ep-cust" name="customerId" defaultValue={project.customerId ?? ""}>
              <option value="">No customer</option>
              {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </Field>
          <div className="flex gap-2 pt-1">
            <Button type="button" variant="secondary" size="lg" className="flex-1" onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" size="lg" className="flex-1" disabled={pending}>{pending ? "Saving…" : "Save changes"}</Button>
          </div>
        </form>
      </Sheet>
    </>
  );
}
