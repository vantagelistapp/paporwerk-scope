import { requireSession } from "@/server/auth/session";
import { BottomNav, SideNav } from "@/components/shell/nav";
import { ServiceWorkerRegister } from "@/components/shell/sw-register";
import { OfflineDeviceSync } from "@/components/offline/device-sync";
import { after } from "next/server";
import { can } from "@/server/context";
import { kickReminderSweep } from "@/server/services/schedule";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const s = await requireSession();
  // Due schedule reminders also go out without a worker (throttled to once a minute per instance).
  after(kickReminderSweep);
  return (
    <div className="flex min-h-dvh bg-bg">
      <SideNav orgName={s.org.name} userName={s.user.name} showReports={can(s.ctx, "documents.view")} showBusinessReports={can(s.ctx, "reports.view")} />
      <div className="min-w-0 flex-1">
        {/* Screens render their own top bar (back / title / actions), so mobile top padding is just the safe area. */}
        <main className="mx-auto w-full max-w-6xl px-4 pb-28 pt-[max(0.5rem,env(safe-area-inset-top))] sm:px-6 lg:px-10 lg:pb-12 lg:pt-8">{children}</main>
      </div>
      <BottomNav showReports={can(s.ctx, "documents.view")} />
      <ServiceWorkerRegister />
      <OfflineDeviceSync userId={s.user.id} orgId={s.org.id} role={s.role} canCapture={can(s.ctx, "capture")} />
    </div>
  );
}
