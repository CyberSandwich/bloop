// Glass and motion only where the PC carries them: the frames after each draw of a module are watched, and once too many
// came late, modules on this page stand on solid ground and still, until the page is closed. Never back within a page:
// ground that comes and goes is worse than plain ground. Between draws nothing runs.

/** Of the last `of` frames watched, more than `late` that took over `ms` mean a slow PC. A gap over `away` is a page that slept. */
export const SLOW = { ms: 50, late: 12, of: 60, away: 1000 };
/** Frames watched after a draw. */
const AFTER_DRAW = 30;

/** What a host's own values replace: the glass tokens by the solid ones, the lengths of movement by none (css/base.css). */
const PLAIN = {
  "--glass": "var(--glass-solid)",
  "--glass-firm": "var(--glass-solid)",
  "--glass-clear": "var(--glass-solid)",
  "--bar-glass": "var(--bar-glass-solid)",
  "--glass-filter": "none",
  "--glass-soft-filter": "none",
  "--glass-clear-filter": "none",
  ...Object.fromEntries(["pop", "quick", "out", "in", "fade", "enter"].map((name) => [`--dur-${name}`, "0.01ms"])),
};

let plain = false;
/** The last frames watched, true for a late one. @type {boolean[]} */
let frames = [];
/** The modules standing on this page. @type {Set<HTMLElement>} */
const hosts = new Set();

/** @param {HTMLElement} host */
const strip = (host) => {
  for (const [name, value] of Object.entries(PLAIN)) host.style.setProperty(name, value);
};

/** Whether this page found its PC too slow. */
export const isPlain = () => plain;

/** Every module on this page stands plain from now; the gallery asks for it to show that look. */
export function turnPlain() {
  plain = true;
  for (const host of hosts) strip(host);
}

/** Notes one frame's length; at the limit every host goes plain. @param {number} gap ms since the frame before */
function note(gap) {
  if (gap > SLOW.away) return;
  frames = [...frames, gap > SLOW.ms].slice(-SLOW.of);
  if (frames.filter(Boolean).length > SLOW.late) turnPlain();
}

/**
 * Watches the frames of the module in `host`: `drawn` after each draw, `stop` when it leaves.
 * @param {HTMLElement} host
 */
export function watch(host) {
  hosts.add(host);
  if (plain) strip(host);
  let left = 0;
  let last = 0;
  let asked = 0;
  /** @param {number} at */
  const frame = (at) => {
    if (last) note(at - last);
    last = at;
    left -= 1;
    asked = left > 0 && !plain ? requestAnimationFrame(frame) : 0;
  };
  return {
    drawn() {
      if (plain) return;
      left = AFTER_DRAW;
      if (asked) return;
      last = 0;
      asked = requestAnimationFrame(frame);
    },
    stop() {
      cancelAnimationFrame(asked);
      hosts.delete(host);
    },
  };
}
