import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import { canEdit } from "@/server/context";
import { AppError } from "@/server/errors";
import { changeOrdersEnabled, getChangeOrder, listBaseScopeItems, listProjectPhotosForLinking } from "@/server/services/change-orders";
import { signedMediaUrl } from "@/server/storage";
import { ChangeOrderEditor, type CoActions } from "@/components/change-orders/change-order-editor";
import { ChangeOrdersUpgradeCard } from "@/components/change-orders/upgrade-card";
import { toClientItem, trimDec } from "@/components/pricing/types";
import { planFor } from "@/lib/plans";
import { loadProject } from "../../_data";
import {
  addLineAction,
  copyLinesAction,
  deleteChangeOrderAction,
  linkPhotoAction,
  removeLineAction,
  setChangeOrderStatusAction,
  updateChangeOrderAction,
  updateLinePricingAction,
  updateLineTextAction,
} from "../actions";

export const metadata = { title: "Change order" };

async function load(ctx: Awaited<ReturnType<typeof loadProject>>["ctx"], projectId: string, coId: string) {
  try {
    const d = await getChangeOrder(ctx, coId);
    if (d.changeOrder.projectId !== projectId) notFound();
    return d;
  } catch (e) {
    if (e instanceof AppError && e.code === "not_found") notFound();
    throw e;
  }
}

export default async function ChangeOrderPage({ params }: { params: Promise<{ id: string; coId: string }> }) {
  const { id, coId } = await params;
  const { ctx } = await loadProject(id);
  const d = await load(ctx, id, coId);
  const [base, photos] = await Promise.all([listBaseScopeItems(ctx, id), listProjectPhotosForLinking(ctx, id)]);
  const co = d.changeOrder;

  const links: Record<string, string[]> = {};
  const thumbs = new Map<string, { id: string; thumbUrl: string; caption: string | null }>();
  for (const p of photos) thumbs.set(p.id, { id: p.id, thumbUrl: signedMediaUrl(p.thumbKey), caption: p.caption });
  for (const l of d.photos) {
    (links[l.scopeItemId] ??= []).push(l.photo.id);
    if (!thumbs.has(l.photo.id)) thumbs.set(l.photo.id, { id: l.photo.id, thumbUrl: signedMediaUrl(l.photo.thumbKey), caption: l.photo.caption });
  }

  const actions: CoActions = {
    update: updateChangeOrderAction.bind(null, id, coId) as CoActions["update"],
    setStatus: setChangeOrderStatusAction.bind(null, id, coId),
    remove: deleteChangeOrderAction.bind(null, id, coId),
    addLine: addLineAction.bind(null, id, coId),
    copyLines: copyLinesAction.bind(null, id, coId),
    updateLineText: updateLineTextAction.bind(null, id, coId),
    updateLinePricing: updateLinePricingAction.bind(null, id, coId),
    removeLine: removeLineAction.bind(null, id, coId),
    linkPhoto: linkPhotoAction.bind(null, id, coId),
  };

  return (
    <div className="space-y-4">
      <Link href={`/app/projects/${id}/change-orders`} className="-ml-1 inline-flex h-11 items-center gap-1 rounded-lg pr-2 text-sm text-muted hover:text-text">
        <ChevronLeft className="size-4" /> All change orders
      </Link>
      {!changeOrdersEnabled(ctx) ? <ChangeOrdersUpgradeCard planName={planFor(ctx.plan).name} /> : null}
      <ChangeOrderEditor
        co={{ id: co.id, number: co.number, title: co.title, reason: co.reason, reasonDetail: co.reasonDetail, description: co.description, scheduleImpactDays: co.scheduleImpactDays, status: co.status }}
        initialLines={d.pricing.items.map((x) => toClientItem(x.item))}
        settings={d.pricing.settings}
        currency={d.pricing.currency}
        areas={d.areas.map((a) => ({ id: a.id, name: a.name }))}
        baseItems={base.filter((b) => b.status !== "excluded").map((b) => ({ id: b.id, proposedAction: b.proposedAction, locationLabel: b.locationLabel, quantity: trimDec(b.quantity), unit: b.unit ?? "" }))}
        projectPhotos={[...thumbs.values()]}
        initialLinks={links}
        acks={d.acknowledgments.map((a) => ({ id: a.id, response: a.response, signerName: a.signerName, signerEmail: a.signerEmail, comment: a.comment, createdAt: a.createdAt.toISOString(), revisionCode: a.revisionCode, documentId: a.documentId }))}
        documentCount={d.documents.length}
        canEdit={canEdit(ctx)}
        actions={actions}
        documentHref={`/app/projects/${id}/documents?kind=change_order&changeOrderId=${co.id}`}
      />
    </div>
  );
}
