// A length of time as a clock: the one formatter for a countdown and a video's duration. Pure, no DOM. A countdown is here
// and not in core/format.js, so the phone's first load takes it without the format table.

/** "1:05", "0:12", "1:02:03": whole seconds, never negative. @param {number} seconds @returns {string} */
export function clock(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = String(Math.floor(s / 60) % 60);
  return `${h ? `${h}:${m.padStart(2, "0")}` : m}:${String(s % 60).padStart(2, "0")}`;
}

/** "1:05", "11:59:57": the time left, never negative. @param {number} ms */
export const countdown = (ms) => clock(Math.ceil(ms / 1000));
