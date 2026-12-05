import { cn } from "./cn";
import type { ComponentProps, ReactNode } from "react";

/** Full width unless the caller sets its own width (avoids conflicting w-* utilities). */
const width = (c?: string) => (c && /(^|\s)(\w+:)?(w-|flex-1|basis-)/.test(c) ? "" : "w-full");

const field =
  "rounded-xl border border-border bg-surface px-3.5 text-[16px] text-text placeholder:text-subtle shadow-card focus:border-ring focus:outline-none focus:ring-2 focus:ring-ring/20 disabled:opacity-60";

export function Input({ className, ...p }: ComponentProps<"input">) {
  return <input className={cn(field, width(className), "h-12", className)} {...p} />;
}
export function Textarea({ className, ...p }: ComponentProps<"textarea">) {
  return <textarea className={cn(field, width(className), "min-h-24 py-3 leading-relaxed", className)} {...p} />;
}
export function Select({ className, children, ...p }: ComponentProps<"select">) {
  return (
    <select className={cn(field, width(className), "h-12 appearance-none bg-[length:16px] bg-[right_12px_center] bg-no-repeat pr-9", className)} {...p}
      style={{ backgroundImage: "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%238a8f96' stroke-width='2'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E\")" }}>
      {children}
    </select>
  );
}
export function Label({ className, ...p }: ComponentProps<"label">) {
  return <label className={cn("block text-sm font-medium text-text", className)} {...p} />;
}
export function Field({ label, hint, error, children, className, htmlFor }: { label: ReactNode; hint?: ReactNode; error?: ReactNode; children: ReactNode; className?: string; htmlFor?: string }) {
  return (
    <div className={cn("space-y-1.5", className)}>
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
      {error ? <p className="text-sm text-danger">{error}</p> : hint ? <p className="text-sm text-muted">{hint}</p> : null}
    </div>
  );
}
export function FormError({ message }: { message?: string | null }) {
  if (!message) return null;
  return <div role="alert" className="rounded-xl border border-danger/30 bg-danger-soft px-4 py-3 text-sm text-danger">{message}</div>;
}
