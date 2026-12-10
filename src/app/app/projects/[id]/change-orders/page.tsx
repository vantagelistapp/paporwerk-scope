import { requirePermission } from "@/server/auth/session";
import Link from "next/link";
import { ChevronRight, Download, FileDiff, Lock } from "lucide-react";
import { Badge, Card, EmptyState } from "@/components/ui";
import { canEdit } from "@/server/context";
import { changeOrdersEnabled, listChangeOrders } from "@/server/services/change-orders";
import { getContractSummary } from "@/server/services/contract";
import { planFor } from "@/lib/plans";
import { formatMoney } from "@/lib/calc/decimal";
import { signedMoney } from "@/lib/calc/contract";
import { cn } from "@/components/ui/cn";
import { NewChangeOrderButton } from "@/components/change-orders/new-change-order";
import { ChangeOrdersUpgradeCard } from "@/components/change-orders/upgrade-card";
import { ContractSummaryCard } from "@/components/change-orders/contract-summary";
import { CO_APPROVAL_LABELS, CO_REASON_LABELS, CO_STATUS_META, coNumber } from "@/components/change-orders/labels";
import { loadProject } from "../_data";
import { createChangeOrderAction } from "./actions";

export const metadata = { title: "Change orders" };

export default async function ChangeOrdersPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await requirePermission("changeOrders.view");
  const { ctx } = await loadProject(id);
  const list = await listChangeOrders(ctx, id);
  const contract = await getContractSummary(ctx, id, list.map((x) => ({ status: x.changeOrder.status, total: x.total, scheduleImpactDays: x.changeOrder.scheduleImpactDays })));
  const currency = contract.currency;
  const enabled = changeOrdersEnabled(ctx);
  const nextNumber = (list[0]?.changeOrder.number ?? 0) + 1;
  return (
    <div className="mx-auto max-w-3xl space-y-5">
      {!enabled ? <ChangeOrdersUpgradeCard planName={planFor(ctx.plan).name} /> : null}
      <ContractSummaryCard baseline={contract.baseline} summary={contract.summary} currency={currency} documentsHref={`/app/projects/${id}/documents`} />

      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold tracking-wide text-muted uppercase">Change order log ({list.length})</h2>
          {list.length ? (
            <a href={`/api/export/project/${id}/change-orders`} className="inline-flex min-h-11 items-center gap-1.5 rounded-xl px-2 text-sm font-medium text-brand" download>
              <Download className="size-4" /> Export CSV
            </a>
          ) : null}
        </div>
        {list.length === 0 ? (
          enabled ? (
            <EmptyState icon={<FileDiff />} title="No change orders yet" body="When the work changes — a hidden condition, a customer request, a code requirement — record it here with the price change, and get it signed before the work is done." />
          ) : null
        ) : (
          <Card className="divide-y divide-border overflow-hidden">
            {list.map(({ changeOrder: co, lineCount, total, hasUnpriced, locked }) => {
              const st = CO_STATUS_META[co.status] ?? CO_STATUS_META.draft;
              const neg = total.startsWith("-");
              const out = co.status === "void" || co.status === "declined";
              return (
                <Link key={co.id} href={`/app/projects/${id}/change-orders/${co.id}`} className="flex min-h-18 items-center gap-3 px-4 py-3 hover:bg-surface-2 sm:px-5">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-semibold text-muted">{coNumber(co.number)}</span>
                      <Badge tone={st.tone}>{st.label}</Badge>
                      {co.status === "approved" && co.approvalMethod === "internal" ? <Badge tone="warning">Internal</Badge> : null}
                    </div>
                    <p className={cn("mt-0.5 truncate text-[15px] font-medium", out && "text-muted line-through decoration-1")}>{co.title}</p>
                    <p className="truncate text-xs text-muted">
                      {co.status === "approved" && co.approvalMethod ? CO_APPROVAL_LABELS[co.approvalMethod] : co.reason ? (CO_REASON_LABELS[co.reason] ?? co.reason) : "No reason set"} · {lineCount} line{lineCount === 1 ? "" : "s"}
                      {co.scheduleImpactDays ? ` · ${co.scheduleImpactDays > 0 ? "+" : ""}${co.scheduleImpactDays} day${Math.abs(co.scheduleImpactDays) === 1 ? "" : "s"}` : ""}
                    </p>
                  </div>
                  <div className="text-right">
                    <div className={cn("tabular text-[15px] font-semibold", out ? "text-subtle" : neg ? "text-danger" : "text-success")}>{signedMoney(total, (v) => formatMoney(v, currency))}</div>
                    {locked ? <div className="flex items-center justify-end gap-1 text-xs text-subtle"><Lock className="size-3" /> locked</div> : hasUnpriced ? <div className="text-xs text-subtle">some lines unpriced</div> : null}
                  </div>
                  <ChevronRight className="size-5 shrink-0 text-subtle" />
                </Link>
              );
            })}
          </Card>
        )}
      </section>
      {enabled && canEdit(ctx) ? (
        <div className="sticky bottom-[var(--nav-offset)] z-20 lg:bottom-6">
          <NewChangeOrderButton action={createChangeOrderAction.bind(null, id)} nextNumber={nextNumber} />
        </div>
      ) : null}
    </div>
  );
}
