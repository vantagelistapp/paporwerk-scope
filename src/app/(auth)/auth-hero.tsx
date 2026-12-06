import Link from "next/link";
import { Logo } from "@/components/brand/logo";

/** Top area of the sign-in / register screens: blueprint backdrop with the centered stacked logo. */
export function AuthHero() {
  return (
    <div className="hero-backdrop -mx-5 flex justify-center px-5 pb-8 pt-[max(3rem,env(safe-area-inset-top))] sm:rounded-b-3xl">
      <Link href="/welcome" aria-label="PAPORWERK Scope" className="relative">
        <Logo size="lg" stacked />
      </Link>
    </div>
  );
}
