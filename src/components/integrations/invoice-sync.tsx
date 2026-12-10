import { AlertTriangle, BookOpenCheck, CheckCircle2, Clock, XCircle } from "lucide-react";
import Link from "next/link";
import { cn } from "@/components/ui/cn";
import type { ActionResult } from "@/server/action";
import { RetrySyncButton } from "./controls";

export type InvoiceSyncView = { state: "synced" | "warning" | "failed" | "pending" | "not_synced" | "draft"; when: string | null; error: string | null; canRetry: boolean; sandbox: boolean };

const META: Record<InvoiceSyncView["state"], { label: string; icon: typeof CheckCircle2; tone: string }> = {
  synced: { label: "Synced to QuickBooks", icon: CheckCircle2, tone: "text-success" },
  warning: { label: "Synced to QuickBooks — check the total", icon: AlertTriangle, tone: "text-warning" },
  failed: { label: "Sync failed — retry", icon: XCircle, tone: "text-danger" },
  pending: { label: "Syncing to QuickBooks…", icon: Clock, tone: "text-info" },
  not_synced: { label: "Not in QuickBooks yet", icon: BookOpenCheck, tone: "text-muted" },
  draft: { label: "Syncs to QuickBooks when sent", icon: BookOpenCheck, tone: "text-muted" },
};

/** QuickBooks status of one invoice (invoice page aside). */
export function InvoiceSyncCard({ invoiceId, v, retry }: { invoiceId: string; v: InvoiceSyncView; retry: (id: string) => Promise<ActionResult<null>> }) {
  const m = META[v.state];
  const Icon = m.icon;
  return (
    <section className="rounded-2xl border border-border bg-surface p-4" data-testid="qbo-invoice-sync" data-state={v.state}>
      <div className="flex items-start gap-3">
        <Icon className={cn("mt-0.5 size-5 shrink-0", m.tone)} />
        <div className="min-w-0 flex-1">
          <p className={cn("text-[15px] font-semibold", v.state === "failed" ? "text-danger" : "")}>{m.label}</p>
          <p className="text-xs text-muted">
            {v.when ? `${v.state === "pending" ? "Next try" : v.state === "failed" ? "Last tried" : "Last synced"} ${v.when}` : null}
            {v.when && v.sandbox ? " · " : null}
            {v.sandbox ? "Sandbox company" : null}
          </p>
          {v.error ? <p className="mt-1.5 text-sm break-words text-muted">{v.error}</p> : null}
        </div>
      </div>
      {(v.state === "failed" || v.state === "not_synced" || v.state === "warning") && v.canRetry ? (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <RetrySyncButton invoiceId={invoiceId} action={retry} label={v.state === "failed" ? "Retry sync" : v.state === "warning" ? "Sync again" : "Sync now"} />
          <Link href="/app/more/integrations" className="text-sm text-muted underline-offset-2 hover:underline">Integration settings</Link>
        </div>
      ) : null}
    </section>
  );
}
