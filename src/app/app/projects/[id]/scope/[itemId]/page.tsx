import { notFound } from "next/navigation";
import { PageHeader } from "@/components/ui";
import { canEdit } from "@/server/context";
import { AppError } from "@/server/errors";
import { getScopeItem } from "@/server/services/scope-items";
import { listSavedPhrases } from "@/server/services/templates";
import { listPhotos, photoUrls } from "@/server/services/photos";
import { asFlags } from "@/lib/scope/review";
import { ScopeItemEditor, type ClientPhrase, type EditorActions } from "@/components/scope/item-editor";
import { ScopeEvidence } from "@/components/scope/evidence";
import { PhotoLinker } from "@/components/scope/photo-linker";
import { toClientScopeItem, type ClientScopeItemFull } from "@/components/scope/types";
import { loadProject } from "../../_data";
import {
  addPhraseAction,
  confirmScopeItemAction,
  deleteScopeItemAction,
  duplicateScopeItemAction,
  linkScopePhotoAction,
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
  const actions: EditorActions = {
    update: updateScopeItemAction.bind(null, id) as EditorActions["update"],
    confirm: confirmScopeItemAction.bind(null, id),
    resolveFlag: resolveFlagAction.bind(null, id),
    remove: deleteScopeItemAction.bind(null, id),
    duplicate: duplicateScopeItemAction.bind(null, id),
    addPhrase: addPhraseAction as EditorActions["addPhrase"],
    recordPhraseUse: recordPhraseUseAction,
  };
  const editable = canEdit(ctx);
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="Scope item" back={{ href: `/app/projects/${id}/scope`, label: "Scope" }} className="mb-4" />
      <ScopeItemEditor
        key={i.id}
        projectId={id}
        item={full}
        areas={areas.map((a) => ({ id: a.id, name: a.name }))}
        phrases={phrases.map((p) => ({ id: p.id, kind: p.kind as ClientPhrase["kind"], text: p.text }))}
        canEdit={editable}
        actions={actions}
        evidence={
          <ScopeEvidence
            detail={detail}
            origin={i.origin}
            photoLinker={editable ? (
              <PhotoLinker
                photos={projectPhotos.map((p) => ({ id: p.id, thumbUrl: photoUrls(p).thumb, caption: p.caption }))}
                linkedIds={detail.photos.filter((p) => p.linked).map((p) => p.id)}
                onToggle={linkScopePhotoAction.bind(null, id, i.id)}
              />
            ) : null}
          />
        }
      />
    </div>
  );
}
