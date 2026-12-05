import { apiRoute } from "@/server/auth/api";
import { rateLimit } from "@/server/auth/rate-limit";
import { exportOrganization } from "@/server/services/exports";
import { assertRole } from "@/server/context";

export const maxDuration = 300;

/** Full organization export (admin+) as a ZIP. `?media=0` skips media files. */
export const GET = apiRoute(async (req, ctx) => {
  assertRole(ctx, "admin");
  if (!(await rateLimit(`org-export:${ctx.orgId}`, 5, 60 * 60_000))) return Response.json({ error: "Export limit reached. Try again in an hour." }, { status: 429 });
  const { zip, filename } = await exportOrganization(ctx, { includeMedia: req.nextUrl.searchParams.get("media") !== "0" });
  return new Response(new Uint8Array(zip), {
    headers: {
      "Content-Type": "application/zip",
      "Content-Length": String(zip.length),
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
});
