import { AlertTriangle, CheckCircle2, Clock, MinusCircle, XCircle } from "lucide-react";
import { cn } from "@/components/ui/cn";

export interface SyncLogRow {
  id: string;
  entityType: string;
  entityLabel: string | null;
  action: string | null;
  status: string;
  attempt: number;
  error: string | null;
  when: string;
  next: string | null;
}

const STATUS: Record<string, { label: string; icon: typeof CheckCircle2; tone: string }> = {
  success: { label: "Synced", icon: CheckCircle2, tone: "text-success" },
  warning: { label: "Synced with a note", icon: AlertTriangle, tone: "text-warning" },
  skipped: { label: "No change needed", icon: MinusCircle, tone: "text-muted" },
  pending: { label: "Syncing", icon: Clock, tone: "text-info" },
  retrying: { label: "Will retry", icon: Clock, tone: "text-warning" },
  failed: { label: "Failed", icon: XCircle, tone: "text-danger" },
};

const ACTION: Record<string, string> = { create: "added", update: "updated", void: "voided", delete: "removed", match: "matched", backfill: "checked", refresh: "refreshed" };
const ENTITY: Record<string, string> = { invoice: "Invoice", payment: "Payment", customer: "Customer", event: "Event", calendar: "Calendar", connection: "Connection" };

/** Recent sync attempts (newest first). */
export function SyncLogList({ rows, empty }: { rows: SyncLogRow[]; empty: string }) {
  if (!rows.length) return <p className="rounded-xl bg-surface-2 px-3.5 py-3 text-sm text-muted">{empty}</p>;
  return (
    <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border" data-testid="sync-log">
      {rows.map((r) => {
        const st = STATUS[r.status] ?? STATUS.pending;
        const Icon = st.icon;
        const what = `${r.entityLabel ?? ENTITY[r.entityType] ?? r.entityType}${r.action && ACTION[r.action] && r.status !== "skipped" && r.status !== "failed" && r.status !== "retrying" ? ` ${ACTION[r.action]}` : ""}`;
        return (
          <li key={r.id} className="flex gap-3 bg-surface px-3.5 py-3" data-status={r.status}>
            <Icon className={cn("mt-0.5 size-4 shrink-0", st.tone)} aria-hidden />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                <span className="min-w-0 truncate text-sm font-medium">{what}</span>
                <span className="shrink-0 text-xs text-muted tabular">{r.when}</span>
              </div>
              <p className={cn("text-xs", st.tone)}>
                {st.label}
                {r.attempt > 1 ? ` · attempt ${r.attempt}` : ""}
                {r.status === "retrying" && r.next ? ` · next try ${r.next}` : ""}
              </p>
              {r.error ? <p className="mt-1 text-xs break-words text-muted">{r.error}</p> : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
