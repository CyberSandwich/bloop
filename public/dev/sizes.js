// The one list of viewport sizes (CSS px, width x height) the dev tools frame and sweep (frame.js, fit.js).
export const SIZES = [
  "320x480",
  "320x640",
  "390x844",
  "844x390",
  "768x1024",
  "1000x460",
  "1180x640",
  "1280x800",
  "1440x900",
  "2000x1060",
  "2560x1080",
  "2560x1440",
  "3840x2160",
];

/** `"390x844"` (or `390×844`) as numbers, or null. @param {string} text */
export function parseSize(text) {
  const m = /^(\d+)[x×](\d+)$/.exec(text.trim());
  return m ? { w: Number(m[1]), h: Number(m[2]) } : null;
}
