import { can } from "@/server/context";
import { listMeasurements } from "@/server/services/measurements";
import { listScopeItems } from "@/server/services/scope-items";
import { toClientItem, toClientMeasurement, withoutPricing } from "@/components/pricing/types";
import { MeasureScreen } from "@/components/capture/measure-screen";
import { ScreenTopBar } from "@/components/capture/top-bar";
import { loadProject } from "../../_data";
import { pickWalkthrough } from "../_context";

export const metadata = { title: "Add Measurements" };

export default async function MeasurePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ walkthrough?: string | string[]; item?: string }> }) {
  const { id } = await params;
  const sp = await searchParams;
  const { ctx, project, areas, walkthroughs } = await loadProject(id);
  const [items, measurements] = await Promise.all([listScopeItems(ctx, id), listMeasurements(ctx, id)]);
  const walkthroughId = pickWalkthrough(walkthroughs, sp.walkthrough, project.mode);
  // Field techs never receive money fields (the client component only needs quantities/units).
  const clientItems = items.map((r) => (can(ctx, "pricing.view") ? toClientItem(r.item) : withoutPricing(toClientItem(r.item))));
  return (
    <div className="mx-auto max-w-xl">
      <ScreenTopBar title="Add Measurements" back={`/app/projects/${id}/capture${walkthroughId ? `?walkthrough=${encodeURIComponent(walkthroughId)}` : ""}`} />
      <MeasureScreen
        projectId={id}
        areas={areas.map((a) => ({ id: a.id, name: a.name }))}
        items={clientItems}
        measurements={measurements.map(toClientMeasurement)}
        canEdit={can(ctx, "capture") && project.status !== "archived"}
        canApply={can(ctx, "scope.edit")}
        ownOnlyUserId={can(ctx, "scope.edit") ? null : ctx.userId}
        initialItemId={clientItems.some((i) => i.id === sp.item) ? (sp.item as string) : null}
      />
    </div>
  );
}
