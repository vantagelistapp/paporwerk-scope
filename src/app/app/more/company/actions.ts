"use server";
import { revalidatePath } from "next/cache";
import { requireCtx } from "@/server/auth/session";
import { toResult, type ActionResult } from "@/server/action";
import { invalid } from "@/server/errors";
import { removeLogo, updateOrganization, uploadLogo } from "@/server/services/organization";

const FIELDS = [
  "name", "legalName", "email", "phone", "website", "addressLine1", "addressLine2", "city", "region", "postalCode", "country",
  "licenseText", "brandColor", "documentFooter", "defaultTaxRatePct", "defaultMarkupPct", "defaultWastePct", "currency",
] as const;

export async function updateCompanyAction(_prev: unknown, fd: FormData): Promise<ActionResult<void>> {
  const ctx = await requireCtx();
  const input = Object.fromEntries(FIELDS.map((k) => [k, typeof fd.get(k) === "string" ? String(fd.get(k)) : ""])) as Record<(typeof FIELDS)[number], string>;
  const r = await toResult(async () => { await updateOrganization(ctx, input); });
  if (r.ok) revalidatePath("/app", "layout");
  return r;
}

export async function uploadLogoAction(fd: FormData): Promise<ActionResult<{ url: string }>> {
  const ctx = await requireCtx();
  const r = await toResult(async () => {
    const f = fd.get("logo");
    if (!(f instanceof File) || f.size === 0) throw invalid("Choose an image file");
    const { url } = await uploadLogo(ctx, Buffer.from(await f.arrayBuffer()));
    return { url };
  });
  if (r.ok) revalidatePath("/app", "layout");
  return r;
}

export async function removeLogoAction(): Promise<ActionResult<void>> {
  const ctx = await requireCtx();
  const r = await toResult(() => removeLogo(ctx));
  if (r.ok) revalidatePath("/app", "layout");
  return r;
}
