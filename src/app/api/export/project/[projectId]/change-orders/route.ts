import { assertCan } from "@/server/context";
import { apiRoute } from "@/server/auth/api";
import { changeOrderLogCsv } from "@/server/services/change-orders";

/** CSV change-order log (CO-001…, status, deltas, approval trail) + contract summary. */
export const GET = apiRoute<{ projectId: string }>(async (_req, ctx, { projectId }) => {
  assertCan(ctx, "changeOrders.view");
  const { csv, filename } = await changeOrderLogCsv(ctx, projectId);
  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename.replace(/[^A-Za-z0-9._-]/g, "_")}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
});
