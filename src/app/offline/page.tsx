import type { Metadata } from "next";
import { WifiOff } from "lucide-react";
import { Logo } from "@/components/brand/logo";
import { RetryButton } from "./retry";

export const metadata: Metadata = { title: "Offline", robots: { index: false } };
// Static, session-free page: safe for the service worker to cache as the offline fallback.
export const dynamic = "force-static";

export default function OfflinePage() {
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col items-center justify-center px-6 py-12 text-center">
      <Logo className="mb-10" />
      <span className="mb-4 flex size-14 items-center justify-center rounded-2xl bg-surface-2 text-muted"><WifiOff className="size-7" /></span>
      <h1 className="text-2xl font-semibold tracking-tight">You&apos;re offline</h1>
      <p className="mt-2 text-[15px] text-muted">
        This page needs a connection to load. Check your signal or Wi-Fi and try again.
      </p>
      <RetryButton />
    </main>
  );
}
