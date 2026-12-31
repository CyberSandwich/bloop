// The retry policy for a conversion row's `derived.error` (seam: convert). Pure.
import { DAY_MS, HOUR_MS } from "../../../public/js/shared/units.js";

/** A new container may be started once more for these (`MAX_ATTEMPTS`). */
export const RETRYABLE = ["start_failed", "interrupted", "store_failed"] as const;

export const isRetryable = (code: string): boolean => (RETRYABLE as readonly string[]).includes(code);

/** A file whose type had no converter when it was tried. A final failure that a new kind lifts: the sweep tries it again. */
export const UNSUPPORTED = "unsupported";

/**
 * Final failures the file itself causes (damaged, too large, not what it says). They never count toward the breaker's
 * trip, or a few people's bad files would turn conversion off for everyone; any other code, a new one included, does.
 */
const FILE_FAULTS: readonly string[] = [
  "bad_magic",
  "bad_archive",
  "bomb",
  "too_large",
  "too_many_pages",
  "bad_page_size",
  "bad_media",
  "convert_failed",
  UNSUPPORTED,
];

export const isOurFault = (code: string | null): boolean => !FILE_FAULTS.includes(code ?? "internal");

/**
 * Skips that follow a day's take: the sweep leaves them to the next UTC day, since each retry would spend the
 * allowance again (`month_budget` and `copies_full` too: they ask once a day until the month is over or files are deleted). The page shows them as a wait
 * carrying their code, never as a failure the user must retry.
 */
export const DAY_HELD = ["daily_budget", "month_budget", "daily_limit", "crash_limit", "copies_full", "busy"] as const;

/**
 * The most starts one version gets across every claim: the brake on a file that brings its converter down. A start that
 * never reached the converter gives its place back (`giveBackAttempt`); a user's Try Again counts afresh.
 */
export const MAX_ATTEMPTS = 2;

/**
 * The sweep takes a failed file with a start to spare again (a converter that did not start, or a run cut off): after a
 * wait that grows with how long it has been failing (`factor` times that, five minutes at least, `capMs` at most), and
 * for `giveUpMs` from then, then no more. Where the converter never started, the retry takes no unit of the day's
 * conversions: the file paid for the one it never got.
 */
export const START_RETRY = { factor: 3, capMs: 6 * HOUR_MS, giveUpMs: 7 * DAY_MS } as const;
