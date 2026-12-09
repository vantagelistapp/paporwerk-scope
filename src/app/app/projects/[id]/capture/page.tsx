import { redirect } from "next/navigation";
import { asCapture, can } from "@/server/context";
import { env } from "@/server/env";
import { startWalkthrough } from "@/server/services/projects";
import { listCaptureFeed, serverTranscriptionAvailable } from "@/server/services/transcripts";
import { CaptureHub } from "@/components/capture/capture-hub";
import { ScreenTopBar } from "@/components/capture/top-bar";
import { loadProject } from "../_data";
import { WALKTHROUGH_MODES } from "./_context";

export const metadata = { title: "Capture" };

export default async function CapturePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ walkthrough?: string | string[] }> }) {
  const { id } = await params;
  const sp = await searchParams;
  const { ctx, project, areas, walkthroughs } = await loadProject(id);
  const editable = can(ctx, "capture");
  const required = WALKTHROUGH_MODES.has(project.mode);

  const wParam = typeof sp.walkthrough === "string" ? sp.walkthrough : undefined;
  let walkthroughId: string | null = null;
  if (wParam && wParam !== "none") {
    if (!walkthroughs.some((w) => w.id === wParam)) redirect(`/app/projects/${id}/capture`);
    walkthroughId = wParam;
  } else if (!wParam && required) {
    // Resume the latest open walkthrough, or start one so every capture is grouped into a session.
    const open = walkthroughs.find((w) => w.status === "in_progress");
    if (open) redirect(`/app/projects/${id}/capture?walkthrough=${open.id}`);
    if (editable && project.status !== "archived") {
      const w = await startWalkthrough(asCapture(ctx), id, {});
      redirect(`/app/projects/${id}/capture?walkthrough=${w.id}`);
    }
  }

  const entries = await listCaptureFeed(ctx, id, { walkthroughId, limit: 60 });
  const itemQs = walkthroughId ? `?walkthrough=${encodeURIComponent(walkthroughId)}` : "";

  return (
    <div className="mx-auto max-w-xl">
      <ScreenTopBar title="Capture" back={`/app/projects/${id}`} />
      <CaptureHub
        projectId={id}
        areas={areas.map((a) => ({ id: a.id, name: a.name }))}
        walkthroughs={walkthroughs.map((w) => ({ id: w.id, title: w.title, status: w.status }))}
        walkthroughId={walkthroughId}
        walkthroughRequired={required}
        entries={entries}
        canEdit={editable && project.status !== "archived"}
        serverTranscription={serverTranscriptionAvailable()}
        maxUploadMb={env().MAX_UPLOAD_MB}
        manualItemHref={`/app/projects/${id}/capture/item${itemQs}`}
      />
    </div>
  );
}
