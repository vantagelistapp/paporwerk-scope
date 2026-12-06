import type { Metadata } from "next";
import { headers } from "next/headers";
import { Download, FileText, FileWarning, Info, ShieldCheck } from "lucide-react";
import { DocumentView } from "@/components/documents/document-view";
import { AcknowledgmentForm } from "@/components/documents/ack-form";
import { buttonClass } from "@/components/ui/button";
import { rateLimit } from "@/server/auth/rate-limit";
import { ipFromHeaders } from "@/server/auth/ip";
import { recordShareView, sharedPdfUrl } from "@/server/services/sharing";
import { signSnapshotMedia } from "@/server/services/documents";
import { ACK_RESPONSE_LABELS, type AckResponse } from "@/lib/contracts/document";
import { submitAcknowledgmentAction } from "./actions";

export const metadata: Metadata = {
  title: "Shared document",
  robots: { index: false, follow: false, nocache: true, googleBot: { index: false, follow: false } },
  referrer: "no-referrer",
};

function Message({ icon, title, body }: { icon: React.ReactNode; title: string; body: string }) {
  return (
    <main className="hero-backdrop flex min-h-dvh w-full flex-col items-center justify-center px-6 text-center">
      <div className="relative mx-auto w-full max-w-sm rounded-2xl border border-border bg-surface/90 px-6 py-8 shadow-pop">
        <div className="mx-auto mb-4 flex size-14 items-center justify-center rounded-2xl border border-border bg-surface-2 text-muted [&>svg]:size-7">{icon}</div>
        <h1 className="text-xl font-semibold">{title}</h1>
        <p className="mt-2 text-[15px] text-muted">{body}</p>
      </div>
    </main>
  );
}

export default async function SharePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const h = await headers();
  const ip = ipFromHeaders(h);
  if (!(await rateLimit(`share-view:${ip ?? "unknown"}`, 60, 60_000)))
    return <Message icon={<Info />} title="Too many requests" body="Please wait a minute and reload the page." />;

  const r = await recordShareView(token, { ip, userAgent: h.get("user-agent") });
  if (r.state === "not_found") return <Message icon={<FileWarning />} title="Link not found" body="This link is not valid. Check that you copied the whole address, or ask the sender for a new link." />;
  if (r.state !== "ok")
    return r.state === "revoked" ? (
      <Message icon={<FileWarning />} title="This link was revoked" body={`${r.orgName} has withdrawn this link. Contact them for the current version of the document.`} />
    ) : (
      <Message icon={<FileWarning />} title="This link has expired" body={`Ask ${r.orgName} to send you a new link.`} />
    );

  const media = signSnapshotMedia(r.snapshot, r.org.id);
  let pdfUrl: string | null = null;
  try {
    pdfUrl = await sharedPdfUrl(r);
  } catch {
    pdfUrl = null;
  }
  const s = r.snapshot;

  return (
    <div className="min-h-dvh bg-bg">
      <header className="sticky top-0 z-10 border-b border-border bg-bg/90 backdrop-blur">
        <div className="mx-auto flex max-w-[920px] items-center gap-3 px-4 py-3 sm:px-6">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-border bg-surface-2 text-brand">
            <FileText className="size-5" strokeWidth={1.75} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[15px] font-semibold text-text">{r.org.name}</div>
            <div className="truncate text-[13px] text-muted">
              {s.kindLabel} · {r.revision.revisionCode}
            </div>
          </div>
          {pdfUrl ? (
            <a href={pdfUrl} className={buttonClass("primary", "md", "rounded-xl")}>
              <Download className="size-4" /> <span className="hidden sm:inline">Download</span> PDF
            </a>
          ) : null}
        </div>
      </header>
      <main className="mx-auto w-full max-w-[920px] space-y-5 px-3 py-5 sm:px-6 sm:py-8">
        {r.newerApproved ? (
          <div className="flex gap-3 rounded-xl border border-warning/30 bg-warning-soft px-4 py-3 text-sm" role="status">
            <Info className="mt-0.5 size-4 shrink-0 text-warning" />
            <span>
              A newer revision of this document has been issued ({r.newerApproved.revisionCode}). You are viewing {r.revision.revisionCode}. Ask {r.org.name} for a link to the latest revision.
            </span>
          </div>
        ) : null}

        <DocumentView snapshot={s} status={r.revision.status} snapshotSha256={r.revision.snapshotSha256} media={media} className="shadow-pop" />

        {r.link.allowAcknowledgment ? (
          <section className="rounded-2xl border border-border bg-surface p-5 sm:p-6" aria-labelledby="ack-title">
            <h2 id="ack-title" className="flex items-center gap-2 text-lg font-semibold">
              <ShieldCheck className="size-5 text-brand" /> Record your review
            </h2>
            <p className="mt-1 text-sm text-muted">An acknowledgment records that you reviewed this revision. It is not a contract signature.</p>
            {r.finalAck ? (
              <p className="mt-3 text-[15px] text-muted">
                {r.finalAck.signerName} responded “{ACK_RESPONSE_LABELS[r.finalAck.response as AckResponse] ?? r.finalAck.response}” on {r.finalAck.createdAt.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" })}. Contact {r.org.name} if anything has changed.
              </p>
            ) : r.canAcknowledge ? (
              <div className="mt-4">
                <AcknowledgmentForm token={token} revisionCode={r.revision.revisionCode} snapshotSha256={r.revision.snapshotSha256} action={submitAcknowledgmentAction} />
              </div>
            ) : (
              <p className="mt-3 text-[15px] text-muted">Responses are closed for this revision.</p>
            )}
          </section>
        ) : null}

        <p className="pb-8 text-center text-xs text-subtle">
          Shared securely by {r.org.name} · Content fingerprint {r.revision.snapshotSha256.slice(0, 12)}
        </p>
      </main>
    </div>
  );
}
