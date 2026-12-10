import { apiRoute } from "@/server/auth/api";
import { reportCsv } from "@/server/services/reports";

/** CSV of one business-report section for the same filters as the page (reports.view + Pro plan; audited). */
export const GET = apiRoute<{ section: string }>(async (req, ctx, { section }) => {
  const sp = req.nextUrl.searchParams;
  const get = (k: string) => sp.get(k)?.slice(0, 64) ?? null;
  const { csv, filename } = await reportCsv(ctx, section, { preset: get("preset"), from: get("from"), to: get("to"), member: get("member"), type: get("type") });
  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename.replace(/[^A-Za-z0-9._-]/g, "_")}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
});
