/**
 * A paid provider call that FAILED AFTER the provider billed it (truncated / refused reply,
 * unparseable JSON, schema mismatch). Carries the billed cost so metered() records it against
 * the org and global spend caps instead of $0. Pure (no server-only import: providers use it).
 */
export class PaidCallError extends Error {
  readonly costMicros: number;
  constructor(message: string, costMicros: number, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "PaidCallError";
    this.costMicros = Math.max(0, Math.ceil(Number.isFinite(costMicros) ? costMicros : 0));
  }
}

/** Runs a post-billing step (parse / validate); any failure is rethrown as a PaidCallError carrying `costMicros`. */
export function afterBilling<T>(costMicros: number, fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof PaidCallError) throw e;
    throw new PaidCallError(e instanceof Error ? e.message : String(e), costMicros, { cause: e });
  }
}

/** The underlying error of a PaidCallError (e.g. the ZodError), or the error itself. */
export const rootCause = (e: unknown): unknown => (e instanceof PaidCallError && e.cause !== undefined ? e.cause : e);
