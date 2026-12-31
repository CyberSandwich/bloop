// Whose keys a chord names: read from first paint, apart from how a chord is written (chords.js), which comes later.
export const isMac = /mac|iphone|ipad/i.test(
  /** @type {any} */ (navigator).userAgentData?.platform ?? navigator.platform,
);
