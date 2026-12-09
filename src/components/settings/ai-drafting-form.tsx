"use client";
import { useActionState, useState } from "react";
import { Check } from "lucide-react";
import { Badge, Button, Card, CardBody, CardHeader, Field, Input } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { updateAiSettingsAction } from "@/app/app/more/ai/actions";

export function AiDraftingForm({ canEdit, enabled, capUsd, maxCapUsd, planCapUsd, notice, mode }: {
  canEdit: boolean; enabled: boolean; capUsd: string; maxCapUsd: string; planCapUsd: string; notice: string; mode: "ai" | "rules";
}) {
  const [state, act, pending] = useActionState(updateAiSettingsAction, null);
  const [on, setOn] = useState(enabled);
  return (
    <form action={act}>
      <fieldset disabled={!canEdit}>
        <Card>
          <CardHeader
            title="AI drafting"
            description={<span className="flex flex-wrap items-center gap-2"><Badge tone={mode === "ai" ? "brand" : "neutral"}>{mode === "ai" ? "AI on" : "Built-in"}</Badge>{notice}</span>}
          />
          <CardBody className="space-y-5">
            <div role="radiogroup" aria-label="AI drafting" className="grid grid-cols-2 gap-1 rounded-xl border border-border bg-surface-2 p-1" data-testid="ai-toggle">
              {([false, true] as const).map((v) => (
                <label key={String(v)} className={cn("flex min-h-11 cursor-pointer items-center justify-center rounded-lg text-[15px] font-medium", on === v ? "bg-surface text-text shadow-card" : "text-muted")}>
                  <input type="radio" className="sr-only" name="enabledChoice" checked={on === v} onChange={() => setOn(v)} />
                  {v ? "On" : "Off"}
                </label>
              ))}
            </div>
            {on && <input type="hidden" name="enabled" value="on" />}
            <p className="text-sm text-muted">
              {on
                ? "“Draft scope with AI” sends your notes, transcripts and photo text to the AI provider (customer contact details are removed first). You see an estimated cost before each run, and every suggestion needs your approval."
                : "Drafting uses the free built-in engine. Nothing is sent to an AI provider."}
            </p>
            {planCapUsd === "0.00" ? (
              <p className="rounded-xl border border-border bg-surface-2 px-4 py-3 text-sm text-muted">Your plan has no AI spending allowance, so drafting always uses the built-in engine. Solo and higher plans include one.</p>
            ) : (
            <Field
              label="Monthly AI spending cap (USD)"
              htmlFor="ai-cap"
              error={state && !state.ok ? (state.fieldErrors?.monthlyCapUsd ?? state.error) : undefined}
              hint={
                maxCapUsd === "0.00"
                  ? `Your plan allows up to $${planCapUsd}/month. A custom cap can be set once paid AI is enabled on this installation; until then the plan allowance applies.`
                  : `Leave blank to use your plan's allowance ($${planCapUsd}). Maximum $${maxCapUsd}. When the cap is reached, drafting falls back to the built-in engine.`
              }
            >
              <div className="relative">
                <span className="pointer-events-none absolute inset-y-0 left-4 flex items-center text-muted">$</span>
                <Input id="ai-cap" name="monthlyCapUsd" inputMode="decimal" defaultValue={capUsd} placeholder={planCapUsd} className="tabular pl-8" maxLength={12} readOnly={maxCapUsd === "0.00"} />
              </div>
            </Field>
            )}
            {state?.ok && <p role="status" className="flex items-center gap-2 text-sm text-success"><Check className="size-4" /> Saved</p>}
            {canEdit && <Button type="submit" disabled={pending} className="w-full sm:w-auto">Save AI settings</Button>}
          </CardBody>
        </Card>
      </fieldset>
    </form>
  );
}
