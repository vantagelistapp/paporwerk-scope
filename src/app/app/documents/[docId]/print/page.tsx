import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import { DocumentView } from "@/components/documents/document-view";
import { PrintButton } from "@/components/documents/print-button";
import { requirePermission } from "@/server/auth/session";
import { AppError } from "@/server/errors";
import { getRevision, signSnapshotMedia } from "@/server/services/documents";

export const metadata = { title: "Print document", robots: { index: false, follow: false } };

export default async function PrintDocumentPage({ params, searchParams }: { params: Promise<{ docId: string }>; searchParams: Promise<{ rev?: string; auto?: string }> }) {
  const { docId } = await params;
  const { rev, auto } = await searchParams;
  const ctx = (await requirePermission("documents.view")).ctx;
  let sel: Awaited<ReturnType<typeof getRevision>>;
  try {
    sel = await getRevision(ctx, docId, rev && /^\d{1,6}$/.test(rev) ? Number(rev) : null);
  } catch (e) {
    if (e instanceof AppError && e.code === "not_found") notFound();
    throw e;
  }
  const { revision, snapshot } = sel;
  return (
    <div className="mx-auto max-w-[880px]">
      <style>{`@page { size: letter; margin: 0.6in; } @media print { body { background: white; } main { padding: 0 !important; max-width: none !important; } .doc-view { font-size: 11pt; } }`}</style>
      <div className="no-print mb-4 flex items-center justify-between gap-3">
        <Link href={`/app/documents/${docId}?rev=${revision.revision}`} className="-ml-1 inline-flex h-11 items-center gap-1 rounded-lg pr-2 text-sm text-muted hover:text-text">
          <ChevronLeft className="size-4" /> {revision.revisionCode}
        </Link>
        <PrintButton auto={auto !== "0"} />
      </div>
      <DocumentView snapshot={snapshot} status={revision.status} snapshotSha256={revision.snapshotSha256} media={signSnapshotMedia(snapshot, ctx.orgId)} />
    </div>
  );
}
