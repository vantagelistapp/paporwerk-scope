import { notFound, redirect } from "next/navigation";
import { can } from "@/server/context";
import { AppError } from "@/server/errors";
import { getPhoto, photoUrls } from "@/server/services/photos";
import { listMarkupMeasurements } from "@/server/services/photo-markup";
import { AnnotationEditor } from "@/components/photos/annotation-editor";
import { readStoredShapes } from "@/components/photos/annotation-geometry";
import { loadProject } from "../../../_data";

export const metadata = { title: "Mark up photo" };

export default async function AnnotatePhotoPage({ params, searchParams }: { params: Promise<{ id: string; photoId: string }>; searchParams: Promise<{ from?: string | string[] }> }) {
  const { id, photoId } = await params;
  const sp = await searchParams;
  const { ctx, project } = await loadProject(id);
  let detail;
  try {
    detail = await getPhoto(ctx, photoId);
  } catch (e) {
    if (e instanceof AppError && e.code === "not_found") notFound();
    throw e;
  }
  if (detail.photo.projectId !== project.id) notFound();
  if (!can(ctx, "capture")) redirect(`/app/projects/${project.id}/photos/${photoId}`);
  const { photo, annotation } = detail;
  const measurements = await listMarkupMeasurements(ctx, project.id);
  // Only same-project app paths are allowed as a return target.
  const from = typeof sp.from === "string" ? sp.from : null;
  const returnTo = from === "capture" ? `/app/projects/${project.id}/capture` : from === "photos" ? `/app/projects/${project.id}/photos` : null;
  return (
    <AnnotationEditor
      projectId={project.id}
      photoId={photo.id}
      imageUrl={photoUrls(photo).display}
      width={photo.width ?? 1600}
      height={photo.height ?? 1200}
      initialShapes={readStoredShapes(annotation?.shapes)}
      hasSaved={!!annotation}
      savedAt={annotation?.updatedAt?.toISOString() ?? null}
      measurements={measurements}
      returnTo={returnTo}
    />
  );
}
