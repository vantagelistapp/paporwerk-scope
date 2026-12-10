import type { NextRequest } from "next/server";
import { integrationCallback } from "@/server/integrations/oauth-handlers";

export const dynamic = "force-dynamic";

/** Intuit / Google return here with ?code&state (QuickBooks also &realmId) or ?error. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ provider: string }> }) {
  return integrationCallback(req, (await params).provider);
}
