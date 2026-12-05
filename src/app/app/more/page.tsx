import Link from "next/link";
import { Building2, ChevronRight, CircleHelp, Download, Gauge, LayoutTemplate, Palette, ShieldAlert, UserCircle, Users } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { Badge, PageHeader, Section } from "@/components/ui";
import { requireSession } from "@/server/auth/session";
import { planFor } from "@/lib/plans";
import { InstallHint } from "@/components/shell/install-hint";

export const metadata = { title: "More" };

type Item = { href: string; label: string; desc: string; icon: LucideIcon; badge?: string };

export default async function MorePage() {
  const s = await requireSession();
  const plan = planFor(s.ctx.plan);
  const groups: { title: string; items: Item[] }[] = [
    {
      title: "Organization",
      items: [
        { href: "/app/more/company", label: "Company profile", desc: "Logo, contact details, document footer, defaults", icon: Palette },
        { href: "/app/more/templates", label: "Templates", desc: "Reusable scope items and phrases by trade", icon: LayoutTemplate },
        { href: "/app/more/team", label: "Team", desc: "Members and roles", icon: Users },
        { href: "/app/more/plan", label: "Plan & usage", desc: "Limits and this month's processing", icon: Gauge, badge: plan.name },
        { href: "/app/more/export", label: "Export data", desc: "Download your projects, photos and documents", icon: Download },
      ],
    },
    {
      title: "Records",
      items: [
        { href: "/app/properties", label: "Properties", desc: "Addresses and the projects at each", icon: Building2 },
        { href: "/app/customers", label: "Customers", desc: "Who your documents are prepared for", icon: Users },
      ],
    },
    {
      title: "You",
      items: [
        { href: "/app/more/account", label: "Account", desc: `${s.user.name} · ${s.user.email}`, icon: UserCircle },
        { href: "/support", label: "Help & support", desc: "Guides and contact", icon: CircleHelp },
        { href: "/limitations", label: "Limitations", desc: "What Scope does and doesn't do", icon: ShieldAlert },
      ],
    },
  ];
  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader title="More" subtitle={s.org.name} />
      <InstallHint />
      {groups.map((g) => (
        <Section key={g.title} title={g.title}>
          <ul className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-surface shadow-card">
            {g.items.map((it) => (
              <li key={it.href}>
                <Link href={it.href} className="flex min-h-16 items-center gap-3.5 px-4 py-3 hover:bg-surface-2/60">
                  <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand"><it.icon className="size-5" /></span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2 text-[15px] font-medium">{it.label}{it.badge && <Badge tone="brand">{it.badge}</Badge>}</span>
                    <span className="block truncate text-sm text-muted">{it.desc}</span>
                  </span>
                  <ChevronRight className="size-5 shrink-0 text-subtle" />
                </Link>
              </li>
            ))}
          </ul>
        </Section>
      ))}
    </div>
  );
}
