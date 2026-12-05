"use server";
import { revalidatePath } from "next/cache";
import { requireCtx } from "@/server/auth/session";
import { toResult, type ActionResult } from "@/server/action";
import {
  addSavedPhrase,
  createOrgTemplate,
  deleteOrgTemplate,
  deleteSavedPhrase,
  updateOrgTemplate,
  type PhraseKind,
} from "@/server/services/templates";

const reval = () => revalidatePath("/app/more/templates");
/** Loosely typed from the client; validated by TemplateItemSchema in the service. */
type ItemIn = { key: string; proposedAction: string; trade: string; category: string; unit: string | null; materialSpec?: string; laborDescription?: string; exclusions?: string; assumptions?: string };

export async function createTemplateAction(input: { name: string; trade: string; description?: string | null; items: ItemIn[] }): Promise<ActionResult<string>> {
  return toResult(async () => {
    const t = await createOrgTemplate(await requireCtx(), input as Parameters<typeof createOrgTemplate>[1]);
    reval();
    return t.id;
  });
}

export async function updateTemplateAction(id: string, input: { name?: string; trade?: string; description?: string | null; items?: ItemIn[] }): Promise<ActionResult<null>> {
  return toResult(async () => {
    await updateOrgTemplate(await requireCtx(), id, input as Parameters<typeof updateOrgTemplate>[2]);
    reval();
    return null;
  });
}

export async function deleteTemplateAction(id: string): Promise<ActionResult<null>> {
  return toResult(async () => {
    await deleteOrgTemplate(await requireCtx(), id);
    reval();
    return null;
  });
}

export async function addPhraseAction(kind: PhraseKind, text: string): Promise<ActionResult<null>> {
  return toResult(async () => {
    await addSavedPhrase(await requireCtx(), { kind, text });
    reval();
    return null;
  });
}

export async function deletePhraseAction(id: string): Promise<ActionResult<null>> {
  return toResult(async () => {
    await deleteSavedPhrase(await requireCtx(), id);
    reval();
    return null;
  });
}
