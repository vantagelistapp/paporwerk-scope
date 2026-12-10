import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronDown, ChevronRight, Download, FileSignature, FileSpreadsheet, FileText, History, Info, MessageSquareText, Printer, Receipt, Share2, Upload } from "lucide-react";
import { getEstimateView } from "@/server/services/estimate-flow";
import { EstimateStatusBadge } from "@/components/invoices/status-badge";
import { EstimateResponseControls } from "@/components/invoices/estimate-response";
import { RESPONSE_METHOD_LABELS, type ResponseMethod } from "@/lib/invoicing/estimate-status";
import { clearEstimateResponseAction, markEstimateSentAction, recordEstimateResponseAction } from "@/app/app/invoices/actions";
import { LinkButton, cn } from "@/components/ui";
import { DocumentView } from "@/components/documents/document-view";
import { RevisionStatusBadge } from "@/components/documents/document-list";
import { RevisionActions } from "@/components/documents/revision-actions";
import { ShareManager } from "@/components/documents/share-manager";
import { PdfPager } from "@/components/documents/pdf-pager";
import { ScreenBar } from "@/components/documents/screen-bar";
import { fmtDate, fmtDateTime } from "@/components/documents/format";
import { requirePermission } from "@/server/auth/session";
import { can, canEdit } from "@/server/context";
import { AppError } from "@/server/errors";
import { approvalWarnings, getDocument, getRevision, signSnapshotMedia } from "@/server/services/documents";
import { listAcknowledgments, listShareLinks } from "@/server/services/sharing";
import { listSignatureRequests } from "@/server/services/signatures";
import { SignatureManager } from "@/components/esign/signature-manager";
import { Badge } from "@/components/ui";
import { planFor } from "@/lib/plans";
import { ACK_RESPONSE_LABELS, type AckResponse } from "@/lib/contracts/document";
import { DOCUMENT_KIND_META, type DocumentKind } from "@/lib/contracts/domain";
import { approveRevisionAction, createShareLinkAction, regenerateAction, requestSignatureAction, resendSignatureAction, revokeShareLinkAction, revokeSignatureAction, revokeSignedLinkAction } from "./actions";

export async function generateMetadata({ params }: { params: Promise<{ docId: string }> }) {
  const { docId } = await params;
  const ctx = (await requirePermission("documents.view")).ctx;
  try {
    const { document } = await getDocument(ctx, docId);
    return { title: `${document.number} · ${document.title}` };
  } catch {
    return { title: "Report" };
  }
}

function Panel({ icon, title, description, children, className }: { icon: React.ReactNode; title: string; description?: string; children: React.ReactNode; className?: string }) {
  return (
    <section className={cn("rounded-2xl border border-border bg-surface p-4 sm:p-5", className)}>
      <div className="mb-3 flex items-start gap-3">
        <span className="mt-0.5 text-muted [&>svg]:size-5">{icon}</span>
        <div className="min-w-0">
          <h2 className="text-[15px] font-semibold text-text">{title}</h2>
          {description ? <p className="mt-0.5 text-sm text-muted">{description}</p> : null}
        </div>
      </div>
      {children}
    </section>
  );
}

function Fold({ icon, title, meta, children, open }: { icon: React.ReactNode; title: string; meta?: string; children: React.ReactNode; open?: boolean }) {
  return (
    <details className="group rounded-2xl border border-border bg-surface" open={open}>
      <summary className="flex min-h-14 cursor-pointer list-none items-center gap-3 px-4 py-3 sm:px-5 [&::-webkit-details-marker]:hidden">
        <span className="text-muted [&>svg]:size-5">{icon}</span>
        <span className="flex-1 text-[15px] font-semibold">{title}</span>
        {meta ? <span className="text-sm text-muted">{meta}</span> : null}
        <ChevronDown className="size-5 text-subtle transition-transform group-open:rotate-180" />
      </summary>
      <div className="border-t border-border px-4 py-4 sm:px-5">{children}</div>
    </details>
  );
}

