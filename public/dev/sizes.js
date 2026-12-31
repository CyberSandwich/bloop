// The one list of viewport sizes (CSS px, width x height) the dev tools frame and sweep (frame.js, fit.js), and why each
// is there. A browser's own bars are taken off, so a size is what the page gets.
/** @type {Record<string, string>} */
export const WHY = {
  "320x568": "narrowest phone, or 400% zoom",
  "375x667": "smaller phone upright",
  "667x375": "smaller phone sideways",
  "768x1024": "tablet upright, full screen",
  "1366x768": "laptop, full screen",
  "1080x1920": "tall screen",
  "3840x2160": "4K at 100%",
  "390x664": "common phone, bars shown",
  "390x745": "common phone, bars hidden",
  "430x739": "large phone, bars shown",
  "844x342": "phone sideways",
  "768x900": "tablet upright, tabs shown",
  "768x954": "tablet upright",
  "1180x746": "tablet sideways",
  "1366x633": "laptop, the shortest room",
  "1024x768": "4:3 projector",
  "1920x1080": "1080p, full screen",
  "2560x1080": "very wide",
  "2560x1440": "the largest usual monitor; 4K at 200% is 1920x1080",
};
export const SIZES = Object.keys(WHY);

/** `"390x844"` (or `390×844`) as numbers, or null. @param {string} text */
export function parseSize(text) {
  const m = /^(\d+)[x×](\d+)$/.exec(text.trim());
  return m ? { w: Number(m[1]), h: Number(m[2]) } : null;
}
