import Link from "next/link";
import { BadgeCheck, CalendarClock, ChevronRight, FileSignature, Hourglass, Landmark } from "lucide-react";
import { Badge, Card } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { formatMoney } from "@/lib/calc/decimal";
import { signedMoney, type ContractSummary } from "@/lib/calc/contract";

export interface ContractBaselineView {
  revisionCode: string | null;
  source: string;
  documentId: string | null;
  pricedCount: number;
  itemCount: number;
  signedAt: Date | null;
  createdAt: Date;
}

const sm = (v: string, c: string) => signedMoney(v, (x) => formatMoney(x, c));
const day = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

/** Project-level contract summary: original + approved COs (±) = revised; pending shown separately. */
export function ContractSummaryCard({ baseline, summary: s, currency, documentsHref }: { baseline: ContractBaselineView | null; summary: ContractSummary; currency: string; documentsHref: string }) {
  if (!baseline) {
    return (
      <Card className="p-4 sm:p-5">
        <div className="flex items-start gap-3">
          <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-surface-2 text-muted"><Landmark className="size-5" /></span>
          <div className="min-w-0 flex-1">
            <h2 className="text-base font-semibold">No approved contract yet</h2>
            <p className="mt-0.5 text-sm text-muted">Approve (or get the client to sign) the Scope of Work and its items and prices become the original contract. Change orders are then priced against it.</p>
            <Link href={documentsHref} className="mt-2 inline-flex min-h-11 items-center gap-1 text-sm font-medium text-brand">Go to documents <ChevronRight className="size-4" /></Link>
          </div>
        </div>
        {s.approvedCount + s.pendingCount > 0 ? (
          <div className="mt-3 grid grid-cols-2 gap-2 border-t border-border pt-3 text-sm">
            <div><p className="text-xs text-muted">Approved changes</p><p className="tabular font-semibold">{sm(s.approvedNet, currency)}</p></div>
            <div><p className="text-xs text-muted">Pending</p><p className="tabular font-semibold">{sm(s.pending, currency)}</p></div>
          </div>
        ) : null}
      </Card>
    );
  }
  const unpriced = baseline.itemCount - baseline.pricedCount;
  return (
    <Card className="overflow-hidden">
      <div className="space-y-1 bg-brand-soft/40 px-4 pt-4 pb-3 sm:px-5">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-sm font-semibold tracking-wide text-muted uppercase">Contract summary</h2>
          {baseline.source === "signed" ? (
            <Badge tone="success"><FileSignature className="size-3" /> Client signed</Badge>
          ) : (
            <Badge tone="info"><BadgeCheck className="size-3" /> Approved</Badge>
          )}
        </div>
        <p className="text-xs text-muted">Revised contract total</p>
        <p className="tabular text-3xl font-bold tracking-tight" data-testid="revised-total">{formatMoney(s.revised, currency)}</p>
      </div>
      <div className="divide-y divide-border text-[15px]">
        <Row label="Original contract" sub={`${baseline.revisionCode ?? "Scope of Work"} · ${day(baseline.signedAt ?? baseline.createdAt)}`} value={formatMoney(s.original, currency)} href={baseline.documentId ? `/app/documents/${baseline.documentId}` : undefined} />
        <Row
          label={`Approved change orders (${s.approvedCount})`}
          sub={s.approvedCount ? `${sm(s.approvedAdds, currency)} added · ${sm(s.approvedCredits, currency)} credited` : "None yet"}
          value={sm(s.approvedNet, currency)}
          tone={s.approvedNet.startsWith("-") ? "danger" : s.approvedNet === "0.00" ? undefined : "success"}
        />
        <Row label="Revised contract" value={formatMoney(s.revised, currency)} strong />
        <Row
          icon={<Hourglass className="size-4 text-info" />}
          label={`Pending change orders (${s.pendingCount})`}
          sub={s.pendingCount ? `If approved: ${formatMoney(s.revisedWithPending, currency)}` : "Sent change orders awaiting the client"}
          value={sm(s.pending, currency)}
          muted
        />
      </div>
      {s.approvedScheduleDays || s.pendingScheduleDays || unpriced > 0 ? (
        <div className="space-y-1 border-t border-border px-4 py-3 text-xs text-muted sm:px-5">
          {s.approvedScheduleDays || s.pendingScheduleDays ? (
            <p className="flex items-center gap-1.5"><CalendarClock className="size-3.5" /> Schedule: {fmtDays(s.approvedScheduleDays)} approved{s.pendingScheduleDays ? `, ${fmtDays(s.pendingScheduleDays)} pending` : ""}</p>
          ) : null}
          {unpriced > 0 ? <p className="text-warning">{unpriced} of {baseline.itemCount} contract item{baseline.itemCount === 1 ? " is" : "s are"} unpriced — the original contract only includes priced items.</p> : null}
        </div>
      ) : null}
    </Card>
  );
}

const fmtDays = (n: number) => `${n > 0 ? "+" : ""}${n} day${Math.abs(n) === 1 ? "" : "s"}`;

function Row({ label, sub, value, strong, muted, tone, href, icon }: { label: string; sub?: string; value: string; strong?: boolean; muted?: boolean; tone?: "success" | "danger"; href?: string; icon?: React.ReactNode }) {
  const inner = (
    <>
      <div className="min-w-0 flex-1">
        <p className={cn("flex items-center gap-1.5", strong ? "font-semibold" : muted ? "text-muted" : "")}>{icon}{label}</p>
        {sub ? <p className="truncate text-xs text-muted">{sub}</p> : null}
      </div>
      <p className={cn("tabular text-right", strong ? "text-lg font-bold" : "font-semibold", muted && "text-muted", tone === "success" && "text-success", tone === "danger" && "text-danger")}>{value}</p>
    </>
  );
  const cls = "flex min-h-14 items-center gap-3 px-4 py-2.5 sm:px-5";
  return href ? <Link href={href} className={cn(cls, "hover:bg-surface-2")}>{inner}</Link> : <div className={cls}>{inner}</div>;
}
