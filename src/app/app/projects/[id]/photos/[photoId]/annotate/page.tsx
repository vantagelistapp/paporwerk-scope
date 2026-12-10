import { notFound, redirect } from "next/navigation";
import { can } from "@/server/context";
import { AppError } from "@/server/errors";
import { getPhoto, photoUrls } from "@/server/services/photos";
import { AnnotationEditor } from "@/components/photos/annotation-editor";
import type { AnnotationShape } from "@/lib/contracts/annotation";
import { loadProject } from "../../../_data";

export const metadata = { title: "Annotate photo" };

export default async function AnnotatePhotoPage({ params }: { params: Promise<{ id: string; photoId: string }> }) {
  const { id, photoId } = await params;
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
  return (
    <AnnotationEditor
      projectId={project.id}
      photoId={photo.id}
      imageUrl={photoUrls(photo).display}
      width={photo.width ?? 1600}
      height={photo.height ?? 1200}
      initialShapes={(Array.isArray(annotation?.shapes) ? annotation.shapes : []) as AnnotationShape[]}
      hasSaved={!!annotation}
    />
  );
}
