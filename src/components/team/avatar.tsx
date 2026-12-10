import { cn } from "@/components/ui/cn";

export const initials = (name: string) => name.trim().split(/\s+/).map((s) => s[0]).slice(0, 2).join("").toUpperCase() || "?";

/** Initials avatar (no photos are stored for people). */
export function Avatar({ name, size = "md", className }: { name: string; size?: "sm" | "md"; className?: string }) {
  return (
    <span
      title={name}
      aria-hidden
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-full bg-brand-soft font-semibold text-brand ring-2 ring-bg",
        size === "sm" ? "size-8 text-xs" : "size-10 text-sm",
        className,
      )}
    >
      {initials(name)}
    </span>
  );
}

/** Overlapping stack of avatars, "+N" after `max`. */
export function AvatarStack({ names, max = 4 }: { names: string[]; max?: number }) {
  const shown = names.slice(0, max);
  return (
    <span className="flex items-center -space-x-2">
      {shown.map((n, i) => <Avatar key={`${n}-${i}`} name={n} size="sm" />)}
      {names.length > max && (
        <span className="inline-flex size-8 items-center justify-center rounded-full bg-surface-2 text-xs font-semibold text-muted ring-2 ring-bg">+{names.length - max}</span>
      )}
    </span>
  );
}
