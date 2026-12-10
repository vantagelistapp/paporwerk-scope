import { BarChart3, Blocks, Bell, BellDot, BellRing, Building2, CalendarDays, CalendarSync, CreditCard, Sparkles, CircleHelp, Download, Gauge, LayoutTemplate, Palette, Receipt, ShieldAlert, UserCircle, Users, UsersRound } from "lucide-react";
import { termsLabel } from "@/lib/invoicing/terms";
import type { LucideIcon } from "lucide-react";
import { requireSession } from "@/server/auth/session";
import { can } from "@/server/context";
import type { Permission } from "@/lib/permissions";
import { ROLE_META } from "@/lib/contracts/domain";
import { planFor } from "@/lib/plans";
import { brandingGaps } from "@/server/services/organization";
import { InstallHint } from "@/components/shell/install-hint";
import { HomeRow } from "@/components/home/home-row";

export const metadata = { title: "More" };

type Item = { href: string; label: string; meta?: string; warn?: boolean; icon: LucideIcon; perm?: Permission };

export default async function MorePage() {
  const s = await requireSession();
  const plan = planFor(s.ctx.plan);
  const gaps = brandingGaps(s.org);
  const groups: { title: string; items: Item[] }[] = [
    {
      title: "Organization",
      items: [
        { href: "/app/more/company", label: "Company profile", icon: Palette, perm: "org.view", ...(gaps.length ? { meta: `${gaps.length} missing`, warn: true } : { meta: "Logo & details" }) },
        { href: "/app/more/templates", label: "Templates", meta: "By trade", icon: LayoutTemplate, perm: "templates.view" },
        { href: "/app/more/team", label: "Team", meta: "Members & roles", icon: Users, perm: "team.view" },
        { href: "/app/more/payments", label: "Payments & invoices", meta: termsLabel(s.org.invoiceDefaultTerms), icon: CreditCard, perm: "invoices.view" },
        { href: "/app/more/integrations", label: "Integrations", meta: "QuickBooks · Google Calendar", icon: Blocks, perm: "integrations.view" },
        { href: "/app/more/plan", label: "Plan & usage", meta: plan.name, icon: Gauge, perm: "org.view" },
        { href: "/app/more/ai", label: "AI drafting", meta: s.org.aiDraftingEnabled ? "On" : "Off", icon: Sparkles, perm: "org.view" },
        { href: "/app/more/export", label: "Export data", icon: Download, perm: "org.view" },
      ],
    },
    {
      title: "Schedule",
      items: [
        { href: "/app/schedule", label: "Schedule", meta: "Visits & crew", icon: CalendarDays, perm: "schedule.view" },
        { href: "/app/schedule/subscribe", label: "Calendar subscription", meta: "Google · Apple", icon: CalendarSync, perm: "schedule.view" },
        { href: "/app/notifications", label: "Notifications", icon: BellRing },
      ],
    },
    {
      title: "Records",
      items: [
        { href: "/app/reports", label: "Business reports", meta: plan.features.reports ? "Win rate · cash · crew" : "Pro", icon: BarChart3, perm: "reports.view" },
        { href: "/app/invoices", label: "Invoices", meta: "All projects", icon: Receipt, perm: "invoices.view" },
        { href: "/app/properties", label: "Clients & Sites", meta: "Properties", icon: Building2, perm: "customers.view" },
        { href: "/app/customers", label: "Customers", icon: UsersRound, perm: "customers.view" },
        { href: "/app/activity", label: "Activity", meta: "All projects", icon: Bell },
      ],
    },
    {
      title: "You",
      items: [
        { href: "/app/more/account", label: "Account", meta: s.user.email, icon: UserCircle },
        { href: "/app/more/notifications", label: "Notification settings", meta: "Push & alerts", icon: BellDot },
        { href: "/support", label: "Help & support", icon: CircleHelp },
        { href: "/limitations", label: "Limitations", icon: ShieldAlert },
      ],
    },
  ];
  const visible = groups.map((g) => ({ ...g, items: g.items.filter((it) => !it.perm || can(s.ctx, it.perm)) })).filter((g) => g.items.length);
  return (
    <div className="mx-auto max-w-2xl">
      <header className="mb-5 flex min-h-12 flex-col items-center justify-center text-center lg:items-start lg:text-left">
        <h1 className="text-[18px] font-semibold lg:text-[28px] lg:font-bold lg:tracking-tight">More</h1>
        <p className="text-sm text-muted">{s.org.name} · {ROLE_META[s.role]?.label ?? s.role}</p>
      </header>
      <InstallHint />
      {visible.map((g) => (
        <section key={g.title} className="mb-7">
          <h2 className="mb-2.5 px-1 text-xs font-semibold tracking-[0.12em] text-muted uppercase">{g.title}</h2>
          <ul className="space-y-2.5">
            {g.items.map((it) => (
              <li key={it.href}>
                <HomeRow
                  href={it.href}
                  icon={<it.icon />}
                  label={it.label}
                  meta={it.meta ? <span className="max-w-[11rem] truncate">{it.meta}</span> : undefined}
                  metaClassName={it.warn ? "font-medium text-warning" : undefined}
                />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
