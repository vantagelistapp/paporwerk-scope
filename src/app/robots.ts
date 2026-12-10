import type { MetadataRoute } from "next";
import { siteUrl } from "@/components/marketing/seo";

export default function robots(): MetadataRoute.Robots {
  const base = siteUrl();
  return {
    rules: { userAgent: "*", allow: "/", disallow: ["/app", "/share", "/sign", "/api"] },
    sitemap: `${base}/sitemap.xml`,
    host: base,
  };
}
