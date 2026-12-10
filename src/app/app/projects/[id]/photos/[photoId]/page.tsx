import { notFound } from "next/navigation";
import { can } from "@/server/context";
import { AppError } from "@/server/errors";
import { getPhoto, listLinkableScopeItems, listPhotos, photoUrls, visionStatus } from "@/server/services/photos";
import { PhotoDetailView, type PhotoDetailData } from "@/components/photos/photo-detail";
import type { PhotoPhase } from "@/lib/contracts/domain";
import { markupLegend, readStoredShapes } from "@/components/photos/annotation-geometry";
import { loadProject } from "../../_data";

export const metadata = { title: "Photo" };

export default async function PhotoDetailPage({ params }: { params: Promise<{ id: string; photoId: string }> }) {
  const { id, photoId } = await params;
  const { ctx, project, areas } = await loadProject(id);
  let detail;
  try {
    detail = await getPhoto(ctx, photoId);
  } catch (e) {
    if (e instanceof AppError && e.code === "not_found") notFound();
    throw e;
  }
  if (detail.photo.projectId !== project.id) notFound();
  const { photo, annotation, paired, duplicateOf } = detail;

  const [all, scopeItems] = await Promise.all([listPhotos(ctx, project.id), listLinkableScopeItems(ctx, project.id)]);
  const idx = all.findIndex((p) => p.id === photo.id);
  const urls = photoUrls({ ...photo, renderedKey: annotation?.renderedKey ?? null });
  const vision = visionStatus();

  const data: PhotoDetailData = {
    projectId: project.id,
    photo: {
      id: photo.id,
      caption: photo.caption,
      areaId: photo.areaId,
      phase: photo.phase as PhotoPhase,
      width: photo.width,
      height: photo.height,
      sizeBytes: photo.sizeBytes,
      mimeType: photo.mimeType,
      takenAt: photo.takenAt?.toISOString() ?? null,
      capturedAt: photo.capturedAt.toISOString(),
      aiDescription: photo.aiDescription,
      aiDescriptionStatus: photo.aiDescriptionStatus as PhotoDetailData["photo"]["aiDescriptionStatus"],
      urls,
      annotationCount: Array.isArray(annotation?.shapes) ? (annotation.shapes as unknown[]).length : 0,
      legend: annotation ? markupLegend(readStoredShapes(annotation.shapes)) : null,
    },
    paired: paired ? { id: paired.id, phase: paired.phase as PhotoPhase, caption: paired.caption, display: photoUrls(paired).display, takenAt: (paired.takenAt ?? paired.capturedAt).toISOString() } : null,
    duplicateOf: duplicateOf ? { id: duplicateOf.id, thumb: photoUrls(duplicateOf).thumb } : null,
    areas: areas.map((a) => ({ id: a.id, name: a.name })),
    pairCandidates: all
      .filter((p) => p.id !== photo.id)
      .map((p) => ({ id: p.id, thumb: photoUrls(p).thumb, phase: p.phase as PhotoPhase, areaName: p.areaName, caption: p.caption, areaId: p.areaId })),
    linkedScopeItems: detail.scopeItems,
    linkedPunchItems: detail.punchItems,
    scopeItems: scopeItems.map((s) => ({ id: s.id, proposedAction: s.proposedAction, locationLabel: s.locationLabel, isChangeOrder: !!s.changeOrderId })),
    vision: { configured: vision.configured, reason: vision.reason },
    canEdit: can(ctx, "capture"),
    prevId: idx > 0 ? all[idx - 1].id : null,
    nextId: idx >= 0 && idx < all.length - 1 ? all[idx + 1].id : null,
    position: idx >= 0 ? { index: idx + 1, total: all.length } : null,
  };

  return <PhotoDetailView data={data} />;
}
