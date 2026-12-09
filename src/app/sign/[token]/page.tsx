import type { Metadata } from "next";
import { headers } from "next/headers";
import { CalendarClock, CheckCircle2, Download, FileSignature, FileText, FileWarning, Info, XCircle } from "lucide-react";
import { DocumentView } from "@/components/documents/document-view";
import { SigningFlow } from "@/components/esign/signing-flow";
import { buttonClass } from "@/components/ui/button";
import { rateLimit } from "@/server/auth/rate-limit";
import { ipFromHeaders } from "@/server/auth/ip";
import { signSnapshotMedia } from "@/server/services/documents";
import { SIGNED_PUBLIC_ACCESS_DAYS, resolveSignature, signerOriginalPdfUrl, signerPdfUrl } from "@/server/services/signatures";
import { ESIGN_CONSENT_STATUS } from "@/lib/contracts/esign";
import { declineSignatureAction, recordSignatureViewAction, signDocumentAction } from "./actions";
import { ViewBeacon } from "./view-beacon";

export const metadata: Metadata = {
  title: "Review & sign",
  robots: { index: false, follow: false, nocache: true, googleBot: { index: false, follow: false } },
  referrer: "no-referrer",
};

function Message({ icon, title, body, tone = "muted" }: { icon: React.ReactNode; title: string; body: string; tone?: "muted" | "danger" }) {
  return (
    <main className="hero-backdrop flex min-h-dvh w-full flex-col items-center justify-center px-6 text-center">
      <div className="relative mx-auto w-full max-w-sm rounded-2xl border border-border bg-surface/90 px-6 py-8 shadow-pop">
        <div className={`mx-auto mb-4 flex size-14 items-center justify-center rounded-2xl border border-border bg-surface-2 [&>svg]:size-7 ${tone === "danger" ? "text-danger" : "text-muted"}`}>{icon}</div>
        <h1 className="text-xl font-semibold">{title}</h1>
        <p className="mt-2 text-[15px] text-muted">{body}</p>
      </div>
    </main>
  );
}

