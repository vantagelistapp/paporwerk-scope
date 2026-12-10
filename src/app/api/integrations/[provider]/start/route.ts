import type { NextRequest } from "next/server";
import { startIntegration } from "@/server/integrations/oauth-handlers";

export const dynamic = "force-dynamic";

/** Begins connecting QuickBooks (/quickbooks/start) or Google Calendar (/google-calendar/start). */
export async function GET(req: NextRequest, { params }: { params: Promise<{ provider: string }> }) {
  return startIntegration(req, (await params).provider);
}
