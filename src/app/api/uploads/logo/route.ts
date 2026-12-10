import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { apiRoute, readFormDataLimited } from "@/server/auth/api";
import { invalid } from "@/server/errors";
import { env } from "@/server/env";
import { uploadLogo } from "@/server/services/organization";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST multipart/form-data { logo: File } — company logo (admin). A route handler rather than a
 * Server Action so the global Server Action body limit can stay small (next.config.ts): the logo
 * is the only large upload, and its cap is enforced here while streaming.
 */
export const POST = apiRoute(async (req, ctx) => {
  const fd = await readFormDataLimited(req, env().MAX_UPLOAD_MB * 1024 * 1024 + 64 * 1024, `Logo must be smaller than ${env().MAX_UPLOAD_MB} MB`);
  const f = fd.get("logo");
  if (!f || typeof f === "string" || f.size === 0) throw invalid("Choose an image file");
  const { url } = await uploadLogo(ctx, Buffer.from(await f.arrayBuffer()));
  revalidatePath("/app", "layout");
  return NextResponse.json({ url });
});