const fmtLong = (d: Date) => d.toLocaleString("en-US", { month: "long", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" });

export default async function SignPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const h = await headers();
  const ip = ipFromHeaders(h);
  if (!(await rateLimit(`sign-view:${ip ?? "unknown"}`, 60, 60_000))) return <Message icon={<Info />} title="Too many requests" body="Please wait a minute and reload the page." />;

  // Read-only on GET: the "opened" event is recorded by <ViewBeacon> (client POST after interaction).
  const r = await resolveSignature(token);
  if (r.state === "not_found") return <Message icon={<FileWarning />} title="Link not found" body="This signing link is not valid. Check that you opened the whole address, or ask the sender for a new link." />;
  if (r.state === "revoked") return <Message icon={<FileWarning />} title="Request withdrawn" body={`${r.orgName} withdrew this signing request. Contact them if you expected to sign.`} />;
  if (r.state === "access_ended")
    return (
      <Message
        icon={<CheckCircle2 />}
        title="This document was signed"
        body={`Links to signed documents stay open for ${SIGNED_PUBLIC_ACCESS_DAYS} days. Ask ${r.orgName} if you need another copy.`}
      />
    );
  if (r.state === "expired") return <Message icon={<CalendarClock />} title="This link has expired" body={`Ask ${r.orgName} to send you a new signing link.`} />;
  if (r.state === "revision_changed")
    return <Message icon={<FileWarning />} title="This document was updated" body={`${r.orgName} issued a newer version after this link was sent, so it can no longer be signed. Ask them for a link to the latest version.`} />;

  const s = r.snapshot;
  const media = signSnapshotMedia(s, r.org.id);
  const [pdfUrl, signedUrl] = await Promise.all([signerOriginalPdfUrl(r), r.state === "signed" ? signerPdfUrl(r) : Promise.resolve(null)]);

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
          {r.state === "ok" ? (
            <a href="#sign" className={buttonClass("primary", "md", "rounded-xl")}>
              <FileSignature className="size-4" /> Sign
            </a>
          ) : pdfUrl ? (
            <a href={signedUrl ?? pdfUrl} className={buttonClass("secondary", "md", "rounded-xl")}>
              <Download className="size-4" /> PDF
            </a>
          ) : null}
        </div>
      </header>

      {r.state === "ok" ? <ViewBeacon token={token} recordView={recordSignatureViewAction} /> : null}
      <main className="mx-auto w-full max-w-[920px] space-y-5 px-3 py-5 sm:px-6 sm:py-8">
        {r.state === "signed" ? (
          <section className="rounded-2xl border border-success/30 bg-success-soft p-5 sm:p-6" role="status" data-testid="signed-confirmation">
            <h1 className="flex items-center gap-2 text-lg font-semibold text-success">
              <CheckCircle2 className="size-6" /> Signed
            </h1>
            <p className="mt-2 text-[15px] text-text">
              {r.request.typedName ?? r.request.signerName} signed {r.revision.revisionCode}
              {r.request.signedAt ? ` on ${fmtLong(r.request.signedAt)}` : ""}. {r.org.name} can now see your signature.
            </p>
            {signedUrl ? (
              <a href={signedUrl} className={buttonClass("primary", "lg", "mt-4 w-full rounded-2xl sm:w-auto")}>
                <Download className="size-5" /> Download signed copy
              </a>
            ) : (
              <p className="mt-3 text-sm text-muted">The signed PDF is being prepared. Reload this page in a moment to download your copy.</p>
            )}
            <p className="mt-3 text-xs text-muted">
              Keep a copy for your records. The signed PDF includes a certificate page with the signing details. This link stays open for {SIGNED_PUBLIC_ACCESS_DAYS} days after signing.
            </p>
          </section>
        ) : r.state === "declined" ? (
          <section className="rounded-2xl border border-border bg-surface p-5 sm:p-6" role="status">
            <h1 className="flex items-center gap-2 text-lg font-semibold">
              <XCircle className="size-6 text-danger" /> You declined to sign
            </h1>
            <p className="mt-2 text-[15px] text-muted">
              {r.org.name} can see that you declined{r.request.declinedAt ? ` on ${fmtLong(r.request.declinedAt)}` : ""}. Contact them if you&apos;d like to discuss changes.
            </p>
          </section>
        ) : (
          <section className="rounded-2xl border border-border bg-surface p-4 sm:p-5" data-testid="sign-intro">
            <h1 className="text-lg font-semibold">
              {r.org.name} asks you to review and sign this {s.kindLabel.toLowerCase()}
            </h1>
            <p className="mt-1 text-[15px] text-muted">
              For {r.request.signerName}. Read the document below, then sign at the bottom of the page.
              {r.request.expiresAt ? ` This link expires ${r.request.expiresAt.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}.` : ""}
            </p>
            {r.request.message ? <blockquote className="mt-3 border-l-2 border-brand pl-3 text-[15px] whitespace-pre-line text-text">{r.request.message}</blockquote> : null}
          </section>
        )}

        <DocumentView snapshot={s} status="approved" snapshotSha256={r.revision.snapshotSha256} media={media} className="shadow-pop" />

        {r.state === "ok" ? (
          <section id="sign" className="scroll-mt-20 rounded-2xl border border-border bg-surface p-5 sm:p-6" aria-labelledby="sign-title">
            <h2 id="sign-title" className="flex items-center gap-2 text-lg font-semibold">
              <FileSignature className="size-5 text-brand" /> Sign {r.revision.revisionCode}
            </h2>
            <p className="mt-1 mb-5 text-sm text-muted">Three quick steps. It takes about a minute.</p>
            <SigningFlow
              token={token}
              signerName={r.request.signerName}
              orgName={r.org.name}
              kindLabel={s.kindLabel}
              revisionCode={r.revision.revisionCode}
              snapshotSha256={r.revision.snapshotSha256}
              consentText={r.consentText}
              consentVersion={r.consentVersion}
              consentIsTemplate={ESIGN_CONSENT_STATUS === "template"}
              signAction={signDocumentAction}
              declineAction={declineSignatureAction}
            />
          </section>
        ) : null}

        <p className="pb-8 text-center text-xs text-subtle">
          Sent securely by {r.org.name} · Content fingerprint {r.revision.snapshotSha256.slice(0, 12)}
        </p>
      </main>
    </div>
  );
}
