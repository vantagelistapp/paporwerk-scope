"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireCtx } from "@/server/auth/session";
import { toResult, type ActionResult } from "@/server/action";
import { createManualScopeItem } from "@/server/services/scope-items";
import type { Priority, Trade } from "@/lib/contracts/domain";

/** Create a scope item by hand from the capture hub, then open it. */
export async function createCaptureItemAction(projectId: string, _prev: unknown, fd: FormData): Promise<ActionResult<void>> {
  const ctx = await requireCtx();
  const s = (k: string) => {
    const v = fd.get(k);
    return typeof v === "string" ? v.trim() : "";
  };
  const r = await toResult(() =>
    createManualScopeItem(ctx, projectId, {
      proposedAction: s("proposedAction"),
      trade: (s("trade") || "general") as Trade,
      areaId: s("areaId") || null,
      quantity: s("quantity") || null,
      unit: s("unit") || null,
      priority: (s("priority") || "normal") as Priority,
      existingCondition: s("existingCondition") || null,
      materialSpec: s("materialSpec") || null,
      notes: s("notes") || null,
    }),
  );
  if (!r.ok) return r;
  revalidatePath(`/app/projects/${projectId}/scope`, "layout");
  revalidatePath(`/app/projects/${projectId}`);
  redirect(`/app/projects/${projectId}/scope/${r.data.id}`);
}
