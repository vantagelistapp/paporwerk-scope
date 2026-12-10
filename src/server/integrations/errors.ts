/**
 * Errors raised while talking to an integration. `retryable` decides whether the sync job schedules
 * another attempt (network errors, 5xx, 429 rate limits) or records a final failure (validation
 * errors the person has to fix, e.g. "choose a QuickBooks item"). `userMessage` is safe to show.
 */
export class IntegrationError extends Error {
  constructor(
    message: string,
    public opts: { retryable: boolean; status?: number; code?: string; retryAfterMs?: number | null; reauth?: boolean } = { retryable: false },
  ) {
    super(message);
  }
  get retryable() {
    return this.opts.retryable;
  }
}

/** The provider rejected our refresh token (revoked, expired, rotated away): the person must reconnect. */
export class ReauthRequiredError extends IntegrationError {
  constructor(message = "The connection was revoked or expired. Reconnect to resume syncing.") {
    super(message, { retryable: false, reauth: true, code: "reauth" });
  }
}

export const isRetryable = (e: unknown) => (e instanceof IntegrationError ? e.retryable : true);
export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 1000);
