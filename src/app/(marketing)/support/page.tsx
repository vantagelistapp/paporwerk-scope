import Link from "next/link";
import type { Metadata } from "next";
import { BookOpen, LifeBuoy, Mail, ShieldAlert } from "lucide-react";
import { Container, PageIntro } from "@/components/marketing/primitives";
import { pageMeta } from "@/components/marketing/seo";

export const metadata: Metadata = pageMeta(
  "/support",
  "Support",
  "How to get help with PAPORWERK Scope: answers to common questions, in-app support, and how to report a problem.",
);

export default function SupportPage() {
  const email = process.env.NEXT_PUBLIC_SUPPORT_EMAIL?.trim();
  return (
    <>
      <PageIntro eyebrow="Support" title="Get help">
        <p>Most questions are answered in a minute by the FAQ. For anything else, contact us — a person reads every message.</p>
      </PageIntro>
      <Container className="py-14 sm:py-20">
        <ul className="grid gap-5 md:grid-cols-2">
          <li className="rounded-2xl border border-border bg-surface p-6">
            <Mail className="size-5 text-brand" aria-hidden />
            <h2 className="mt-4 text-lg font-semibold">Contact support</h2>
            {email ? (
              <>
                <p className="mt-2 leading-relaxed text-muted">Email us and include your account email and, if relevant, the project or document number (for example SOW-0042). Please don&apos;t send passwords.</p>
                <a href={`mailto:${email}`} className="mt-4 inline-flex min-h-11 items-center font-medium text-brand underline underline-offset-2">{email}</a>
              </>
            ) : (
              <p className="mt-2 leading-relaxed text-muted">Signed-in users: ask your company&apos;s owner or admin first; they can manage the team, reset passwords and change settings. Answers to most questions are in the FAQ.</p>
            )}
          </li>
          <li className="rounded-2xl border border-border bg-surface p-6">
            <BookOpen className="size-5 text-brand" aria-hidden />
            <h2 className="mt-4 text-lg font-semibold">Self-service answers</h2>
            <p className="mt-2 leading-relaxed text-muted">Usage limits, AI processing, acknowledgments, data export and more.</p>
            <Link href="/faq" className="mt-4 inline-flex min-h-11 items-center font-medium text-brand underline underline-offset-2">Read the FAQ</Link>
          </li>
          <li className="rounded-2xl border border-border bg-surface p-6">
            <LifeBuoy className="size-5 text-brand" aria-hidden />
            <h2 className="mt-4 text-lg font-semibold">Already using Scope?</h2>
            <p className="mt-2 leading-relaxed text-muted">Log in and use the Support link inside the app so we can see which account you are writing from. Your plan and current usage are shown under More → Plan & usage.</p>
            <Link href="/login" className="mt-4 inline-flex min-h-11 items-center font-medium text-brand underline underline-offset-2">Log in</Link>
          </li>
          <li className="rounded-2xl border border-border bg-surface p-6">
            <ShieldAlert className="size-5 text-brand" aria-hidden />
            <h2 className="mt-4 text-lg font-semibold">Privacy, data & security</h2>
            <p className="mt-2 leading-relaxed text-muted">For data requests or to report a security concern, use the same support channel and mark the subject “Privacy” or “Security”. You can export your own data at any time from More → Export, and delete your account yourself under More → Account (<Link href="/account-deletion" className="font-medium text-brand underline underline-offset-2">how</Link>).</p>
            <Link href="/privacy" className="mt-4 inline-flex min-h-11 items-center font-medium text-brand underline underline-offset-2">Privacy policy</Link>
          </li>
        </ul>
        <div className="mt-12 max-w-2xl rounded-2xl border border-border p-6">
          <h2 className="text-lg font-semibold">When reporting a problem</h2>
          <ul className="mt-3 list-disc space-y-1.5 pl-5 text-muted">
            <li>What you were doing and what you expected to happen.</li>
            <li>Device and browser (for example “iPhone, Safari, installed app”).</li>
            <li>Whether you were offline or had weak signal at the time.</li>
            <li>The project name or document number, if relevant.</li>
          </ul>
        </div>
      </Container>
    </>
  );
}
