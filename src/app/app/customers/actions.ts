"use server";
import { revalidatePath } from "next/cache";
import { requireCtx } from "@/server/auth/session";
import { toResult, type ActionResult } from "@/server/action";
import { createCustomer, updateCustomer } from "@/server/services/projects";

function readCustomer(fd: FormData) {
  const s = (k: string) => (typeof fd.get(k) === "string" ? String(fd.get(k)) : "");
  return {
    name: s("name"), company: s("company"), email: s("email"), phone: s("phone"),
    addressLine1: s("addressLine1"), city: s("city"), region: s("region"), postalCode: s("postalCode"), notes: s("notes"),
  };
}

export async function saveCustomerAction(id: string | null, _prev: unknown, fd: FormData): Promise<ActionResult<void>> {
  const ctx = await requireCtx();
  const r = await toResult(async () => {
    if (id) await updateCustomer(ctx, id, readCustomer(fd));
    else await createCustomer(ctx, readCustomer(fd));
  });
  if (r.ok) revalidatePath("/app/customers");
  return r;
}
