// The one owner of time and byte units, for the Worker and the pages (tools/gate.mjs `literals` fails a copy).
export const MINUTE_MS = 60_000;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;

/** A page's waits between the tries of one upload request. The Worker's bound on part sends follows their number. */
export const UPLOAD_RETRY_MS = [1000, 3000, 9000];

/** The least a picture's address in the library's answer lives; the Worker ends it on a boundary of this, so at most twice as long. */
export const PICTURE_MS = 150_000;

/** UTC midnight at or before `ms`. @param {number} ms @returns {number} */
export const dayStart = (ms) => Math.floor(ms / DAY_MS) * DAY_MS;
/** @param {number} seconds @returns {number} */
export const secToMs = (seconds) => seconds * 1000;
/** The whole seconds a Retry-After names for a wait of `ms`: at least 1. @param {number} ms @returns {number} */
export const retrySeconds = (ms) => Math.max(1, Math.ceil(ms / 1000));
/** Whether a proof stamped `at` (ms; null for none) still counts `seconds` later. @param {number | null} at @param {number} now @param {number} seconds @returns {boolean} */
export const fresh = (at, now, seconds) => at !== null && now - at <= secToMs(seconds);

export const KIB = 1024;
export const MIB = KIB * KIB;
export const GIB = KIB * MIB;

/** One decimal under 10, whole above, never a trailing ".0". @param {number} n @returns {string} */
export const shortNumber = (n) => (n < 10 ? String(Math.round(n * 10) / 10) : String(Math.round(n)));

/** The one size label: "340 KB", "2 MB", "3.4 MB", "1.2 GB" (1024 steps, as the caps count). @param {number} bytes @returns {string} */
export function sizeLabel(bytes) {
  if (bytes < MIB) return `${bytes && Math.max(1, Math.round(bytes / KIB))} KB`;
  if (bytes < GIB) return `${shortNumber(bytes / MIB)} MB`;
  return `${shortNumber(bytes / GIB)} GB`;
}
