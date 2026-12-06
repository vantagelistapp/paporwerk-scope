import Link from "next/link";
import { Bell, Menu } from "lucide-react";
import { Logo } from "@/components/brand/logo";

const iconBtn = "flex size-11 items-center justify-center rounded-xl text-text hover:bg-surface-2";

/** Mobile top bar for the home screen: menu (More hub), centered logo, bell (recent activity). Hidden on desktop (sidebar shows the logo). */
export function HomeHeader() {
  return (
    <div className="-mx-1 grid grid-cols-[44px_1fr_44px] items-center lg:hidden">
      <Link href="/app/more" aria-label="Menu" className={iconBtn}><Menu className="size-6" /></Link>
      <Link href="/app" aria-label="PAPORWERK Scope home" className="justify-self-center"><Logo size="md" /></Link>
      <Link href="/app/activity" aria-label="Recent activity" className={iconBtn}><Bell className="size-6" /></Link>
    </div>
  );
}
