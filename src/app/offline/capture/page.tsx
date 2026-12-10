import type { Metadata } from "next";
import { OfflineCaptureShell } from "@/components/offline/offline-capture";

export const metadata: Metadata = { title: "Offline capture", robots: { index: false } };
// Static, session-free shell: the service worker precaches it and serves it for capture
// navigations when there's no network. Per-user data is loaded from IndexedDB on the device.
export const dynamic = "force-static";

export default function OfflineCapturePage() {
  return <OfflineCaptureShell />;
}
