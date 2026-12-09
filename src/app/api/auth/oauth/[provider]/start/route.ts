import type { NextRequest } from "next/server";
import { startOAuth } from "@/server/auth/oauth/handlers";

export const dynamic = "force-dynamic";

/** Begins Sign in with Google / Apple. Plain GET link (not a form) so CSP form-action never applies to the provider redirect. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ provider: string }> }) {
  return startOAuth(req, (await params).provider);
}
