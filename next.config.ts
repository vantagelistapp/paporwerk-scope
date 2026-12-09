import type { NextConfig } from "next";

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Permissions-Policy", value: "camera=(self), microphone=(self), geolocation=()" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
];

// CSP: production only (dev tooling needs eval). Inline scripts are required by the
// pre-paint theme script and Next.js bootstrap.
const csp = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' blob: data:",
  "media-src 'self' blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'self' blob:", // blob: for the pdf.js report preview worker fallback
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  // Sign in with Apple/Google: the start route is a plain <a href> navigation (not a form), and
  // Apple's form_post back to /api/auth/oauth/apple/callback is governed by Apple's page, not ours,
  // so 'self' is sufficient. The callback's relay fallback posts to 'self' too.
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");
if (process.env.NODE_ENV === "production") securityHeaders.push({ key: "Content-Security-Policy", value: csp });

const nextConfig: NextConfig = {
  // Authenticated, DB-driven app: classic dynamic rendering (no Cache Components).
  cacheComponents: false,
  serverExternalPackages: ["sharp", "pdfkit", "pg"],
  // Server Actions only carry form fields and small JSON (the largest is the public e-signature
  // submit: a ≤700 KB PNG data URL). Every file upload (photos, audio, logo) goes through a route
  // handler with its own streaming cap (readFormDataLimited), so keep this small: the limit applies
  // to ANY action id an anonymous client posts, before the action's own auth runs.
  experimental: { serverActions: { bodySizeLimit: "1mb" } },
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
