import { redirect } from "next/navigation";
import { canEdit } from "@/server/context";
import { ManualItemForm } from "@/components/capture/manual-item-form";
import { ScreenTopBar } from "@/components/capture/top-bar";
import { loadProject } from "../../_data";
import { pickWalkthrough } from "../_context";

export const metadata = { title: "Add Item" };

export default async function ManualItemPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ walkthrough?: string | string[] }> }) {
  const { id } = await params;
  const sp = await searchParams;
  const { ctx, project, areas, walkthroughs } = await loadProject(id);
  const walkthroughId = pickWalkthrough(walkthroughs, sp.walkthrough, project.mode);
  const hub = `/app/projects/${id}/capture${walkthroughId ? `?walkthrough=${encodeURIComponent(walkthroughId)}` : ""}`;
  if (!canEdit(ctx) || project.status === "archived") redirect(hub);
  return (
    <div className="mx-auto max-w-xl">
      <ScreenTopBar title="Add Item" close={hub} />
      <ManualItemForm projectId={id} areas={areas.map((a) => ({ id: a.id, name: a.name }))} />
    </div>
  );
}
