/**
 * Post-login redirect allow-list: only in-app paths (/app, /app/..., /app?..., /app#...) and
 * team invitation links (/invite/<token>).
 * Rejects absolute URLs, protocol-relative "//host", backslash tricks and anything outside /app.
 */
export function safeNext(n: unknown): string {
  const s = typeof n === "string" ? n : "";
  if (s.length > 512 || /[\\\s]/.test(s) || /[\u0000-\u001f]/.test(s)) return "/app";
  if (/^\/invite\/[A-Za-z0-9_-]{20,100}$/.test(s)) return s;
  return /^\/app(?:[/?#]|$)/.test(s) && !s.startsWith("//") ? s : "/app";
}
