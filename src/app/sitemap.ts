import type { MetadataRoute } from "next";
import { EXAMPLES } from "@/components/marketing/examples";
import { PUBLIC_PATHS, siteUrl } from "@/components/marketing/seo";

export default function sitemap(): MetadataRoute.Sitemap {
  const base = siteUrl();
  const pages = PUBLIC_PATHS.map((p) => ({
    url: `${base}${p === "/" ? "" : p}`,
    changeFrequency: (p === "/privacy" || p === "/terms" || p === "/limitations" ? "yearly" : "monthly") as "yearly" | "monthly",
    priority: p === "/" ? 1 : 0.7,
  }));
  const examples = EXAMPLES.map((e) => ({ url: `${base}/examples/${e.slug}`, changeFrequency: "yearly" as const, priority: 0.5 }));
  return [...pages, ...examples];
}
