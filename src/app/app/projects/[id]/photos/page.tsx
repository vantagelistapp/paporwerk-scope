import { Camera } from "lucide-react";
import { EmptyState } from "@/components/ui";
import { can } from "@/server/context";
import { listPhotos, photoUrls } from "@/server/services/photos";
import { PHOTO_PHASES, type PhotoPhase } from "@/lib/contracts/domain";
import { PhotoGallery, type GalleryPhoto } from "@/components/photos/photo-gallery";
import { PhotoUploadPanel } from "@/components/photos/photo-upload-panel";
import { loadProject } from "../_data";

export const metadata = { title: "Photos" };

const UUID = /^[0-9a-f-]{36}$/i;

export default async function ProjectPhotosPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { id } = await params;
  const sp = await searchParams;
  const one = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : undefined);
  const { ctx, project, areas } = await loadProject(id);

  const areaParam = one("area");
  const areaFilter = areaParam === "none" ? "none" : areaParam && UUID.test(areaParam) && areas.some((a) => a.id === areaParam) ? areaParam : undefined;
  const phaseParam = one("phase");
  const phaseFilter = (PHOTO_PHASES as readonly string[]).includes(phaseParam ?? "") ? (phaseParam as PhotoPhase) : undefined;
  const group = one("group") === "date" ? "date" : "area";

  const [rows, total] = await Promise.all([
    listPhotos(ctx, id, { areaId: areaFilter, phase: phaseFilter }),
    areaFilter || phaseFilter ? listPhotos(ctx, id).then((r) => r.length) : Promise.resolve(null),
  ]);

  const photos: GalleryPhoto[] = rows.map((p) => {
    const when = p.takenAt ?? p.capturedAt;
    return {
      id: p.id,
      thumb: photoUrls(p).thumb,
      caption: p.caption,
      areaId: p.areaId,
      areaName: p.areaName,
      phase: p.phase as PhotoPhase,
      duplicateOfId: p.duplicateOfId,
      paired: !!p.pairedPhotoId,
      annotated: !!p.renderedKey,
      aiStatus: p.aiDescriptionStatus,
      when: when.toISOString(),
      dateLabel: when.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" }),
    };
  });

  const editable = can(ctx, "capture");
  const filtered = !!(areaFilter || phaseFilter);

  return (
    <div className="space-y-5">
      {editable ? <PhotoUploadPanel projectId={project.id} areas={areas.map((a) => ({ id: a.id, name: a.name }))} defaultAreaId={areaFilter && areaFilter !== "none" ? areaFilter : null} /> : null}
      {photos.length || filtered ? (
        <PhotoGallery
          projectId={project.id}
          photos={photos}
          areas={areas.map((a) => ({ id: a.id, name: a.name }))}
          filters={{ area: areaFilter ?? "", phase: phaseFilter ?? "", group }}
          totalCount={total ?? photos.length}
          canEdit={editable}
        />
      ) : (
        <EmptyState
          icon={<Camera />}
          title="No photos yet"
          body={editable ? "Take photos as you walk the property. They're kept at full quality, organised by area, and ready for reports." : "Photos taken on this project will appear here."}
        />
      )}
    </div>
  );
}
