import type { Metadata } from "next";

export function siteUrl() {
  return (process.env.APP_URL || "http://localhost:3000").replace(/\/+$/, "");
}

/** Per-page metadata with matching OpenGraph/Twitter fields. `title` is templated by the root layout. */
export function pageMeta(path: string, title: string, description: string): Metadata {
  return {
    title,
    description,
    alternates: { canonical: path },
    openGraph: {
      type: "website",
      siteName: "PAPORWERK Scope",
      url: path,
      title: `${title} · PAPORWERK Scope`,
      description,
    },
    twitter: { card: "summary", title: `${title} · PAPORWERK Scope`, description },
  };
}

export const PUBLIC_PATHS = ["/about", "/features", "/examples", "/pricing", "/faq", "/support", "/privacy", "/terms", "/limitations", "/account-deletion"] as const;
