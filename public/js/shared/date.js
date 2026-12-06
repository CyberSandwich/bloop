// The one date and clock format, US English, on Intl: "Nov 30", or "Nov 30, 2026" with `year`; "11:35" for a clock.

/** @param {number} ms @param {{year?: boolean, timeZone?: string | undefined}} [opts] */
export const dateLabel = (ms, { year = false, timeZone } = {}) =>
  new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    ...(year ? { year: "numeric" } : {}),
    ...(timeZone ? { timeZone } : {}),
  }).format(ms);

/** Wall-clock time on 24 hours, "09:05". @param {number | Date} ms @param {string} [timeZone] */
export const clockLabel = (ms, timeZone) =>
  new Intl.DateTimeFormat("en-US", {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    ...(timeZone ? { timeZone } : {}),
  }).format(ms);
