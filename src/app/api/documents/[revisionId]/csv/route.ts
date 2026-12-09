import { assertCan } from "@/server/context";
import { apiRoute } from "@/server/auth/api";
import { revisionCsv } from "@/server/services/exports";

/** Scope/punch rows of a revision's frozen snapshot as CSV (UTF-8 with BOM for spreadsheet apps). */
export const GET = apiRoute<{ revisionId: string }>(async (_req, ctx, { revisionId }) => {
  assertCan(ctx, "documents.view");
  const { csv, filename } = await revisionCsv(ctx, revisionId);
  return new Response(`﻿${csv}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename.replace(/[^A-Za-z0-9._-]/g, "_")}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
});
