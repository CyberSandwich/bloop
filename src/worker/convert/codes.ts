// The retry policy for a conversion row's `derived.error` (seam: convert). Pure.

/** A new container may be started once more for these (at most 2 starts per version, ever). */
export const RETRYABLE = ["start_failed", "interrupted", "store_failed"] as const;

export const isRetryable = (code: string): boolean => (RETRYABLE as readonly string[]).includes(code);

/** A file whose type had no converter when it was tried. A final failure that a new kind lifts: the sweep tries it again. */
export const UNSUPPORTED = "unsupported";

/**
 * Skips that follow a day's take: the sweep leaves them to the next UTC day, since each retry would spend the
 * allowance again. The page shows them as a wait carrying their code, never as a failure the user must retry.
 */
export const DAY_HELD = ["daily_budget", "daily_limit", "busy"] as const;

/** The most starts one version gets across every claim. */
export const MAX_ATTEMPTS = 2;
