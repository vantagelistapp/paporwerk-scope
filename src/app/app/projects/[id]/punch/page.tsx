import { can } from "@/server/context";
import { listPunchItems } from "@/server/services/punch";
import { listBaseScopeItems, listProjectPhotosForLinking } from "@/server/services/change-orders";
import { signedMediaUrl } from "@/server/storage";
import { PunchList, type PunchActions } from "@/components/punch/punch-list";
import { toClientPunch } from "@/components/punch/types";
import { loadProject } from "../_data";
import {
  deletePunchAction,
  linkPunchPhotoAction,
  punchFromScopeAction,
  punchPhotosAction,
  quickAddPunchAction,
  reorderPunchAction,
  setPunchStatusAction,
  togglePunchDoneAction,
  updatePunchAction,
} from "./actions";

export const metadata = { title: "Punch list" };

export default async function PunchPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { ctx, areas } = await loadProject(id);
  const [items, scope, photos] = await Promise.all([listPunchItems(ctx, id), listBaseScopeItems(ctx, id), listProjectPhotosForLinking(ctx, id)]);
  const punched = new Set(items.map((i) => i.scopeItemId).filter(Boolean));
  const actions: PunchActions = {
    quickAdd: quickAddPunchAction.bind(null, id),
    update: updatePunchAction.bind(null, id) as PunchActions["update"],
    setStatus: setPunchStatusAction.bind(null, id),
    toggle: togglePunchDoneAction.bind(null, id),
    remove: deletePunchAction.bind(null, id),
    reorder: reorderPunchAction.bind(null, id),
    fromScope: punchFromScopeAction.bind(null, id),
    photos: punchPhotosAction.bind(null, id),
    linkPhoto: linkPunchPhotoAction.bind(null, id),
  };
  return (
    <div className="space-y-2">
      <div>
        <h2 className="text-lg font-semibold">Punch list</h2>
        <p className="text-sm text-muted">Remaining items to finish before closeout. Tap the circle to check items off.</p>
      </div>
      <PunchList
        projectId={id}
        initialItems={items.map(toClientPunch)}
        areas={areas.map((a) => ({ id: a.id, name: a.name }))}
        scopeItems={scope.filter((s) => s.status !== "excluded").map((s) => ({ id: s.id, proposedAction: s.proposedAction, locationLabel: s.locationLabel, hasPunch: punched.has(s.id) }))}
        projectPhotos={photos.map((p) => ({ id: p.id, thumbUrl: signedMediaUrl(p.thumbKey), caption: p.caption }))}
        canEdit={can(ctx, "punch.update")}
        actions={actions}
      />
    </div>
  );
}
