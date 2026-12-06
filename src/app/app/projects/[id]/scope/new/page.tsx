import { redirect } from "next/navigation";
import { canEdit } from "@/server/context";
import { NewScopeItemForm, type NewItemInput } from "@/components/scope/new-item-form";
import { loadProject } from "../../_data";
import { createScopeItemAction } from "../actions";

export const metadata = { title: "Add item" };

export default async function NewScopeItemPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ area?: string | string[] }> }) {
  const { id } = await params;
  const sp = await searchParams;
  const { ctx, areas } = await loadProject(id);
  if (!canEdit(ctx)) redirect(`/app/projects/${id}`);
  const areaParam = typeof sp.area === "string" ? sp.area : null;
  const defaultAreaId = areaParam && areas.some((a) => a.id === areaParam) ? areaParam : null;
  return (
    <NewScopeItemForm
      projectId={id}
      areas={areas.map((a) => ({ id: a.id, name: a.name }))}
      defaultAreaId={defaultAreaId}
      create={createScopeItemAction.bind(null, id) as (input: NewItemInput) => ReturnType<typeof createScopeItemAction>}
    />
  );
}
