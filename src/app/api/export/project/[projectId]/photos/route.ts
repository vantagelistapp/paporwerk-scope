import { assertCan } from "@/server/context";
import { apiRoute } from "@/server/auth/api";
import { rateLimit } from "@/server/auth/rate-limit";
import { projectPhotoPackage } from "@/server/services/exports";

export const maxDuration = 300;

/** ZIP of a project's original photos organized by area, with a photos.csv manifest. */
export const GET = apiRoute<{ projectId: string }>(async (_req, ctx, { projectId }) => {
  assertCan(ctx, "exports.project");
  if (!(await rateLimit(`photo-export:${ctx.orgId}`, 20, 60 * 60_000))) return Response.json({ error: "Export limit reached. Try again in an hour." }, { status: 429 });
  const { zip, filename } = await projectPhotoPackage(ctx, projectId);
  return new Response(new Uint8Array(zip), {
    headers: {
      "Content-Type": "application/zip",
      "Content-Length": String(zip.length),
      "Content-Disposition": `attachment; filename="${filename.replace(/[^A-Za-z0-9._-]/g, "_")}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
});
