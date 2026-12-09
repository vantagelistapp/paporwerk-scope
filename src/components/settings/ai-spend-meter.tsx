import { Card, CardBody, CardHeader } from "@/components/ui";
import { cn } from "@/components/ui/cn";

const usd = (micros: number) => `$${(micros / 1_000_000).toFixed(2)}`;

/** Drafting runs + paid AI spend this month vs the org's effective cap. */
export function AiSpendMeter({ runs, aiRuns, spentMicros, capMicros }: { runs: number; aiRuns: number; spentMicros: number; capMicros: number }) {
  const pct = capMicros > 0 ? Math.min(100, Math.round((spentMicros / capMicros) * 100)) : 0;
  const tone = pct >= 100 ? "bg-danger" : pct >= 80 ? "bg-warning" : "bg-brand";
  return (
    <Card data-testid="ai-usage-meter">
      <CardHeader title="AI drafting this month" description="Spend is calculated from the provider's token prices and stops at your cap." />
      <CardBody className="space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <div>
            <div className="text-sm text-muted">Draft runs</div>
            <div className="tabular text-2xl font-semibold">{runs}</div>
            <div className="text-sm text-muted">{aiRuns} with AI</div>
          </div>
          <div>
            <div className="text-sm text-muted">AI spend</div>
            <div className="tabular text-2xl font-semibold">{usd(spentMicros)}</div>
            <div className="text-sm text-muted">{capMicros > 0 ? `of ${usd(capMicros)} cap` : "No AI allowance"}</div>
          </div>
        </div>
        <div className="h-2.5 overflow-hidden rounded-full bg-surface-3" role="meter" aria-valuemin={0} aria-valuemax={capMicros} aria-valuenow={spentMicros} aria-label="AI spend this month">
          <div className={cn("h-full rounded-full transition-[width]", tone)} style={{ width: `${pct}%` }} />
        </div>
        <p className="text-sm text-muted">{pct >= 100 ? "Cap reached — drafting continues with the free built-in engine until next month." : "Built-in (non-AI) drafting is always free."}</p>
      </CardBody>
    </Card>
  );
}
