import type { Metadata, Viewport } from "next";
import { GeistSans } from "geist/font/sans";
import { GeistMono } from "geist/font/mono";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "PAPORWERK Scope — Walk the job. Document the work. Produce the report.", template: "%s · PAPORWERK Scope" },
  description:
    "Mobile-first field documentation for contractors and property managers. Turn voice notes, photos and measurements into professional scopes of work, condition reports and punch lists.",
  applicationName: "PAPORWERK Scope",
  manifest: "/manifest.webmanifest",
  appleWebApp: { capable: true, title: "Scope", statusBarStyle: "default" },
  icons: { icon: "/icon.svg", apple: "/icons/apple-touch-icon.png" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f6f5f2" },
    { media: "(prefers-color-scheme: dark)", color: "#0e1013" },
  ],
};

/** Applies saved theme before paint (no flash). Values: light | dark | system. */
const themeScript = `(()=>{try{var t=localStorage.getItem('scope-theme')||'system';var d=t==='dark'||(t==='system'&&matchMedia('(prefers-color-scheme: dark)').matches);document.documentElement.classList.toggle('dark',d)}catch(e){}})()`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${GeistSans.variable} ${GeistMono.variable} h-full antialiased`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body className="min-h-full flex flex-col font-sans">{children}</body>
    </html>
  );
}
