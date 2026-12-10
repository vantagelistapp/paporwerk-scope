import { Lock } from "lucide-react";
import { PageHeader } from "@/components/ui";
import { requirePermission } from "@/server/auth/session";
import { ROLE_RANK } from "@/lib/contracts/domain";
import { getOrganization } from "@/server/services/organization";
import { CompanyForm } from "@/components/settings/company-form";
import { LogoUploader } from "@/components/settings/logo-uploader";
import { allTimeZones } from "@/lib/schedule/time";

export const metadata = { title: "Company profile" };

export default async function CompanyPage() {
  const ctx = (await requirePermission("org.view")).ctx;
  const o = await getOrganization(ctx);
  const isAdmin = ROLE_RANK[ctx.role] >= ROLE_RANK.admin;
  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader title="Company profile" back={{ href: "/app/more", label: "More" }} subtitle="Shown in the header and footer of every document you generate." />
      {!isAdmin && (
        <p className="mb-5 flex items-center gap-2 rounded-xl border border-border bg-surface-2 px-4 py-3 text-sm text-muted">
          <Lock className="size-4 shrink-0" /> Only owners and admins can change company settings.
        </p>
      )}
      <LogoUploader url={o.logoUrl} canEdit={isAdmin} />
      <CompanyForm
        canEdit={isAdmin}
        zones={allTimeZones()}
        values={{
          name: o.name, legalName: o.legalName, email: o.email, phone: o.phone, website: o.website,
          addressLine1: o.addressLine1, addressLine2: o.addressLine2, city: o.city, region: o.region, postalCode: o.postalCode, country: o.country,
          licenseText: o.licenseText, brandColor: o.brandColor ?? "#1F3A5F", documentFooter: o.documentFooter,
          defaultTaxRatePct: o.defaultTaxRatePct, defaultMarkupPct: o.defaultMarkupPct, defaultWastePct: o.defaultWastePct, currency: o.currency, timeZone: o.timeZone,
        }}
      />
    </div>
  );
}
