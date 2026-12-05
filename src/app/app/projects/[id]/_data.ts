import "server-only";
import { cache } from "react";
import { notFound } from "next/navigation";
import { requireCtx } from "@/server/auth/session";
import { getProject } from "@/server/services/projects";
import { AppError } from "@/server/errors";

/** Per-request cached project load shared by the layout and pages; 404s on foreign/missing ids. */
export const loadProject = cache(async (id: string) => {
  const ctx = await requireCtx();
  try {
    return { ctx, ...(await getProject(ctx, id)) };
  } catch (e) {
    if (e instanceof AppError && e.code === "not_found") notFound();
    throw e;
  }
});
