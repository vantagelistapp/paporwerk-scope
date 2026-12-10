import { BellRing, Settings2, Smartphone } from "lucide-react";
import { Badge, PageHeader } from "@/components/ui";
import { requireSession } from "@/server/auth/session";
import { can } from "@/server/context";
import { listMyPushDevices, preferencesOverview, pushSetupSummary } from "@/server/services/push";
import { PushDeviceCard } from "@/components/notifications/push-device-card";
import { PreferencesList } from "@/components/notifications/preferences-list";
import { DeviceList } from "@/components/notifications/device-list";
import { setNotificationPrefAction } from "./actions";

export const metadata = { title: "Notification settings" };

function Panel({ icon, title, description, children, badge, testId }: { icon: React.ReactNode; title: string; description?: string; children: React.ReactNode; badge?: React.ReactNode; testId?: string }) {
  return (
    <section className="rounded-2xl border border-border bg-surface p-4 shadow-card sm:p-5" data-testid={testId}>
      <div className="mb-4 flex items-start gap-3">
        <span className="mt-0.5 text-muted [&>svg]:size-5">{icon}</span>
        <div className="min-w-0 flex-1">
          <h2 className="text-[15px] font-semibold">{title}</h2>
          {description ? <p className="mt-0.5 text-sm text-muted">{description}</p> : null}
        </div>
        {badge ? <div className="shrink-0">{badge}</div> : null}
      </div>
      {children}
    </section>
  );
}

const PLATFORM_LABEL = { android: "Android app", ios: "iPhone & iPad app", web: "Browsers & home-screen app" } as const;

export default async function NotificationSettingsPage() {
  const s = await requireSession();
  const [categories, devices] = await Promise.all([preferencesOverview(s.ctx), listMyPushDevices(s.ctx)]);
  const setup = pushSetupSummary();
  const isAdmin = can(s.ctx, "org.settings");
  const anyOn = setup.android || setup.ios || setup.web;
  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <PageHeader title="Notifications" back={{ href: "/app/more", label: "More" }} subtitle="What you hear about, and where." />

      <Panel icon={<Smartphone />} title="This device" description="Push notifications show on your lock screen, even when Scope is closed." testId="push-device-panel">
        <PushDeviceCard />
      </Panel>

      <Panel icon={<BellRing />} title="Notify me about" description="In app: the bell and your inbox. Push: your phone or computer.">
        <PreferencesList categories={categories} action={setNotificationPrefAction} />
      </Panel>

      {devices.length ? (
        <Panel icon={<Smartphone />} title="Your push devices" description="Phones and browsers where you turned push on. Remove one you no longer use.">
          <DeviceList devices={devices.map((d) => ({ ...d, lastSeenAt: d.lastSeenAt.toISOString(), lastSuccessAt: d.lastSuccessAt?.toISOString() ?? null }))} />
        </Panel>
      ) : null}

      {isAdmin ? (
        <Panel icon={<Settings2 />} title="Push setup" description="Each kind of device needs its own sending credentials on the server." badge={anyOn ? <Badge tone="success">On</Badge> : <Badge>Not switched on</Badge>} testId="push-setup-panel">
          <ul className="divide-y divide-border rounded-xl border border-border">
            {(["ios", "android", "web"] as const).map((p) => (
              <li key={p} className="flex min-h-12 items-center justify-between gap-3 px-3.5 py-2.5">
                <span className="min-w-0">
                  <span className="block text-[15px] font-medium">{PLATFORM_LABEL[p]}</span>
                  {!setup[p] && setup.reasons[p] ? <span className="block text-xs text-muted">{setup.reasons[p]}</span> : null}
                </span>
                {setup[p] ? <Badge tone="success">Ready</Badge> : <Badge>Not set up</Badge>}
              </li>
            ))}
          </ul>
          <p className="mt-3 text-xs text-muted">In-app notifications always work. Setup steps for push are in docs/NATIVE_APP.md.</p>
        </Panel>
      ) : null}
    </div>
  );
}
