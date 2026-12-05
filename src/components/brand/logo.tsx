import { cn } from "@/components/ui/cn";
/** Wordmark: simple geometric mark (scope reticle) + type. No decorative artwork. */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={cn("size-8", className)} aria-hidden>
      <rect width="32" height="32" rx="8" className="fill-brand" />
      <path d="M9 11V9h2M21 9h2v2M23 21v2h-2M11 23H9v-2" fill="none" className="stroke-brand-fg" strokeWidth="2" strokeLinecap="round" />
      <path d="M12 14.5h8M12 18h5" className="stroke-brand-fg" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}
export function Logo({ className, compact }: { className?: string; compact?: boolean }) {
  return (
    <span className={cn("inline-flex items-center gap-2.5", className)}>
      <LogoMark />
      {!compact && (
        <span className="leading-none">
          <span className="block text-[10px] font-semibold tracking-[0.18em] text-muted">PAPORWERK</span>
          <span className="block text-[17px] font-semibold tracking-tight text-text">Scope</span>
        </span>
      )}
    </span>
  );
}