const chip = "inline-flex h-11 items-center gap-2 rounded-xl border border-border bg-surface px-3.5 text-sm font-medium hover:bg-surface-2";

export default async function DocumentPage({ params, searchParams }: { params: Promise<{ docId: string }>; searchParams: Promise<{ rev?: string }> }) {
  const { docId } = await params;
  const { rev } = await searchParams;
  const ctx = (await requirePermission("documents.view")).ctx;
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
  const [links, acks, sigs, estimate] = await Promise.all([
    listShareLinks(ctx, docId),
    listAcknowledgments(ctx, docId),
    listSignatureRequests(ctx, { documentId: docId }),
    document.kind === "estimate" && can(ctx, "invoices.view") ? getEstimateView(ctx, docId) : Promise.resolve(null),
  ]);
  const media = signSnapshotMedia(snapshot, ctx.orgId);
  const editor = canEdit(ctx);
  const latest = revisions[0];
  const isLatest = latest?.id === revision.id;
  const plan = planFor(ctx.plan);
  const warnings = approvalWarnings(snapshot);
  const shareBlocked = !plan.features.documentSharing
    ? `Customer share links are available on the Pro and Business plans (you're on ${plan.name}). You can still export the PDF and send it yourself.`
    : revision.status !== "approved"
      ? "Approve this revision to share it. Only approved revisions can be shared."
      : null;
  const signBlocked = !plan.features.clientSignatures
    ? `Client e-signatures are available on the Pro and Business plans (you're on ${plan.name}).`
    : revision.status !== "approved"
      ? revision.status === "draft"
        ? "Approve this revision to request a signature. Only approved revisions can be signed."
        : "This revision was superseded. Open the latest approved revision to request a signature."
      : null;
  const signedReq = revision.clientSignedAt ? sigs.find((x) => x.req.revisionId === revision.id && x.state === "signed") : undefined;
  const customer = snapshot.customer;
  const kindLabel = DOCUMENT_KIND_META[document.kind as DocumentKind]?.label ?? "Report";
  const omitted = snapshot.review.unconfirmedAiDescriptionsOmitted;

  return (
    <div>
      <ScreenBar
        back={`/app/projects/${project.id}/documents`}
        backLabel={`Back to ${project.name} reports`}
        title={kindLabel}
        right={
          <Link href={`/app/documents/${docId}/export?rev=${revision.revision}`} aria-label="Export" className="-mr-2 flex size-11 items-center justify-center rounded-full text-text hover:bg-surface-2">
            <Upload className="size-5" />
          </Link>
        }
      />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_380px] lg:items-start">
        <div className="min-w-0 space-y-4">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h2 className="min-w-0 flex-1 truncate text-[15px] font-semibold text-text">{document.title}</h2>
            <span className="font-mono text-xs text-muted">{revision.revisionCode}</span>
            <RevisionStatusBadge status={revision.status} />
            {revision.clientSignedAt ? (
              <Badge tone="success">
                <FileSignature className="size-3" /> Client-signed
              </Badge>
            ) : null}
          </div>
          {!isLatest ? (
            <p className="flex items-center gap-2 rounded-xl border border-border bg-surface-2 px-3 py-2 text-sm text-muted">
              <Info className="size-4 shrink-0" /> Viewing an earlier revision.{" "}
              <Link href={`/app/documents/${docId}`} className="font-medium text-brand">
                Go to Rev {latest?.revision}
              </Link>
            </p>
          ) : null}

          <PdfPager
            key={`${revision.id}:${revision.pdfSha256 ?? ""}`}
            src={`/api/documents/${revision.id}/pdf?inline=1`}
            title={`${document.title}, ${revision.revisionCode}`}
            fallback={<DocumentView snapshot={snapshot} status={revision.status} snapshotSha256={revision.snapshotSha256} media={media} />}
          />

          <LinkButton href={`/app/documents/${docId}/export?rev=${revision.revision}`} size="xl" className="w-full rounded-2xl">
            <Upload className="size-5" /> Export
          </LinkButton>
          <div className="flex flex-wrap justify-center gap-2">
            <a href={`/api/documents/${revision.id}/pdf`} className={chip}>
              <Download className="size-4 text-muted" /> PDF
            </a>
            {signedReq ? (
              <a href={`/api/signatures/${signedReq.req.id}/pdf`} className={chip}>
                <FileSignature className="size-4 text-success" /> Signed PDF
              </a>
            ) : null}
            <a href={`/api/documents/${revision.id}/docx`} className={chip}>
              <FileText className="size-4 text-muted" /> DOCX
            </a>
            <a href={`/api/documents/${revision.id}/csv`} className={chip}>
              <FileSpreadsheet className="size-4 text-muted" /> CSV
            </a>
            <Link href={`/app/documents/${docId}/print?rev=${revision.revision}`} className={chip}>
              <Printer className="size-4 text-muted" /> Print
            </Link>
          </div>
          {revision.status === "draft" ? (
            <p className="text-center text-xs text-muted">Draft exports carry a DRAFT watermark. Approve the revision before sending it to a customer.</p>
          ) : null}
        </div>

        <aside className="space-y-3">
          {editor ? (
            <Panel
              icon={<History />}
              title={revision.status === "draft" ? "Review & approve" : revision.status === "approved" ? "Approved" : "Superseded"}
              description={
                revision.clientSignedAt
                  ? `Client-signed ${fmtDate(revision.clientSignedAt.toISOString())} and locked. Regenerating creates a new revision that needs a new signature.`
                  : revision.status === "approved"
                  ? `Frozen${revision.approvedAt ? ` since ${fmtDate(revision.approvedAt.toISOString())}` : ""}. Regenerate to create a new revision from current project data.`
                  : revision.status === "superseded"
                    ? "A newer approved revision exists. This one stays frozen as it was."
                    : "Nothing reaches a customer until you approve. Approving freezes this revision exactly as shown."
              }
            >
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
              {omitted > 0 && revision.status === "draft" ? (
                <p className="mt-3 text-sm text-muted">
                  {omitted} AI photo description{omitted === 1 ? " was" : "s were"} left out because {omitted === 1 ? "it hasn't" : "they haven't"} been confirmed.
                </p>
              ) : null}
            </Panel>
          ) : null}

          {estimate ? (
            <Panel
              icon={<Receipt />}
              title="Estimate status"
              description={
                estimate.state.status === "accepted"
                  ? `Accepted${estimate.state.respondedAt ? ` ${fmtDate(estimate.state.respondedAt.toISOString())}` : ""}${estimate.state.responseMethod ? ` · ${RESPONSE_METHOD_LABELS[estimate.state.responseMethod as ResponseMethod | "signature"] ?? estimate.state.responseMethod}` : ""}. You can invoice against it.`
                  : estimate.state.status === "declined"
                    ? "The client declined this estimate."
                    : estimate.state.status === "expired"
                      ? `Expired${estimate.state.validUntil ? ` ${fmtDate(estimate.state.validUntil.toISOString())}` : ""}. Regenerate it to send a fresh revision.`
                      : estimate.state.status === "sent"
                        ? `Sent${estimate.state.issuedAt ? ` ${fmtDate(estimate.state.issuedAt.toISOString())}` : ""}${estimate.state.validUntil ? ` · valid until ${fmtDate(estimate.state.validUntil.toISOString())}` : ""}. Request an e-signature below, or record the client's answer.`
                        : estimate.approved
                          ? "Approved and ready. Send it: share a link or request an e-signature below, or mark it sent if you delivered the PDF yourself."
                          : "Approve this estimate first, then send it to the client."
              }
            >
              <div className="space-y-3" data-testid="estimate-status-panel">
                <EstimateStatusBadge status={estimate.state.status} ready={estimate.state.readyToSend} />
                {can(ctx, "documents.approve") && estimate.state.responseMethod !== "signature" && (!(estimate.state.status === "accepted" || estimate.state.status === "declined") || estimate.document.clientResponse) ? (
                  <EstimateResponseControls
                    projectId={project.id}
                    documentId={docId}
                    status={estimate.state.status}
                    approved={!!estimate.approved}
                    signed={false}
                    manual={!!estimate.document.clientResponse}
                    issued={!!estimate.state.issuedAt}
                    actions={{ markSent: markEstimateSentAction, record: recordEstimateResponseAction, clear: clearEstimateResponseAction }}
                  />
                ) : null}
                <Link href={`/app/projects/${project.id}/invoices`} className="flex min-h-11 items-center gap-2 text-sm font-medium text-brand" data-testid="estimate-to-invoices">
                  {estimate.state.status === "accepted" ? "Create an invoice" : "Estimates & invoices"} <ChevronRight className="size-4" />
                </Link>
              </div>
            </Panel>
          ) : null}

          <Panel icon={<FileSignature />} title="Client signature" description="The client signs this exact revision on their phone. No account needed.">
            <SignatureManager
              docId={docId}
              revisionId={revision.id}
              revisionCode={revision.revisionCode}
              docLabel={`${kindLabel} ${revision.revisionCode}`}
              orgName={snapshot.org.name}
              canEdit={editor}
              requestable={!signBlocked && !revision.clientSignedAt}
              blockedReason={signBlocked}
              defaults={{ signerName: customer?.name ?? "", signerEmail: customer?.email ?? "", signerPhone: customer?.phone ?? "" }}
              rows={sigs.map((x) => ({
                id: x.req.id,
                state: x.state,
                revisionCode: x.revisionCode,
                signerName: x.req.signerName,
                signerEmail: x.req.signerEmail,
                signerPhone: x.req.signerPhone,
                createdAt: x.req.createdAt.toISOString(),
                createdByName: x.createdByName,
                linkIssuedAt: x.req.linkIssuedAt.toISOString(),
                expiresAt: x.req.expiresAt?.toISOString() ?? null,
                firstViewedAt: x.req.firstViewedAt?.toISOString() ?? null,
                lastViewedAt: x.req.lastViewedAt?.toISOString() ?? null,
                viewCount: x.req.viewCount,
                signedAt: x.req.signedAt?.toISOString() ?? null,
                declinedAt: x.req.declinedAt?.toISOString() ?? null,
                declineReason: x.req.declineReason,
                typedName: x.req.typedName,
                signerIp: x.req.signerIp,
                signedPdfSha256: x.req.signedPdfSha256,
                snapshotSha256: x.req.snapshotSha256,
                publicLinkActive: x.req.publicLinkActive,
                publicAccessUntil: x.req.publicAccessUntil?.toISOString() ?? null,
              }))}
              requestAction={requestSignatureAction}
              resendAction={resendSignatureAction}
              revokeAction={revokeSignatureAction}
              endLinkAction={revokeSignedLinkAction}
            />
          </Panel>

          <Panel icon={<Share2 />} title="Share with customer" description="Read-only link. No sign-in needed. Revocable at any time.">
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
          </Panel>

          <Fold icon={<History />} title="Revision history" meta={`${revisions.length}`} open={revisions.length > 1}>
            <p className="mb-2 text-sm text-muted">Approved revisions are frozen. Regenerating creates a new revision.</p>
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
                      <span className="flex items-center gap-1.5">
                        {r.clientSignedAt ? <Badge tone="success">Signed</Badge> : null}
                        <RevisionStatusBadge status={r.status} />
                      </span>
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
          </Fold>

          <Fold icon={<MessageSquareText />} title="Customer responses" meta={acks.length ? `${acks.length}` : "None"} open={acks.length > 0}>
            <p className="mb-3 text-sm text-muted">Records of customer review. Not contract signatures.</p>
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
          </Fold>
        </aside>
      </div>
    </div>
  );
}
