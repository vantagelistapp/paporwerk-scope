"use server";
import { revalidatePath } from "next/cache";
import { requireCtx } from "@/server/auth/session";
import { toResult, type ActionResult } from "@/server/action";
import { updateAiSettings } from "@/server/services/ai-drafting";

export async function updateAiSettingsAction(_prev: unknown, fd: FormData): Promise<ActionResult<{ saved: true }>> {
  const ctx = await requireCtx();
  const r = await toResult(async () => {
    await updateAiSettings(ctx, { enabled: fd.get("enabled") === "on", monthlyCapUsd: String(fd.get("monthlyCapUsd") ?? "") });
    return { saved: true as const };
  });
  if (r.ok) {
    revalidatePath("/app/more/ai");
    revalidatePath("/app/more/plan");
  }
  return r;
}
