import { can } from "@/server/context";
import { env } from "@/server/env";
import { serverTranscriptionAvailable } from "@/server/services/transcripts";
import { DictateScreen } from "@/components/capture/dictate-screen";
import { loadProject } from "../../_data";
import { pickWalkthrough } from "../_context";

export const metadata = { title: "Dictate Work" };

export default async function DictatePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ walkthrough?: string | string[] }> }) {
  const { id } = await params;
  const sp = await searchParams;
  const { ctx, project, areas, walkthroughs } = await loadProject(id);
  return (
    <DictateScreen
      projectId={id}
      areas={areas.map((a) => ({ id: a.id, name: a.name }))}
      walkthroughId={pickWalkthrough(walkthroughs, sp.walkthrough, project.mode)}
      canEdit={can(ctx, "capture") && project.status !== "archived"}
      serverTranscription={serverTranscriptionAvailable()}
      maxUploadMb={env().MAX_UPLOAD_MB}
    />
  );
}
