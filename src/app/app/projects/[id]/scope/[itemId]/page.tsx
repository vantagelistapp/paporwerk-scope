import { notFound } from "next/navigation";
import { canEdit } from "@/server/context";
import { AppError } from "@/server/errors";
import { getScopeItem } from "@/server/services/scope-items";
import { listSavedPhrases } from "@/server/services/templates";
import { listPhotos, photoUrls } from "@/server/services/photos";
import { asFlags } from "@/lib/scope/review";
import type { ClientPhrase } from "@/components/scope/item-editor";
import { ScopeItemDetailView, type DetailActions } from "@/components/scope/item-detail";
import { ScopeEvidence } from "@/components/scope/evidence";
import { toClientScopeItem, type ClientScopeItemFull } from "@/components/scope/types";
import { loadProject } from "../../_data";
import {
  addPhraseAction,
  confirmScopeItemAction,
  deleteScopeItemAction,
  duplicateScopeItemAction,
  linkScopePhotoAction,
  linkUploadedPhotosAction,
  recordPhraseUseAction,
  resolveFlagAction,
  updateScopeItemAction,
} from "../actions";

export const metadata = { title: "Scope item" };

export default async function ScopeItemPage({ params }: { params: Promise<{ id: string; itemId: string }> }) {
  const { id, itemId } = await params;
  const { ctx, areas } = await loadProject(id);
  let detail;
  try {
    detail = await getScopeItem(ctx, itemId);
  } catch (e) {
    if (e instanceof AppError && e.code === "not_found") notFound();
    throw e;
  }
  if (detail.item.projectId !== id) notFound();
  const [phrases, projectPhotos] = await Promise.all([listSavedPhrases(ctx), listPhotos(ctx, id)]);
  const i = detail.item;
  const base = toClientScopeItem({ item: i, areaName: detail.area?.name ?? null, photoCount: detail.photos.filter((p) => p.linked).length, photos: [], flags: asFlags(i.reviewFlags) });
  const full: ClientScopeItemFull = {
    ...base, projectId: id, existingCondition: i.existingCondition, requestedWork: i.requestedWork, materialSpec: i.materialSpec, laborDescription: i.laborDescription,
    exclusions: i.exclusions, assumptions: i.assumptions, dependencies: i.dependencies, notes: i.notes,
  };
  const actions: DetailActions = {
    update: updateScopeItemAction.bind(null, id) as DetailActions["update"],
    confirm: confirmScopeItemAction.bind(null, id),
    resolveFlag: resolveFlagAction.bind(null, id),
    remove: deleteScopeItemAction.bind(null, id),
    duplicate: duplicateScopeItemAction.bind(null, id),
    addPhrase: addPhraseAction as DetailActions["addPhrase"],
    recordPhraseUse: recordPhraseUseAction,
    linkPhoto: linkScopePhotoAction.bind(null, id, i.id),
    linkUploaded: linkUploadedPhotosAction.bind(null, id, i.id),
  };
  const editable = canEdit(ctx);
  const linked = detail.photos.filter((p) => p.linked);
  return (
    <ScopeItemDetailView
      key={i.id}
      projectId={id}
      item={full}
      areas={areas.map((a) => ({ id: a.id, name: a.name }))}
      linkedPhotos={linked.map((p) => ({ id: p.id, thumbUrl: p.thumbUrl, displayUrl: p.displayUrl, caption: p.caption }))}
      projectPhotos={editable ? projectPhotos.map((p) => ({ id: p.id, thumbUrl: photoUrls(p).thumb, caption: p.caption })) : []}
      phrases={phrases.map((p) => ({ id: p.id, kind: p.kind as ClientPhrase["kind"], text: p.text }))}
      canEdit={editable}
      actions={actions}
      evidence={<ScopeEvidence detail={detail} origin={i.origin} />}
    />
  );
}
