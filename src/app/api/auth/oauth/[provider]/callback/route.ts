import type { NextRequest } from "next/server";
import { oauthCallback } from "@/server/auth/oauth/handlers";

export const dynamic = "force-dynamic";

type Seg = { params: Promise<{ provider: string }> };

/** Google returns here with ?code&state. */
export async function GET(req: NextRequest, { params }: Seg) {
  return oauthCallback(req, (await params).provider);
}

/** Apple returns here with a cross-site form POST (response_mode=form_post). */
export async function POST(req: NextRequest, { params }: Seg) {
  return oauthCallback(req, (await params).provider);
}
