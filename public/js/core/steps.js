// core/steps.js: the builds of an animated deck, in bloop's terms and the player's. Pure (no page). bloop counts a page's
// builds as `step` 0..clicks, the clicks PowerPoint asks for. The player counts completed groups, and a first group that
// plays by itself on entry is one of them: player step = step + auto, and bloop never seeks below `auto`. The agreement
// check is the one gate between the converter's reading of a deck and the container's XML reading of it (r17 plan s0).

/** A step that asks for the last build of its page. */
export const END = -1;
/** The most builds a page carries: the pairing's `shown.step` bound (src/shared/contract/pairing.ts). */
export const MAX_STEPS = 99;

/** The page after a step, held at either end; pages from 0. */
export const stepPage = (/** @type {number} */ at, /** @type {number} */ by, /** @type {number} */ count) =>
  Math.min(count - 1, Math.max(0, at + by));

/**
 * One slide of the stored `slides.json` `timing`, in presentation order, hidden slides included.
 * @typedef {{hidden?: boolean, clicks: number, auto?: boolean | number, triggers?: boolean | number}} SlideTiming
 */
/** One page the audience can reach: its builds, whether the first plays itself, and its slide in the player. @typedef {{clicks: number, auto: 0 | 1, slide: number}} Page */

/** @param {unknown} t @returns {t is SlideTiming} */
const usable = (t) => {
  const s = /** @type {SlideTiming | null} */ (t);
  return !!s && typeof s === "object" && Number.isInteger(s.clicks) && s.clicks >= 0;
};

/**
 * The pages of a deck: its visible slides in order. Empty when the timing is not a usable list.
 * @param {unknown} timing
 * @returns {Page[]}
 */
export function pagePlan(timing) {
  if (!Array.isArray(timing) || !timing.every(usable)) return [];
  return timing.flatMap((t, slide) => (t.hidden ? [] : [{ clicks: t.clicks, auto: t.auto ? 1 : 0, slide }]));
}

/**
 * A request for (page, step) as the deck can show it: the page held in range, END the last build, and a step past the
 * last build the next page at step 0 (held at the last build on the last page). Page is 1-based.
 * @param {Page[]} pages
 * @param {number} page
 * @param {number} step
 * @returns {{page: number, step: number, steps: number}}
 */
export function resolve(pages, page, step) {
  let at = Math.min(Math.max(Number.isInteger(page) ? page : 1, 1), pages.length);
  const clicks = (/** @type {number} */ n) => pages[n - 1]?.clicks ?? 0;
  let s = step === END ? clicks(at) : Math.max(Number.isInteger(step) ? step : 0, 0);
  if (s > clicks(at)) {
    if (at < pages.length) {
      at += 1;
      s = 0;
    } else s = clicks(at);
  }
  return { page: at, step: s, steps: clicks(at) };
}

/**
 * Where the player sits for a resolved (page, step).
 * @param {Page[]} pages
 * @param {number} page
 * @param {number} step
 */
export const toPlayer = (pages, page, step) => ({
  slide: pages[page - 1]?.slide ?? 0,
  step: step + (pages[page - 1]?.auto ?? 0),
});

/**
 * bloop's place for a player's (slide, step); null for a slide that is no page.
 * @param {Page[]} pages
 * @param {number} slide
 * @param {number} step completed groups, the one in flight counted
 * @returns {{page: number, step: number, steps: number} | null}
 */
export function fromPlayer(pages, slide, step) {
  const i = pages.findIndex((p) => p.slide === slide);
  const p = pages[i];
  return p
    ? {
        page: i + 1,
        step: Math.min(Math.max(step - p.auto, 0), p.clicks),
        steps: p.clicks,
      }
    : null;
}

/**
 * Whether the player and the XML agree on this deck, and the pages mapped onto the player's slides. Fails (the deck
 * stays on images) on: a converter diagnostic, a slide count that fits neither all slides nor the visible ones, a
 * trigger sequence, a slide whose groups less its auto group differ from its clicks, or more builds than a page can carry.
 * @param {unknown} timing
 * @param {{slides: number, steps: number[], diagnostics: number}} player
 * @returns {{ok: true, pages: Page[]} | {ok: false, reason: "timing" | "diagnostics" | "slides" | "triggers" | "steps"}}
 */
export function check(timing, player) {
  const pages = pagePlan(timing);
  if (!pages.length || !Array.isArray(timing)) return { ok: false, reason: "timing" };
  if (player.diagnostics > 0) return { ok: false, reason: "diagnostics" };
  /** @type {SlideTiming[]} */
  const slides = timing;
  const all = player.slides === slides.length;
  if (!all && player.slides !== pages.length) return { ok: false, reason: "slides" };
  if (slides.some((t) => t.triggers)) return { ok: false, reason: "triggers" };
  // The player's slide j is the XML's slide `of[j]`.
  const of = all ? slides.map((_, i) => i) : pages.map((p) => p.slide);
  const agree = of.every((i, j) => {
    const t = /** @type {SlideTiming} */ (slides[i]);
    return player.steps[j] === t.clicks + (t.auto ? 1 : 0) && t.clicks <= MAX_STEPS;
  });
  if (!agree) return { ok: false, reason: "steps" };
  const slideOf = (/** @type {number} */ i) => of.indexOf(i);
  return {
    ok: true,
    pages: pages.map((p) => ({ ...p, slide: slideOf(p.slide) })),
  };
}
