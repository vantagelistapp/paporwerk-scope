/** Friendly copy for ?error= / ?oauth_error= codes set by the OAuth callback. Isomorphic (no server imports). */
export type OAuthUiProvider = "google" | "apple";
export const OAUTH_PROVIDER_LABEL: Record<OAuthUiProvider, string> = { google: "Google", apple: "Apple" };

export function oauthErrorMessage(code: string | undefined | null, providerRaw?: string | null): { tone: "info" | "error"; text: string } | null {
  if (!code) return null;
  const p = providerRaw === "google" || providerRaw === "apple" ? OAUTH_PROVIDER_LABEL[providerRaw] : "the provider";
  switch (code) {
    case "cancelled":
      return { tone: "info", text: `Sign-in with ${p} was cancelled. Nothing was changed.` };
    case "email_unverified":
      return { tone: "error", text: `${p} hasn't verified your email address yet. Verify it with ${p}, or create an account with email and password.` };
    case "account_exists":
      return { tone: "error", text: `An account with this email already exists. Sign in with your password, then connect ${p} under More → Account.` };
    case "link_required":
      return { tone: "error", text: `An account with this email already exists. Sign in with your password, then connect ${p} from Account → Sign-in methods.` };
    case "signup_rate_limited":
      return { tone: "error", text: "Too many sign-ups from this network. Try again later." };
    case "link_expired":
      return { tone: "error", text: `Your session ended before ${p} was connected. Sign in and try again.` };
    case "registration_closed":
      return { tone: "error", text: "New sign-ups are closed right now. If your company already uses PAPORWERK Scope, ask an admin to invite you." };
    case "no_email":
      return { tone: "error", text: `${p} didn't share an email address, so we can't create your account. Try again and allow email sharing.` };
    case "no_org":
      return { tone: "error", text: "Your account isn't part of any company yet. Contact support." };
    case "identity_in_use":
      return { tone: "error", text: `That ${p} account is already connected to a different user.` };
    case "already_linked":
      return { tone: "error", text: `A different ${p} account is already connected. Disconnect it first.` };
    case "state":
      return { tone: "error", text: "Your sign-in session expired or was started in another browser. Please try again." };
    case "rate_limited":
      return { tone: "error", text: "Too many sign-in attempts. Please wait a few minutes." };
    case "not_configured":
      return { tone: "error", text: `Sign in with ${p} isn't set up on this server.` };
    default:
      return { tone: "error", text: `We couldn't complete sign-in with ${p}. Please try again.` };
  }
}
