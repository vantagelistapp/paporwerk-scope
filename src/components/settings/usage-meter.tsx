import { cn } from "@/components/ui/cn";

/** Monthly processing usage (transcription / extraction / photo description runs) vs plan quota. */
export function UsageMeter({ used, limit, planName }: { used: number; limit: number; planName: string }) {
  const pct = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 100;
  const tone = pct >= 100 ? "bg-danger" : pct >= 80 ? "bg-warning" : "bg-brand";
  const resets = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + 1, 1)).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3">
        <span className="tabular text-2xl font-semibold">{used.toLocaleString("en-US")}<span className="text-base font-normal text-muted"> / {limit.toLocaleString("en-US")} runs</span></span>
        <span className="text-sm text-muted">{pct}%</span>
      </div>
      <div className="mt-2 h-2.5 overflow-hidden rounded-full bg-surface-3" role="meter" aria-valuemin={0} aria-valuemax={limit} aria-valuenow={used} aria-label="Processing runs used this month">
        <div className={cn("h-full rounded-full transition-[width]", tone)} style={{ width: `${pct}%` }} />
      </div>
      <p className="mt-2 text-sm text-muted">
        {pct >= 100 ? "Limit reached — voice and photo capture still work; processing resumes " : `${planName} plan · resets `}{resets}.
      </p>
    </div>
  );
}
