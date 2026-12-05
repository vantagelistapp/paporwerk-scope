import Link from "next/link";
import { notFound } from "next/navigation";
import { Download, FileSpreadsheet, Printer } from "lucide-react";
import { Card, CardBody, CardHeader, LinkButton, PageHeader, cn } from "@/components/ui";
import { DocumentView } from "@/components/documents/document-view";
import { RevisionStatusBadge } from "@/components/documents/document-list";
import { RevisionActions } from "@/components/documents/revision-actions";
import { ShareManager } from "@/components/documents/share-manager";
import { fmtDateTime } from "@/components/documents/format";
import { requireCtx } from "@/server/auth/session";
import { canEdit } from "@/server/context";
import { AppError } from "@/server/errors";
import { approvalWarnings, getDocument, getRevision, signSnapshotMedia } from "@/server/services/documents";
import { listAcknowledgments, listShareLinks } from "@/server/services/sharing";
import { planFor } from "@/lib/plans";
import { ACK_RESPONSE_LABELS, type AckResponse } from "@/lib/contracts/document";
import { approveRevisionAction, createShareLinkAction, regenerateAction, revokeShareLinkAction } from "./actions";

export async function generateMetadata({ params }: { params: Promise<{ docId: string }> }) {
  const { docId } = await params;
  const ctx = await requireCtx();
  try {
    const { document } = await getDocument(ctx, docId);
    return { title: `${document.number} · ${document.title}` };
  } catch {
    return { title: "Document" };
  }
}

