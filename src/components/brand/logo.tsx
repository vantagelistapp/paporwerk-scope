import { cn } from "@/components/ui/cn";
import { useId } from "react";

/** PAPORWERK Scope mark: slanted, cyan-gradient "P" (no background tile). */
export function LogoMark({ className }: { className?: string }) {
  const id = useId().replace(/:/g, "");
  return (
    <svg viewBox="0 0 40 40" className={cn("size-9", className)} aria-hidden>
      <defs>
        <linearGradient id={`pg-${id}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#7af0fb" />
          <stop offset="0.55" stopColor="#22d3e6" />
          <stop offset="1" stopColor="#0a8fa3" />
        </linearGradient>
      </defs>
      <path
        fill={`url(#pg-${id})`}
        fillRule="evenodd"
        d="M13.2 3h14.3c6.4 0 10.3 4.1 9.2 10-1.1 6-6.3 9.9-12.8 9.9h-6.3L15.2 37H5.4L13.2 3zm7 8.2-1.9 8.6h4.6c2.6 0 4.6-1.6 5.1-4.1.5-2.5-.9-4.5-3.6-4.5h-4.2z"
      />
      <path fill="#0b5f6c" opacity="0.55" d="M17.6 22.9h-3.2L11.5 37h3.7z" />
    </svg>
  );
}

export function Logo({ className, compact, size = "md" }: { className?: string; compact?: boolean; size?: "md" | "lg" | "xl" }) {
  const mark = size === "xl" ? "size-16" : size === "lg" ? "size-12" : "size-9";
  const top = size === "xl" ? "text-[13px]" : size === "lg" ? "text-[11px]" : "text-[9.5px]";
  const word = size === "xl" ? "text-[44px]" : size === "lg" ? "text-[30px]" : "text-[21px]";
  return (
    <span className={cn("inline-flex items-center gap-2", className)}>
      <LogoMark className={mark} />
      {!compact && (
        <span className="leading-none">
          <span className={cn("block font-semibold tracking-[0.2em] text-text/90", top)}>PAPORWERK</span>
          <span className={cn("block font-bold tracking-tight text-text", word)}>
            Scope<sup className="ml-0.5 align-super text-[0.35em] font-medium text-muted">™</sup>
          </span>
        </span>
      )}
    </span>
  );
}
