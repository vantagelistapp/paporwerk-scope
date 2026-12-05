import Link from "next/link";
import { ChevronRight, FileDiff } from "lucide-react";
import { Badge, Card, EmptyState } from "@/components/ui";
import { canEdit } from "@/server/context";
import { changeOrdersEnabled, listChangeOrders } from "@/server/services/change-orders";
import { orgCurrency } from "@/server/services/estimates";
import { planFor } from "@/lib/plans";
import { formatMoney } from "@/lib/calc/decimal";
import { NewChangeOrderButton } from "@/components/change-orders/new-change-order";
import { ChangeOrdersUpgradeCard } from "@/components/change-orders/upgrade-card";
import { CO_REASON_LABELS, CO_STATUS_META, coNumber } from "@/components/change-orders/labels";
import { loadProject } from "../_data";
import { createChangeOrderAction } from "./actions";

export const metadata = { title: "Change orders" };

export default async function ChangeOrdersPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { ctx } = await loadProject(id);
  const [list, currency] = await Promise.all([listChangeOrders(ctx, id), orgCurrency(ctx)]);
  const enabled = changeOrdersEnabled(ctx);
  const nextNumber = (list[0]?.changeOrder.number ?? 0) + 1;
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">Change orders</h2>
          <p className="text-sm text-muted">Added or removed work after the original scope, with reason, photos and optional pricing.</p>
        </div>
        {enabled && canEdit(ctx) ? <NewChangeOrderButton action={createChangeOrderAction.bind(null, id)} nextNumber={nextNumber} /> : null}
      </div>
      {!enabled ? <ChangeOrdersUpgradeCard planName={planFor(ctx.plan).name} /> : null}
      {list.length === 0 ? (
        enabled ? (
          <EmptyState icon={<FileDiff />} title="No change orders yet" body="When the work changes — a hidden condition, a customer request, a code requirement — record it here so the change is documented and acknowledged before it's done." />
        ) : null
      ) : (
        <Card className="divide-y divide-border overflow-hidden">
          {list.map(({ changeOrder: co, lineCount, total, hasUnpriced }) => {
            const st = CO_STATUS_META[co.status] ?? CO_STATUS_META.draft;
            return (
              <Link key={co.id} href={`/app/projects/${id}/change-orders/${co.id}`} className="flex min-h-16 items-center gap-3 px-4 py-3 hover:bg-surface-2 sm:px-5">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs text-muted">{coNumber(co.number)}</span>
                    <Badge tone={st.tone}>{st.label}</Badge>
                  </div>
                  <p className="mt-0.5 truncate text-[15px] font-medium">{co.title}</p>
                  <p className="truncate text-xs text-muted">
                    {co.reason ? CO_REASON_LABELS[co.reason] ?? co.reason : "No reason set"} · {lineCount} line{lineCount === 1 ? "" : "s"}
                    {co.scheduleImpactDays ? ` · ${co.scheduleImpactDays > 0 ? "+" : ""}${co.scheduleImpactDays} day${Math.abs(co.scheduleImpactDays) === 1 ? "" : "s"}` : ""}
                  </p>
                </div>
                <div className="text-right">
                  <div className="tabular text-[15px] font-semibold">{formatMoney(total, currency)}</div>
                  {hasUnpriced ? <div className="text-xs text-subtle">some lines unpriced</div> : null}
                </div>
                <ChevronRight className="size-5 shrink-0 text-subtle" />
              </Link>
            );
          })}
        </Card>
      )}
    </div>
  );
}
