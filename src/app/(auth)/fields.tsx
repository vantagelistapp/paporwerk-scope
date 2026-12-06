"use client";
import { useState, type ComponentProps, type ReactNode } from "react";
import { Eye, EyeOff, Lock } from "lucide-react";
import { Input, cn } from "@/components/ui";

/** Input with an outline icon inside on the left (mockup style). Label is visually hidden unless `showLabel`. */
export function IconInput({ icon, label, showLabel, error, hint, className, ...p }: ComponentProps<"input"> & { icon: ReactNode; label: string; showLabel?: boolean; error?: string; hint?: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={p.id} className={cn("block text-sm font-medium text-text", !showLabel && "sr-only")}>{label}</label>
      <div className="relative">
        <span className="pointer-events-none absolute inset-y-0 left-3.5 flex items-center text-muted [&>svg]:size-5" aria-hidden>{icon}</span>
        <Input placeholder={showLabel ? undefined : label} aria-invalid={error ? true : undefined} className={cn("pl-11", className)} {...p} />
      </div>
      {error ? <p className="text-sm text-danger">{error}</p> : hint ? <p className="text-sm text-muted">{hint}</p> : null}
    </div>
  );
}

/** Password field with lock icon and a show/hide toggle. */
export function PasswordInput({ label = "Password", showLabel, error, hint, ...p }: Omit<ComponentProps<"input">, "type"> & { label?: string; showLabel?: boolean; error?: string; hint?: ReactNode }) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="space-y-1.5">
      <label htmlFor={p.id} className={cn("block text-sm font-medium text-text", !showLabel && "sr-only")}>{label}</label>
      <div className="relative">
        <span className="pointer-events-none absolute inset-y-0 left-3.5 flex items-center text-muted" aria-hidden><Lock className="size-5" /></span>
        <Input type={visible ? "text" : "password"} placeholder={showLabel ? undefined : label} aria-invalid={error ? true : undefined} className="pl-11 pr-12" {...p} />
        <button
          type="button"
          onClick={() => setVisible((v) => !v)}
          aria-label={visible ? "Hide password" : "Show password"}
          aria-pressed={visible}
          className="absolute inset-y-0 right-0 flex w-12 items-center justify-center rounded-r-xl text-muted hover:text-text"
        >
          {visible ? <Eye className="size-5" /> : <EyeOff className="size-5" />}
        </button>
      </div>
      {error ? <p className="text-sm text-danger">{error}</p> : hint ? <p className="text-sm text-muted">{hint}</p> : null}
    </div>
  );
}
