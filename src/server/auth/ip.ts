/**
 * Client IP for rate limiting / audit, derived from proxy headers.
 *
 * The LEFTMOST X-Forwarded-For entry is whatever the client sent and is trivially spoofable,
 * which would let anyone bypass per-IP rate limits by rotating a fake header. Each trusted
 * reverse proxy APPENDS the address it saw, so the trustworthy entry is the one added by our
 * outermost trusted proxy: counted from the right, `TRUSTED_PROXY_HOPS` (default 1 — Railway's
 * edge). Set it to 2 when another proxy/CDN (e.g. Cloudflare) sits in front of Railway.
 */
export function trustedProxyHops(): number {
  const n = Number(process.env.TRUSTED_PROXY_HOPS ?? 1);
  return Number.isInteger(n) && n >= 0 && n <= 10 ? n : 1;
}

type HeaderLike = { get(name: string): string | null };

export function ipFromHeaders(h: HeaderLike, hops = trustedProxyHops()): string | null {
  const xff = h.get("x-forwarded-for");
  if (xff && hops > 0) {
    const parts = xff.split(",").map((s) => s.trim()).filter(Boolean);
    if (parts.length) {
      const ip = parts[Math.max(0, parts.length - hops)];
      if (ip) return ip.slice(0, 64);
    }
  }
  return h.get("x-real-ip")?.trim().slice(0, 64) || null;
}
