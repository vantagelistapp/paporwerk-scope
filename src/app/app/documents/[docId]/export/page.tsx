import { notFound } from "next/navigation";
import { ScreenBar } from "@/components/documents/screen-bar";
import { ExportForm } from "@/components/documents/export-form";
import { RevisionStatusBadge } from "@/components/documents/document-list";
import { requirePermission } from "@/server/auth/session";
import { canEdit } from "@/server/context";
import { AppError } from "@/server/errors";
import { projectPhotoCount } from "@/server/services/exports";
import { exportTogglesOf, getRevision } from "@/server/services/documents";
import { planFor } from "@/lib/plans";
import { prepareExportAction } from "../actions";

export const metadata = { title: "Export Report" };

export default async function ExportPage({ params, searchParams }: { params: Promise<{ docId: string }>; searchParams: Promise<{ rev?: string }> }) {
  const { docId } = await params;
  const { rev } = await searchParams;
  const ctx = (await requirePermission("documents.view")).ctx;
  let sel: Awaited<ReturnType<typeof getRevision>>;
  try {
    sel = await getRevision(ctx, docId, rev && /^\d{1,6}$/.test(rev) ? Number(rev) : null);
  } catch (e) {
    if (e instanceof AppError && e.code === "not_found") notFound();
    throw e;
  }
  const { document, revision, snapshot } = sel;
  const plan = planFor(ctx.plan);
  const photoCount = await projectPhotoCount(ctx, document.projectId);

  return (
    <div className="mx-auto max-w-xl">
      <ScreenBar back={`/app/documents/${docId}?rev=${revision.revision}`} backLabel="Back to report" title="Export Report" />
      <div className="mb-4 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        <span className="min-w-0 flex-1 truncate font-medium text-text">{document.title}</span>
        <span className="font-mono text-xs text-muted">{revision.revisionCode}</span>
        <RevisionStatusBadge status={revision.status} />
      </div>
      <ExportForm
        docId={docId}
        projectId={document.projectId}
        revisionId={revision.id}
        revisionNumber={revision.revision}
        status={revision.status}
        current={exportTogglesOf(snapshot.options)}
        brandingAvailable={plan.features.brandedDocuments}
        planName={plan.name}
        canEdit={canEdit(ctx)}
        photoCount={photoCount}
        action={prepareExportAction}
      />
    </div>
  );
}
