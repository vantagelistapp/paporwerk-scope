import type { NextConfig } from "next";

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Permissions-Policy", value: "camera=(self), microphone=(self), geolocation=()" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
];

const nextConfig: NextConfig = {
  // Authenticated, DB-driven app: classic dynamic rendering (no Cache Components).
  cacheComponents: false,
  output: "standalone",
  // PDF renderer embeds Geist TTFs from node_modules at runtime.
  outputFileTracingIncludes: { "/**": ["./node_modules/geist/dist/fonts/**/*.ttf"] },
  serverExternalPackages: ["sharp", "pdfkit", "pg"],
  experimental: { serverActions: { bodySizeLimit: "30mb" } },
  turbopack: {
    rules: {
      "*.css": { loaders: ["@tailwindcss/turbopack"], as: "*.css" },
    },
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
