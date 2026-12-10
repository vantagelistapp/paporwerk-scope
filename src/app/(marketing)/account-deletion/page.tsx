import Link from "next/link";
import type { Metadata } from "next";
import { Check, CheckCircle2, Mail, Smartphone, X } from "lucide-react";
import { Container, PageIntro } from "@/components/marketing/primitives";
import { pageMeta } from "@/components/marketing/seo";
import { buttonClass } from "@/components/ui/button";
import { DELETION_KEEPS, DELETION_REMOVES } from "@/lib/account-deletion";

export const metadata: Metadata = pageMeta(
  "/account-deletion",
  "Delete your account",
  "How to delete your PAPORWERK Scope account and its data, in the app or by request, and what is deleted and kept.",
);

/**
 * Public "how to delete your account" page: the URL for Google Play Console's account-deletion field
 * and App Store review notes. Also the landing page after an in-app deletion (?deleted=1|company).
 */
export default async function AccountDeletionPage({ searchParams }: { searchParams: Promise<{ deleted?: string }> }) {
  const { deleted } = await searchParams;
  const email = process.env.NEXT_PUBLIC_SUPPORT_EMAIL?.trim();
  return (
    <>
      <PageIntro eyebrow="Your data" title="Delete your account">
        <p>You can delete your PAPORWERK Scope account at any time, in the app or on the web. Deleting is permanent.</p>
      </PageIntro>
      <Container className="max-w-3xl space-y-10 py-12 sm:py-16">
        {deleted && (
          <div role="status" data-testid="account-deleted" className="flex gap-3 rounded-2xl border border-success/30 bg-success-soft px-5 py-4 text-[15px] text-text">
            <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-success" />
            <div>
              <p className="font-semibold">Your account has been deleted.</p>
              <p className="mt-1 text-muted">
                You&apos;ve been signed out on every device.{deleted === "company" ? " Your company's files are being removed from storage now; that finishes within a few minutes." : ""} Thanks for using Scope.
              </p>
              <Link href="/welcome" className={buttonClass("secondary", "md", "mt-4")}>Done</Link>
            </div>
          </div>
        )}

        <section aria-labelledby="in-app">
          <h2 id="in-app" className="flex items-center gap-2 text-xl font-semibold"><Smartphone className="size-5 text-brand" aria-hidden /> In the app or on the web</h2>
          <ol className="mt-4 list-decimal space-y-2 pl-6 text-[16px] leading-relaxed text-muted marker:text-text">
            <li><Link href="/login" className="font-medium text-brand underline underline-offset-2">Sign in</Link> with the account you want to delete.</li>
            <li>Open <strong className="font-semibold text-text">More → Account → Delete account</strong>.</li>
            <li>Check what happens to each company you belong to. If you&apos;re the only owner of a company that has other members, make someone else the owner first, or choose to delete that company too.</li>
            <li>Confirm with your password (or a fresh Apple / Google sign-in), type <span className="font-mono font-semibold text-text">DELETE</span>, and tap <strong className="font-semibold text-text">Delete my account</strong>.</li>
          </ol>
          <p className="mt-3 text-[15px] text-muted">Deletion happens immediately. Stored photos, voice notes and PDFs are removed from storage within minutes.</p>
        </section>

        <section aria-labelledby="request">
          <h2 id="request" className="flex items-center gap-2 text-xl font-semibold"><Mail className="size-5 text-brand" aria-hidden /> Can&apos;t sign in?</h2>
          {email ? (
            <p className="mt-3 text-[16px] leading-relaxed text-muted">
              Email <a href={`mailto:${email}?subject=${encodeURIComponent("Delete my account")}`} className="font-medium text-brand underline underline-offset-2">{email}</a> from the
              address on your account with the subject “Delete my account”. We confirm that the address is yours, then delete the account exactly as above within 30 days and
              reply when it&apos;s done.
            </p>
          ) : (
            <p className="mt-3 text-[16px] leading-relaxed text-muted">
              Ask your company&apos;s owner or admin to create a password reset link for you under More → Team, sign in, and delete the account as above. If you&apos;re the owner,
              use “Forgot password?” on the <Link href="/login" className="font-medium text-brand underline underline-offset-2">sign-in page</Link> or contact us through{" "}
              <Link href="/support" className="font-medium text-brand underline underline-offset-2">Support</Link>.
            </p>
          )}
        </section>

        <section aria-labelledby="removed" className="rounded-2xl border border-border bg-surface p-6">
          <h2 id="removed" className="text-lg font-semibold">What&apos;s deleted</h2>
          <ul className="mt-4 space-y-3 text-[15px]">
            {DELETION_REMOVES.map((t) => <li key={t} className="flex gap-2.5"><X className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden /><span>{t}</span></li>)}
          </ul>
        </section>

        <section aria-labelledby="kept" className="rounded-2xl border border-border bg-surface p-6">
          <h2 id="kept" className="text-lg font-semibold">What&apos;s kept, and why</h2>
          <ul className="mt-4 space-y-3 text-[15px] text-muted">
            {DELETION_KEEPS.map((t) => <li key={t} className="flex gap-2.5"><Check className="mt-0.5 size-4 shrink-0 text-subtle" aria-hidden /><span>{t}</span></li>)}
          </ul>
        </section>

        <section aria-labelledby="partial">
          <h2 id="partial" className="text-lg font-semibold">Delete some data, keep the account</h2>
          <p className="mt-3 text-[16px] leading-relaxed text-muted">
            Export anything you need from More → Export data at any time. You can delete individual photos and voice notes on a project; to have whole projects or other
            data removed while keeping your account, contact us through <Link href="/support" className="font-medium text-brand underline underline-offset-2">Support</Link>. More detail is in our{" "}
            <Link href="/privacy#deletion" className="font-medium text-brand underline underline-offset-2">privacy policy</Link>.
          </p>
        </section>
      </Container>
    </>
  );
}
