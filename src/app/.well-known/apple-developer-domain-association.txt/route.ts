import { env } from "@/server/env";

export const dynamic = "force-dynamic";

/** Apple domain verification for Sign in with Apple (only if the developer portal asks for it). Contents come from APPLE_DOMAIN_ASSOCIATION. */
export function GET() {
  const body = env().APPLE_DOMAIN_ASSOCIATION;
  if (!body) return new Response("Not found", { status: 404 });
  return new Response(body.replace(/\\n/g, "\n"), { headers: { "content-type": "text/plain; charset=utf-8" } });
}
