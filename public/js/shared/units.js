// The one owner of time and byte units, for the Worker and the pages (tools/gate.mjs `literals` fails a copy).
export const MINUTE_MS = 60_000;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;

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