export default async function DocumentPage({ params, searchParams }: { params: Promise<{ docId: string }>; searchParams: Promise<{ rev?: string }> }) {
  const { docId } = await params;
  const { rev } = await searchParams;
  const ctx = await requireCtx();
  let data: Awaited<ReturnType<typeof getDocument>>;
  let sel: Awaited<ReturnType<typeof getRevision>>;
  try {
    data = await getDocument(ctx, docId);
    sel = await getRevision(ctx, docId, rev && /^\d{1,6}$/.test(rev) ? Number(rev) : null);
  } catch (e) {
    if (e instanceof AppError && e.code === "not_found") notFound();
    throw e;
  }
  const { document, project, revisions } = data;
  const { revision, snapshot } = sel;
  const [links, acks] = await Promise.all([listShareLinks(ctx, docId), listAcknowledgments(ctx, docId)]);
  const media = signSnapshotMedia(snapshot, ctx.orgId);
  const editor = canEdit(ctx);
  const latest = revisions[0];
  const isLatest = latest?.id === revision.id;
  const plan = planFor(ctx.plan);
  const warnings = approvalWarnings(snapshot);
  const shareBlocked = !plan.features.documentSharing
    ? `Customer share links are available on the Pro and Business plans (you're on ${plan.name}). You can still download and send the PDF yourself.`
    : revision.status !== "approved"
      ? "Approve this revision to share it. Only approved revisions can be shared."
      : null;

  return (
    <div>
      <PageHeader
        back={{ href: `/app/projects/${project.id}/documents`, label: project.name }}
        title={document.title}
        subtitle={
          <span className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-sm">{revision.revisionCode}</span>
            <RevisionStatusBadge status={revision.status} />
            {!isLatest ? <span className="text-sm">· viewing an earlier revision</span> : null}
          </span>
        }
      />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="min-w-0 space-y-4">
          <div className="flex flex-wrap gap-2">
            <a href={`/api/documents/${revision.id}/pdf`} className="inline-flex h-11 items-center gap-2 rounded-xl border border-border bg-surface px-4 text-[15px] font-medium shadow-card hover:bg-surface-2">
              <Download className="size-4" /> PDF
            </a>
            <LinkButton variant="secondary" href={`/app/documents/${docId}/print?rev=${revision.revision}`}>
              <Printer className="size-4" /> Print
            </LinkButton>
            <a href={`/api/documents/${revision.id}/csv`} className="inline-flex h-11 items-center gap-2 rounded-xl border border-border bg-surface px-4 text-[15px] font-medium shadow-card hover:bg-surface-2">
              <FileSpreadsheet className="size-4" /> CSV
            </a>
          </div>
          {editor ? (
            <RevisionActions
              docId={docId}
              revisionId={revision.id}
              canApprove={isLatest && revision.status === "draft"}
              canRegenerate={true}
              warnings={revision.status === "draft" ? warnings : []}
              needsReviewCount={snapshot.review.itemsNeedingReview}
              approveAction={approveRevisionAction}
              regenerateAction={regenerateAction}
            />
          ) : null}
          {snapshot.review.unconfirmedAiDescriptionsOmitted > 0 && revision.status === "draft" ? (
            <p className="text-sm text-muted">
              {snapshot.review.unconfirmedAiDescriptionsOmitted} AI photo description{snapshot.review.unconfirmedAiDescriptionsOmitted === 1 ? " was" : "s were"} left out because {snapshot.review.unconfirmedAiDescriptionsOmitted === 1 ? "it hasn't" : "they haven't"} been confirmed.
            </p>
          ) : null}
          <DocumentView snapshot={snapshot} status={revision.status} snapshotSha256={revision.snapshotSha256} media={media} />
        </div>

        <aside className="space-y-4">
          <Card>
            <CardHeader title="Revisions" description="Approved revisions are frozen. Regenerating creates a new revision." />
            <CardBody>
              <ol className="space-y-1">
                {revisions.map((r) => (
                  <li key={r.id}>
                    <Link
                      href={`/app/documents/${docId}?rev=${r.revision}`}
                      className={cn("block rounded-xl px-3 py-2.5 hover:bg-surface-2", r.id === revision.id && "bg-brand-soft hover:bg-brand-soft")}
                      aria-current={r.id === revision.id ? "page" : undefined}
                    >
                      <span className="flex items-center justify-between gap-2">
                        <span className="text-[15px] font-medium">Rev {r.revision}</span>
                        <RevisionStatusBadge status={r.status} />
                      </span>
                      {r.changeSummary ? <span className="mt-0.5 block text-sm text-text">{r.changeSummary}</span> : null}
                      <span className="mt-0.5 block text-xs text-muted">
                        {fmtDateTime(r.createdAt.toISOString())}
                        {r.approvedAt ? ` · approved ${fmtDateTime(r.approvedAt.toISOString())}${r.approvedByName ? ` by ${r.approvedByName}` : ""}` : ""}
                      </span>
                      <span className="mt-0.5 block font-mono text-[11px] text-subtle" title={`Snapshot SHA-256 ${r.snapshotSha256}${r.pdfSha256 ? `\nPDF SHA-256 ${r.pdfSha256}` : ""}`}>
                        sha256 {r.snapshotSha256.slice(0, 12)}
                      </span>
                    </Link>
                  </li>
                ))}
              </ol>
            </CardBody>
          </Card>

          <Card>
            <CardHeader title="Share with customer" description="Read-only link. No sign-in needed. Revocable at any time." />
            <CardBody>
              <ShareManager
                docId={docId}
                revisionId={revision.id}
                revisionCode={revision.revisionCode}
                shareable={!shareBlocked}
                blockedReason={shareBlocked}
                canEdit={editor}
                links={links.map((l) => ({
                  id: l.link.id,
                  revisionCode: l.revisionCode,
                  state: l.state,
                  allowAcknowledgment: l.link.allowAcknowledgment,
                  expiresAt: l.link.expiresAt?.toISOString() ?? null,
                  viewCount: l.link.viewCount,
                  lastViewedAt: l.link.lastViewedAt?.toISOString() ?? null,
                  createdAt: l.link.createdAt.toISOString(),
                  createdByName: l.createdByName,
                  ackCount: l.ackCount,
                }))}
                createAction={createShareLinkAction}
                revokeAction={revokeShareLinkAction}
              />
            </CardBody>
          </Card>

          <Card>
            <CardHeader title="Acknowledgments" description="Records of customer review. Not contract signatures." />
            <CardBody>
              {acks.length ? (
                <ul className="space-y-3">
                  {acks.map((a) => (
                    <li key={a.id} className="rounded-xl border border-border p-3 text-sm">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-medium">{a.signerName}</span>
                        <span className={cn("text-xs font-medium", a.response === "acknowledged" ? "text-success" : a.response === "declined" ? "text-danger" : "text-info")}>
                          {ACK_RESPONSE_LABELS[a.response as AckResponse] ?? a.response}
                        </span>
                      </div>
                      <p className="text-xs text-muted">
                        {a.revisionCode} · {fmtDateTime(a.createdAt.toISOString())}
                        {a.signerEmail ? ` · ${a.signerEmail}` : ""}
                        {a.ip ? ` · IP ${a.ip}` : ""}
                      </p>
                      <blockquote className="mt-2 border-l-2 border-border pl-2.5 text-[13px] text-muted">“{a.statementShown}”</blockquote>
                      {a.comment ? <p className="mt-2 whitespace-pre-line">{a.comment}</p> : null}
                      <p className="mt-1 font-mono text-[11px] text-subtle">content sha256 {a.snapshotSha256.slice(0, 12)}</p>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted">No responses yet.</p>
              )}
            </CardBody>
          </Card>
        </aside>
      </div>
    </div>
  );
}
