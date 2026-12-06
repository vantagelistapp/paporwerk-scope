"use client";
import { cn } from "@/components/ui/cn";

/** Cyan toggle switch (role="switch"), ≥44px touch target via the surrounding row. */
export function Switch({ checked, onChange, disabled, label, id }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; label: string; id?: string }) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border transition-colors disabled:cursor-not-allowed disabled:opacity-45",
        checked ? "border-transparent bg-brand shadow-glow" : "border-border-strong bg-surface-3",
      )}
    >
      <span className={cn("inline-block size-5.5 rounded-full bg-white shadow transition-transform", checked ? "translate-x-[1.375rem]" : "translate-x-[0.1875rem]")} />
    </button>
  );
}
