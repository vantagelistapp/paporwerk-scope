import type { Metadata, Viewport } from "next";
import { GeistSans } from "geist/font/sans";
import { GeistMono } from "geist/font/mono";
import "./globals.css";
import { NativeBridge } from "@/components/shell/native-bridge";
import { storeClassScript } from "@/lib/store-policy";

export const metadata: Metadata = {
  title: { default: "PAPORWERK Scope — Walk the job. Document the work. Produce the report.", template: "%s · PAPORWERK Scope" },
  description:
    "Mobile-first field documentation for contractors and property managers. Turn voice notes, photos and measurements into professional scopes of work, condition reports and punch lists.",
  applicationName: "PAPORWERK Scope",
  manifest: "/manifest.webmanifest",
  appleWebApp: { capable: true, title: "Scope", statusBarStyle: "default" },
  icons: { icon: [{ url: "/favicon-32.png", sizes: "32x32", type: "image/png" }, { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" }], apple: "/icons/apple-touch-icon.png" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#0b141a" },
    { media: "(prefers-color-scheme: dark)", color: "#0b141a" },
  ],
};

/** Applies saved theme before paint (no flash). Values: light | dark | system. */
const themeScript = `(()=>{try{var t=localStorage.getItem('scope-theme')||'dark';var d=t==='dark'||(t==='system'&&matchMedia('(prefers-color-scheme: dark)').matches);document.documentElement.classList.toggle('dark',d)}catch(e){}})()`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${GeistSans.variable} ${GeistMono.variable} dark h-full antialiased`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
        {/* Inside the iOS / Android app: mark <html> before paint so web-only purchase UI never shows. */}
        <script dangerouslySetInnerHTML={{ __html: storeClassScript() }} />
      </head>
      <body className="min-h-full flex flex-col font-sans">
        {children}
        <NativeBridge />
      </body>
    </html>
  );
}
