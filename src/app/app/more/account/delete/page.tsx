import Link from "next/link";
import { cookies } from "next/headers";
import { Check, Download, ShieldAlert, X } from "lucide-react";
import { Card, CardBody, CardHeader, PageHeader } from "@/components/ui";
import { requireSession, SESSION_COOKIE } from "@/server/auth/session";
import { sha256 } from "@/server/auth/crypto";
import { can } from "@/server/context";
import { deletionOverview } from "@/server/services/account-deletion";
import { DELETION_KEEPS, DELETION_REMOVES } from "@/lib/account-deletion";
import { DeleteAccountFlow } from "@/components/settings/delete-account";

export const metadata = { title: "Delete account" };

export default async function DeleteAccountPage() {
  const s = await requireSession();
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const o = await deletionOverview(s.ctx, token ? sha256(token) : null);
  const deletesCompany = o.orgs.some((x) => x.outcome === "delete_company");
  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <PageHeader title="Delete account" back={{ href: "/app/more/account", label: "Account" }} subtitle={o.email} className="mb-0 sm:mb-0" />

      <div role="note" className="flex gap-3 rounded-2xl border border-danger/30 bg-danger-soft px-4 py-3 text-[15px] text-text">
        <ShieldAlert className="mt-0.5 size-5 shrink-0 text-danger" />
        <p>
          This permanently deletes your PAPORWERK Scope account and signs you out on every device. <strong className="font-semibold">It can&apos;t be undone.</strong>
        </p>
      </div>

      <DeleteAccountFlow
        orgs={o.orgs}
        hasPassword={o.hasPassword}
        recentSignIn={o.recentSignIn}
        confirmWord={o.confirmWord}
        info={
          <>
      {deletesCompany && can(s.ctx, "org.view") && (
        <Link href="/app/more/export" className="flex min-h-12 items-center gap-3 rounded-2xl border border-border bg-surface px-4 py-3 text-[15px] shadow-card hover:bg-surface-2">
          <Download className="size-5 shrink-0 text-brand" />
          <span className="min-w-0 flex-1">
            <span className="block font-medium">Export your data first</span>
            <span className="block text-sm text-muted">Keep copies of signed documents and invoices you may need for your records.</span>
          </span>
        </Link>
      )}

      <Card>
        <CardHeader title="What's deleted" />
        <CardBody>
          <ul className="space-y-2.5 text-[15px]" data-testid="deletion-removes">
            {DELETION_REMOVES.map((t) => (
              <li key={t} className="flex gap-2.5"><X className="mt-0.5 size-4 shrink-0 text-danger" /><span>{t}</span></li>
            ))}
          </ul>
        </CardBody>
      </Card>
      <Card>
        <CardHeader title="What's kept" description="Only what others rely on or the law requires." />
        <CardBody>
          <ul className="space-y-2.5 text-[15px] text-muted" data-testid="deletion-keeps">
            {DELETION_KEEPS.map((t) => (
              <li key={t} className="flex gap-2.5"><Check className="mt-0.5 size-4 shrink-0 text-subtle" /><span>{t}</span></li>
            ))}
          </ul>
          <p className="mt-4 text-sm text-muted">
            Details: <Link href="/privacy#deletion" className="font-medium text-brand underline underline-offset-2">Privacy policy</Link>
          </p>
        </CardBody>
      </Card>

          </>
        }
      />
    </div>
  );
}
