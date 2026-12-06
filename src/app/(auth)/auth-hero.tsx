import Link from "next/link";
import { Logo } from "@/components/brand/logo";

/** Top area of the sign-in / register screens: framing photo fading into slate, centered stacked logo. */
export function AuthHero() {
  return (
    <div className="relative -mx-5 flex justify-center overflow-hidden px-5 pb-8 pt-[max(3rem,env(safe-area-inset-top))] sm:rounded-t-3xl">
      <div aria-hidden className="absolute inset-0">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/photos/framing-sunset.jpg" alt="" className="size-full object-cover object-[60%_40%] opacity-60" />
        <div className="absolute inset-0 bg-gradient-to-b from-bg/40 via-bg/55 to-bg" />
      </div>
      <Link href="/welcome" aria-label="PAPORWERK Scope" className="relative">
        <Logo size="lg" stacked />
      </Link>
    </div>
  );
}
