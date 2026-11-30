// The one date format, US English, on Intl: "Nov 30", or "Nov 30, 2026" with `year`.

/** @param {number} ms @param {{year?: boolean, timeZone?: string}} [opts] */
export const dateLabel = (ms, { year = false, timeZone } = {}) =>
  new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    ...(year ? { year: "numeric" } : {}),
    ...(timeZone ? { timeZone } : {}),
  }).format(ms);
