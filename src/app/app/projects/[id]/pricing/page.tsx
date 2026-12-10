import { requirePermission } from "@/server/auth/session";
import { can, canEdit } from "@/server/context";
import { getPricingWorkspace } from "@/server/services/estimates";
import { PricingWorkspace, type PricingActions } from "@/components/pricing/pricing-workspace";
import { toClientEstimate, toClientItem, toClientMeasurement } from "@/components/pricing/types";
import { loadProject } from "../_data";
import { applyMeasurementAction, bulkPricingAction, createMeasurementAction, deleteMeasurementAction, updateEstimateAction, updateItemPricingAction } from "./actions";

export const metadata = { title: "Pricing" };

export default async function PricingPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await requirePermission("pricing.view");
  const { ctx } = await loadProject(id);
  const ws = await getPricingWorkspace(ctx, id);
  const actions: PricingActions = {
    updateEstimate: updateEstimateAction as PricingActions["updateEstimate"],
    updateItem: updateItemPricingAction,
    bulk: bulkPricingAction,
    createMeasurement: createMeasurementAction,
    applyMeasurement: applyMeasurementAction,
    deleteMeasurement: deleteMeasurementAction,
  };
  return (
    <PricingWorkspace
      projectId={id}
      currency={ws.currency}
      initialEstimate={toClientEstimate(ws.estimate)}
      initialItems={ws.items.map(toClientItem)}
      areas={ws.areas.map((a) => ({ id: a.id, name: a.name }))}
      initialMeasurements={ws.measurements.map(toClientMeasurement)}
      canEdit={canEdit(ctx)}
      actions={actions}
      scopeHref={`/app/projects/${id}/scope`}
      documentsHref={`/app/projects/${id}/documents`}
      estimatesHref={can(ctx, "invoices.view") ? `/app/projects/${id}/invoices` : null}
    />
  );
}
