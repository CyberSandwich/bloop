// The retry policy for a conversion row's `derived.error` (seam: convert). Pure.

/** A new container may be started once more for these (at most 2 starts per version, ever). */
export const RETRYABLE = ["start_failed", "interrupted", "store_failed"] as const;

export const isRetryable = (code: string): boolean => (RETRYABLE as readonly string[]).includes(code);

/** The most starts one version gets across every claim. */
export const MAX_ATTEMPTS = 2;
