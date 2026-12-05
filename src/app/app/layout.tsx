import { requireSession } from "@/server/auth/session";
import { BottomNav, SideNav } from "@/components/shell/nav";
import { ServiceWorkerRegister } from "@/components/shell/sw-register";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const s = await requireSession();
  return (
    <div className="flex min-h-dvh">
      <SideNav orgName={s.org.name} userName={s.user.name} />
      <div className="min-w-0 flex-1">
        <main className="mx-auto w-full max-w-6xl px-4 pb-28 pt-5 sm:px-6 lg:px-10 lg:pb-12 lg:pt-8">{children}</main>
      </div>
      <BottomNav />
      <ServiceWorkerRegister />
    </div>
  );
}
