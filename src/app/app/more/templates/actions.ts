"use server";
import { revalidatePath } from "next/cache";
import { requireCtx } from "@/server/auth/session";
import { toResult, type ActionResult } from "@/server/action";
import {
  addSavedPhrase,
  createOrgTemplate,
  deleteOrgTemplate,
  deleteSavedPhrase,
  duplicateTemplate,
  getTemplate,
  updateOrgTemplate,
  type PhraseKind,
} from "@/server/services/templates";
import type { TemplateItem } from "@/lib/templates/system";

const reval = (id?: string) => {
  revalidatePath("/app/more/templates");
  if (id) revalidatePath(`/app/more/templates/${id}`);
};
/** Loosely typed from the client; validated by TemplateItemSchema in the service. */
export type TemplateItemIn = {
  key: string; proposedAction: string; trade: string; category: string; unit: string | null;
  materialSpec?: string; laborDescription?: string; exclusions?: string; assumptions?: string; notes?: string;
  materialUnitCost?: string | null; laborUnitCost?: string | null;
};
export type TemplateIn = { name: string; trade: string; description?: string | null; items: TemplateItemIn[] };

/** Full items of one template, loaded when it is opened in a picker (library lists carry summaries only). */
export async function loadTemplateItemsAction(id: string): Promise<ActionResult<{ items: TemplateItem[]; hasPricing: boolean }>> {
  return toResult(async () => {
    const t = await getTemplate(await requireCtx(), id);
    return { items: t.items, hasPricing: t.hasPricing };
  });
}

export async function createTemplateAction(input: TemplateIn): Promise<ActionResult<string>> {
  return toResult(async () => {
    const t = await createOrgTemplate(await requireCtx(), input as Parameters<typeof createOrgTemplate>[1]);
    reval();
    return t.id;
  });
}

export async function updateTemplateAction(id: string, input: Partial<TemplateIn>): Promise<ActionResult<string>> {
  return toResult(async () => {
    await updateOrgTemplate(await requireCtx(), id, input as Parameters<typeof updateOrgTemplate>[2]);
    reval(id);
    return id;
  });
}

export async function duplicateTemplateAction(id: string): Promise<ActionResult<string>> {
  return toResult(async () => {
    const t = await duplicateTemplate(await requireCtx(), id);
    reval();
    return t.id;
  });
}

export async function deleteTemplateAction(id: string): Promise<ActionResult<null>> {
  return toResult(async () => {
    await deleteOrgTemplate(await requireCtx(), id);
    reval(id);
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
