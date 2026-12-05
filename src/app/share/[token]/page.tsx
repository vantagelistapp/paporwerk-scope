import type { Metadata } from "next";
import { headers } from "next/headers";
import { Download, FileWarning, Info } from "lucide-react";
import { DocumentView } from "@/components/documents/document-view";
import { AcknowledgmentForm } from "@/components/documents/ack-form";
import { buttonClass } from "@/components/ui/button";
import { rateLimit } from "@/server/auth/rate-limit";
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
    <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col items-center justify-center px-6 text-center">
      <div className="mb-4 text-subtle [&>svg]:size-10">{icon}</div>
      <h1 className="text-xl font-semibold">{title}</h1>
      <p className="mt-2 text-[15px] text-muted">{body}</p>
    </main>
  );
}

export default async function SharePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const h = await headers();
  const ip = h.get("x-forwarded-for")?.split(",")[0]?.trim() ?? h.get("x-real-ip") ?? null;
  if (!rateLimit(`share-view:${ip ?? "unknown"}`, 60, 60_000))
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
      <header className="border-b border-border bg-surface">
        <div className="mx-auto flex max-w-[920px] flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="min-w-0">
            <div className="truncate text-[15px] font-semibold">{r.org.name}</div>
            <div className="truncate text-sm text-muted">
              {s.kindLabel} · {r.revision.revisionCode}
            </div>
          </div>
          {pdfUrl ? (
            <a href={pdfUrl} className={buttonClass("secondary", "md")}>
              <Download className="size-4" /> Download PDF
            </a>
          ) : null}
        </div>
      </header>
      <main className="mx-auto w-full max-w-[920px] space-y-5 px-4 py-6 sm:px-6 sm:py-8">
        {r.newerApproved ? (
          <div className="flex gap-3 rounded-xl border border-warning/30 bg-warning-soft px-4 py-3 text-sm" role="status">
            <Info className="mt-0.5 size-4 shrink-0 text-warning" />
            <span>
              A newer revision of this document has been issued ({r.newerApproved.revisionCode}). You are viewing {r.revision.revisionCode}. Ask {r.org.name} for a link to the latest revision.
            </span>
          </div>
        ) : null}

        <DocumentView snapshot={s} status={r.revision.status} snapshotSha256={r.revision.snapshotSha256} media={media} />

        {r.link.allowAcknowledgment ? (
          <section className="rounded-2xl border border-border bg-surface p-5 shadow-card sm:p-6" aria-labelledby="ack-title">
            <h2 id="ack-title" className="text-lg font-semibold">
              Record your review
            </h2>
            {r.finalAck ? (
              <p className="mt-2 text-[15px] text-muted">
                {r.finalAck.signerName} responded “{ACK_RESPONSE_LABELS[r.finalAck.response as AckResponse] ?? r.finalAck.response}” on {r.finalAck.createdAt.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" })}. Contact {r.org.name} if anything has changed.
              </p>
            ) : r.canAcknowledge ? (
              <div className="mt-4">
                <AcknowledgmentForm token={token} revisionCode={r.revision.revisionCode} snapshotSha256={r.revision.snapshotSha256} action={submitAcknowledgmentAction} />
              </div>
            ) : (
              <p className="mt-2 text-[15px] text-muted">Responses are closed for this revision.</p>
            )}
          </section>
        ) : null}

        <p className="pb-6 text-center text-xs text-subtle">
          Shared securely by {r.org.name} · Content fingerprint {r.revision.snapshotSha256.slice(0, 12)}
        </p>
      </main>
    </div>
  );
}
