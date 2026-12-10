import { requirePermission } from "@/server/auth/session";
import { notFound } from "next/navigation";
import { canEdit } from "@/server/context";
import { AppError } from "@/server/errors";
import { changeOrdersEnabled, getChangeOrder, lineMeta, listBaseScopeItems, listProjectPhotosForLinking } from "@/server/services/change-orders";
import { baselineItems, listUnbudgetedItems } from "@/server/services/contract";
import { changeOrderDocumentId } from "@/server/services/change-order-signoff";
import { getOrganization } from "@/server/services/organization";
import { signedMediaUrl } from "@/server/storage";
import { ChangeOrderEditor, type CoActions } from "@/components/change-orders/change-order-editor";
import { ChangeOrdersUpgradeCard } from "@/components/change-orders/upgrade-card";
import { toClientItem, trimDec } from "@/components/pricing/types";
import { planFor } from "@/lib/plans";
import { ROLE_RANK } from "@/lib/contracts/domain";
import { loadProject } from "../../_data";
import {
  addLineAction,
  approveChangeOrderAction,
  baselineChangesAction,
  copyLinesAction,
  deleteChangeOrderAction,
  linkPhotoAction,
  removeLineAction,
  sendForSignatureAction,
  setChangeOrderStatusAction,
  setNewQuantityAction,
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

const iso = (d: Date | null) => d?.toISOString() ?? null;
const item = (b: { id: string; proposedAction: string; locationLabel: string | null; quantity: string | null; unit: string | null }) => ({
  id: b.id, proposedAction: b.proposedAction, locationLabel: b.locationLabel, quantity: trimDec(b.quantity), unit: b.unit ?? "",
});

export default async function ChangeOrderPage({ params }: { params: Promise<{ id: string; coId: string }> }) {
  const { id, coId } = await params;
  await requirePermission("changeOrders.view");
  const { ctx, customer } = await loadProject(id);
  const d = await load(ctx, id, coId);
  const [base, photos, field, docId, org] = await Promise.all([
    listBaseScopeItems(ctx, id),
    listProjectPhotosForLinking(ctx, id),
    listUnbudgetedItems(ctx, id),
    changeOrderDocumentId(ctx, coId),
    getOrganization(ctx),
  ]);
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
    baselineChanges: baselineChangesAction.bind(null, id, coId),
    setNewQuantity: setNewQuantityAction.bind(null, id, coId),
    updateLineText: updateLineTextAction.bind(null, id, coId),
    updateLinePricing: updateLinePricingAction.bind(null, id, coId),
    removeLine: removeLineAction.bind(null, id, coId),
    linkPhoto: linkPhotoAction.bind(null, id, coId),
    approve: approveChangeOrderAction.bind(null, id, coId),
    send: sendForSignatureAction.bind(null, id, coId),
  };

  return (
    <div className="space-y-4">
      {!changeOrdersEnabled(ctx) ? <ChangeOrdersUpgradeCard planName={planFor(ctx.plan).name} /> : null}
      <ChangeOrderEditor
        co={{ id: co.id, number: co.number, title: co.title, reason: co.reason, reasonDetail: co.reasonDetail, description: co.description, scheduleImpactDays: co.scheduleImpactDays, status: co.status }}
        signoff={{
          id: co.id, number: co.number, status: co.status, approvalMethod: co.approvalMethod, approvalNote: co.approvalNote, approvedAt: iso(co.approvedAt),
          approvedTotal: co.approvedTotal, voidReason: co.voidReason, voidedAt: iso(co.voidedAt), sentAt: iso(co.sentAt),
        }}
        initialLines={d.pricing.items.map((x) => ({ ...toClientItem(x.item), meta: lineMeta(x.item) }))}
        settings={d.pricing.settings}
        currency={d.pricing.currency}
        areas={d.areas.map((a) => ({ id: a.id, name: a.name }))}
        baseline={d.baseline ? { revisionCode: d.baseline.revisionCode, source: d.baseline.source, items: baselineItems(d.baseline) } : null}
        fieldItems={field.map(item)}
        baseItems={base.filter((b) => b.status !== "excluded").map(item)}
        projectPhotos={[...thumbs.values()]}
        initialLinks={links}
        acks={d.acknowledgments.map((a) => ({ id: a.id, response: a.response, signerName: a.signerName, signerEmail: a.signerEmail, comment: a.comment, createdAt: a.createdAt.toISOString(), revisionCode: a.revisionCode, documentId: a.documentId }))}
        signatures={d.signatures.map((s) => ({ id: s.id, state: s.state, signerName: s.signerName, revisionCode: s.revisionCode, documentId: s.documentId, createdAt: s.createdAt.toISOString(), signedAt: iso(s.signedAt), declineReason: s.declineReason }))}
        history={d.history.map((h) => ({ ...h, at: h.at.toISOString() }))}
        canEdit={canEdit(ctx)}
        canApproveInternal={ROLE_RANK[ctx.role] >= ROLE_RANK.admin}
        signaturesEnabled={planFor(ctx.plan).features.clientSignatures}
        signerDefaults={{ signerName: customer?.name ?? "", signerEmail: customer?.email ?? "", signerPhone: customer?.phone ?? "" }}
        orgName={org.name}
        actions={actions}
        documentHref={docId ? `/app/documents/${docId}` : null}
      />
    </div>
  );
}
