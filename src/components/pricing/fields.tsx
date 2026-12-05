"use client";
import { useId, type ReactNode } from "react";
import { Check, CircleAlert, Loader2 } from "lucide-react";
import { cn } from "@/components/ui/cn";
import { checkDecimal, type DecimalRule } from "@/lib/calc/validate";

const box =
  "flex h-11 w-full items-center rounded-xl border bg-surface shadow-card focus-within:ring-2 focus-within:ring-ring/20 has-[:disabled]:opacity-60";

/** Text input for decimal values with inline validation; keeps the user's typing verbatim. */
export function DecimalInput({
  label, value, onChange, rule, prefix, suffix, placeholder, disabled, className, hint,
}: {
  label: ReactNode; value: string; onChange: (v: string) => void; rule: DecimalRule; prefix?: string; suffix?: string;
  placeholder?: string; disabled?: boolean; className?: string; hint?: ReactNode;
}) {
  const id = useId();
  const err = checkDecimal(value, rule);
  return (
    <div className={cn("min-w-0 space-y-1", className)}>
      <label htmlFor={id} className="block truncate text-xs font-medium text-muted">{label}</label>
      <div className={cn(box, err ? "border-danger" : "border-border focus-within:border-ring")}>
        {prefix ? <span className="pl-3 text-[15px] text-subtle">{prefix}</span> : null}
        <input
          id={id}
          inputMode="decimal"
          autoComplete="off"
          value={value}
          placeholder={placeholder}
          disabled={disabled}
          aria-invalid={!!err}
          onChange={(e) => onChange(e.target.value)}
          className="tabular h-full w-full min-w-0 bg-transparent px-3 text-[16px] text-text placeholder:text-subtle focus:outline-none"
        />
        {suffix ? <span className="pr-3 text-[15px] whitespace-nowrap text-subtle">{suffix}</span> : null}
      </div>
      {err ? <p className="text-xs text-danger">{err}</p> : hint ? <p className="text-xs text-subtle">{hint}</p> : null}
    </div>
  );
}

/** Accessible on/off switch with a 44px touch target. */
export function Switch({ checked, onChange, label, disabled, className }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode; disabled?: boolean; className?: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn("inline-flex min-h-11 items-center gap-2.5 rounded-xl px-1 text-sm font-medium text-text disabled:opacity-50", className)}
    >
      <span className={cn("relative inline-flex h-6 w-10 shrink-0 rounded-full transition-colors", checked ? "bg-brand" : "bg-surface-3")}>
        <span className={cn("absolute top-0.5 size-5 rounded-full bg-surface shadow-card transition-transform", checked ? "translate-x-[18px]" : "translate-x-0.5")} />
      </span>
      {label}
    </button>
  );
}

/** Segmented control (radio group). */
export function Segmented<T extends string>({ value, onChange, options, label, disabled, size = "md" }: { value: T; onChange: (v: T) => void; options: { value: T; label: ReactNode }[]; label: string; disabled?: boolean; size?: "sm" | "md" }) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex w-full rounded-xl border border-border bg-surface-2 p-1">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          disabled={disabled}
          onClick={() => onChange(o.value)}
          className={cn(
            "flex-1 rounded-lg px-2 text-sm font-medium transition-colors disabled:opacity-50",
            size === "md" ? "min-h-10" : "min-h-9",
            value === o.value ? "bg-surface text-text shadow-card" : "text-muted hover:text-text",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export type SaveState = "idle" | "saving" | "saved" | "error";
export function SaveIndicator({ state, error, onRetry }: { state: SaveState; error?: string | null; onRetry?: () => void }) {
  if (state === "idle") return <span className="text-xs text-subtle">Changes save automatically</span>;
  if (state === "saving")
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-muted" aria-live="polite">
        <Loader2 className="size-3.5 animate-spin" /> Saving…
      </span>
    );
  if (state === "saved")
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-success" aria-live="polite">
        <Check className="size-3.5" /> Saved
      </span>
    );
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-danger" role="alert">
      <CircleAlert className="size-3.5" /> {error ?? "Not saved"}
      {onRetry ? (
        <button type="button" onClick={onRetry} className="ml-1 font-medium underline underline-offset-2">Retry</button>
      ) : null}
    </span>
  );
}
