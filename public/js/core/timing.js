// Client timings: what a page draws and asks by; the server decides what is valid.
import { MINUTE_MS } from "../shared/units.js";
/**
 * How long before a code hard-expires the screen asks for the next one: the time it stays good once it is off the screen.
 * The server's CODE_GRACE_SECONDS (wrangler.jsonc), held equal by PAIR-01.
 */
export const CODE_GRACE_MS = 40_000;
export const ENDED_QR_RETURN_MS = 3000;
/** Session Ended stays this long when it says what to clean up, or on the demo (its Get Started link). */
export const ENDED_HOLD_MS = 10_000;
/** A tap or Enter this soon after Session Ended shows is the tail of the press that ended it, not a skip. */
export const ENDED_SKIP_GRACE_MS = 500;
export const ERROR_RECOVER_MS = 5000;
/**
 * Download starts a link it already started again for this long, and this many times in all, instead of minting one
 * against that item's LINK_MINTS_PER_ITEM. Both stay well inside the server's LINK_FETCH_WINDOW_SECONDS and LINK_MAX_FETCHES,
 * which a browser may spend more than once per start.
 */
export const DOWNLOAD_REUSE_MS = MINUTE_MS;
export const DOWNLOAD_STARTS_PER_LINK = 3;
/** How long a session's slide, already loaded, stays once the screen is offline: a gap must not blank a talk. */
export const OFFLINE_HOLD_MS = 5 * MINUTE_MS;
/** An approved screen that has received no link by now asks for one. */
export const RELINK_WAIT_MS = 1500;

/** A hidden tab's socket quiet this long is dropped (its timers are throttled, so pings are not counted); the Worker's window too. */
export const SILENCE_MS = 70_000;
