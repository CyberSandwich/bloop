// Where a text stands in its scrolling box, told as a place in the text and not as a height: the big screen and what drives it
// wrap the same text differently. `at` is the block at the box's top and how far into it that is (12.4: 40 percent into the
// thirteenth); the number of blocks is the end. A person scrolls freely, and at rest a start close by is moved to; the arrows
// and a tap go on by what the big screen shows.
import { still } from "./still.js";

/** The page of text on the big screen (css/stage.css has the same): its lines and its width in letters' heights. */
const BIG = { lines: 18, wide: 34 };
/** What a block at the box's top leaves over it, in letters' heights: less than the space before it, so no line is cut there. */
const GAP = 0.5;
/** So much of what was on show stays on show at a step. */
const KEPT = 2;
/** At rest this long (ms) a scroll has ended. */
const REST_MS = 140;
/** A place is told at most this often (ms) while the text moves, and always where it comes to rest. */
const TELL_MS = 500;
/** How near a start is moved to at rest, in lines: further ahead than behind, so that a small scroll is never taken back. */
const PULL = { ahead: 2.5, behind: 0.75 };

/**
 * @param {HTMLElement} box the scrolling `.fm-text`
 * @param {(at: number) => void} moved told where a hand has scrolled it to
 */
export function placeText(box, moved) {
  /** A text file's paragraphs stand in one block (library/preview-text.js). */
  const blocks = () =>
    /** @type {HTMLElement[]} */ (
      [...box.children].flatMap((n) => (n.firstElementChild?.matches(".fm-text-par") ? [...n.children] : [n]))
    );
  const end = () => box.scrollHeight - box.clientHeight;
  const line = () => Number.parseFloat(getComputedStyle(box).lineHeight) || 24;
  /** Each block's top, as the `scrollTop` that has it at the box's top. @param {HTMLElement[]} all */
  const tops = (all) => {
    const gap = GAP * Number.parseFloat(getComputedStyle(box).fontSize);
    return all.map((b, i) => (i ? b.offsetTop - gap : 0));
  };

  /** The place that a `scrollTop` has at the box's top. @param {number} y */
  function placeAt(y) {
    const all = blocks();
    if (y > 0 && y >= end() - 2) return all.length;
    const from = tops(all);
    const i = Math.max(0, from.filter((t) => t <= y + 1).length - 1);
    const [top = 0, next = box.scrollHeight] = from.slice(i, i + 2);
    return Math.round((i + Math.min(Math.max((y - top) / (next - top || 1), 0), 0.999)) * 1000) / 1000;
  }
  /** @param {number} to */
  function heightOf(to) {
    const all = blocks();
    if (to >= all.length) return end();
    const [top = 0, next = box.scrollHeight] = tops(all).slice(Math.floor(to), Math.floor(to) + 2);
    return Math.min(top + (to % 1) * (next - top), end());
  }

  /** It moves by itself: nothing of that is told. */
  let led = false;
  /** A finger is on it. */
  let held = false;
  let told = 0;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let rest;
  const scrollTo = (/** @type {number} */ top, smooth = true) =>
    box.scrollTo({ top, behavior: smooth && !still() ? "smooth" : "auto" });

  function rested() {
    if (held) {
      rest = setTimeout(rested, REST_MS);
      return;
    }
    if (led) {
      led = false;
      return;
    }
    told = 0;
    const y = box.scrollTop;
    const px = line();
    const near = tops(blocks()).find((t) => t - y > -PULL.behind * px && t - y < PULL.ahead * px);
    // At the end there is nothing to move to.
    if (near === undefined || Math.abs(near - y) < 1 || y >= end() - 2) return moved(placeAt(y));
    led = true;
    scrollTo(near);
    moved(placeAt(Math.min(near, end())));
  }
  box.addEventListener(
    "scroll",
    () => {
      clearTimeout(rest);
      rest = setTimeout(rested, REST_MS);
      const now = Date.now();
      if (led || now - told < TELL_MS) return;
      told = now;
      moved(placeAt(box.scrollTop));
    },
    { passive: true },
  );
  // A hand takes over from a move of its own.
  for (const type of ["wheel", "pointerdown"]) box.addEventListener(type, () => (led = false), { passive: true });
  box.addEventListener("touchstart", () => (held = true), { passive: true });
  for (const type of ["touchend", "touchcancel"])
    box.addEventListener(type, (e) => (held = /** @type {TouchEvent} */ (e).touches.length > 0), { passive: true });

  return {
    /** Moves it to where another device has it. @param {number} to @param {boolean} [smooth] */
    go(to, smooth = true) {
      const y = heightOf(to);
      if (Math.abs(y - box.scrollTop) < 1) return;
      led = true;
      scrollTo(y, smooth);
    },
    /** Whether there is more that way. @param {number} dir */
    can: (dir) => (dir > 0 ? box.scrollTop < end() - 2 : box.scrollTop > 0),
    /** On or back by what the big screen shows, from a start where one is near. @param {number} dir */
    step(dir) {
      const px = line();
      const all = blocks();
      // Larger letters are fewer on the big screen too; the same ones fill more lines of a narrower column.
      const zoom = Number.parseFloat(getComputedStyle(box).getPropertyValue("--zoom")) || 1;
      const big = { lines: BIG.lines / zoom, wide: BIG.wide / zoom };
      const wide = (all[0]?.offsetWidth ?? box.clientWidth) / Number.parseFloat(getComputedStyle(box).fontSize);
      const by = Math.min(
        box.clientHeight - KEPT * px,
        (big.lines - KEPT) * px * (big.wide / Math.min(wide, big.wide)),
      );
      const aim = Math.min(Math.max(box.scrollTop + dir * by, 0), end());
      // Never past what was on show: the start before the aim going on, the one after it going back.
      const from = tops(all);
      const starts = from.filter((t) => (dir > 0 ? t <= aim && t > aim - by / 2 : t >= aim && t < aim + by / 2));
      // Within a long block, a line's start.
      const top = from.filter((t) => t <= aim).at(-1) ?? 0;
      const within = top + Math.floor((aim - top) / px) * px;
      const y = aim === end() || aim === 0 ? aim : ((dir > 0 ? starts.at(-1) : starts[0]) ?? within);
      led = true;
      scrollTo(y);
      moved(placeAt(y));
    },
  };
}
