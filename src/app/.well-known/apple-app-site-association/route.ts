import { appleAppSiteAssociation } from "@/server/native/app-links";

export const dynamic = "force-dynamic";

/** iOS Universal Links (served without a file extension, as Apple requires). 404 until APP_LINKS_IOS_APP_IDS is set. */
export function GET() {
  const body = appleAppSiteAssociation(process.env);
  if (!body) return new Response("Not found", { status: 404 });
  return Response.json(body, { headers: { "cache-control": "public, max-age=3600" } });
}
