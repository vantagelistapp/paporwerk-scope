"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireCtx } from "@/server/auth/session";
import { toResult, type ActionResult } from "@/server/action";
import { createProperty, updateProperty } from "@/server/services/projects";

function readProperty(fd: FormData) {
  const s = (k: string) => (typeof fd.get(k) === "string" ? String(fd.get(k)) : "");
  return {
    name: s("name"), propertyType: s("propertyType"), customerId: s("customerId"),
    addressLine1: s("addressLine1"), addressLine2: s("addressLine2"), city: s("city"), region: s("region"), postalCode: s("postalCode"),
    country: s("country"), notes: s("notes"),
  };
}

export async function createPropertyAction(_prev: unknown, fd: FormData): Promise<ActionResult<void>> {
  const ctx = await requireCtx();
  const r = await toResult(() => createProperty(ctx, readProperty(fd)));
  if (!r.ok) return r;
  revalidatePath("/app/properties");
  redirect(`/app/properties/${r.data.id}`);
}

export async function updatePropertyAction(id: string, _prev: unknown, fd: FormData): Promise<ActionResult<void>> {
  const ctx = await requireCtx();
  const r = await toResult(async () => { await updateProperty(ctx, id, readProperty(fd)); });
  if (r.ok) {
    revalidatePath("/app/properties");
    revalidatePath(`/app/properties/${id}`);
  }
  return r;
}
