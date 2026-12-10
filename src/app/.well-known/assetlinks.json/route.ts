import { assetLinks } from "@/server/native/app-links";

export const dynamic = "force-dynamic";

/** Android App Links verification. 404 until APP_LINKS_ANDROID_PACKAGE + APP_LINKS_ANDROID_SHA256 are set. */
export function GET() {
  const body = assetLinks(process.env);
  if (!body) return new Response("Not found", { status: 404 });
  return Response.json(body, { headers: { "cache-control": "public, max-age=3600" } });
}
