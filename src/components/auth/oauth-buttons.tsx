import Link from "next/link";
import { CircleAlert, Info } from "lucide-react";
import { cn } from "@/components/ui";
import { AppleLogo, GoogleLogo } from "@/components/brand/provider-logos";
import { oauthErrorMessage, type OAuthUiProvider } from "@/lib/oauth-messages";

export function oauthStartHref(provider: OAuthUiProvider, o: { from?: "login" | "register" | "welcome"; next?: string; link?: boolean } = {}) {
  const q = new URLSearchParams();
  if (o.link) q.set("link", "1");
  if (o.from) q.set("from", o.from);
  if (o.next) q.set("next", o.next);
  const s = q.toString();
  return `/api/auth/oauth/${provider}/start${s ? `?${s}` : ""}`;
}

/**
 * Apple: solid black/white button (inverts with the theme: white on the dark slate, black on light)
 * per Apple's HIG. Google: neutral outlined button with the full-colour G, per Google's branding rules.
 * Plain links (GET), not forms, so the provider redirect is a normal navigation.
 */
export function providerButtonClass(provider: OAuthUiProvider, size: "full" | "compact" = "full") {
  return cn(
    "inline-flex items-center justify-center gap-2.5 rounded-xl font-semibold transition-[filter,background-color] select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-bg",
    size === "full" ? "h-12 w-full px-5 text-[16px]" : "h-12 flex-1 px-4",
    provider === "apple" ? "bg-text text-bg hover:brightness-90" : "border border-border-strong bg-surface text-text hover:bg-surface-2",
  );
}

const LABEL: Record<OAuthUiProvider, string> = { apple: "Continue with Apple", google: "Continue with Google" };
// Apple first (HIG asks that it be no less prominent than other providers).
const ORDER: OAuthUiProvider[] = ["apple", "google"];

export function OAuthButtons({ providers, from, next, variant = "full", divider = "or" }: {
  providers: OAuthUiProvider[];
  from: "login" | "register" | "welcome";
  next?: string;
  variant?: "full" | "compact";
  divider?: string | null;
}) {
  const list = ORDER.filter((p) => providers.includes(p));
  if (!list.length) return null;
  return (
    <div>
      {divider && (
        <div className="my-6 flex items-center gap-3 text-sm text-muted" aria-hidden>
          <span className="h-px flex-1 bg-border" />{divider}<span className="h-px flex-1 bg-border" />
        </div>
      )}
      <div className={variant === "compact" ? "flex gap-3" : "space-y-3"}>
        {list.map((p) => (
          <a key={p} href={oauthStartHref(p, { from, next })} className={providerButtonClass(p, variant)} aria-label={LABEL[p]}>
            {p === "apple" ? <AppleLogo className={variant === "compact" ? "size-6" : "size-[18px] -mt-0.5"} /> : <GoogleLogo className={variant === "compact" ? "size-6" : "size-[18px]"} />}
            {variant === "full" && <span>{LABEL[p]}</span>}
          </a>
        ))}
      </div>
      {/* "Continue with …" can create an account, so state the terms where the click happens. */}
      <p className="mt-3 text-center text-xs text-muted">
        By continuing you agree to the{" "}
        <Link href="/terms" className="underline underline-offset-2 hover:text-text">Terms</Link> and{" "}
        <Link href="/privacy" className="underline underline-offset-2 hover:text-text">Privacy Policy</Link>.
      </p>
    </div>
  );
}

/** Banner for ?error=<code> returned by the OAuth callback. */
export function OAuthErrorBanner({ code, provider }: { code?: string | null; provider?: string | null }) {
  const m = oauthErrorMessage(code, provider);
  if (!m) return null;
  return (
    <div role={m.tone === "error" ? "alert" : "status"} className={cn("mt-5 flex gap-2.5 rounded-xl border px-4 py-3 text-sm",
      m.tone === "error" ? "border-danger/30 bg-danger-soft text-danger" : "border-border bg-surface-2 text-text")}>
      {m.tone === "error" ? <CircleAlert className="mt-0.5 size-4 shrink-0" /> : <Info className="mt-0.5 size-4 shrink-0 text-muted" />}
      <p>{m.text}</p>
    </div>
  );
}
