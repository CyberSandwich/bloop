// A length of time as a clock: the one formatter for a countdown and a video's duration. Pure, no DOM.

/** "1:05", "0:12", "1:02:03": whole seconds, never negative. @param {number} seconds @returns {string} */
export function clock(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = String(Math.floor(s / 60) % 60);
  return `${h ? `${h}:${m.padStart(2, "0")}` : m}:${String(s % 60).padStart(2, "0")}`;
}
