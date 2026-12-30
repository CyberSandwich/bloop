// The remote's state, no DOM (core/remote-ui.js draws it). While a command is on its way it shows the last tap, then
// the server's `shown` (PAIR-13).
/** @import {ErrorCode, Item, PhoneView, Shown, ShownCommand} from "../../../src/shared/protocol.ts" */
import { TUNE, tuneOf } from "../shared/session.js";
import { nextSeq, pagesOf, stepPage } from "./demo.js";
import { firstFile, onStage } from "./states.js";

/** The stored `shown`, else the first file's first page, as the screen starts. */
function current(/** @type {PhoneView} */ view) {
  const first = firstFile(view.items);
  return view.shown ?? (first ? { item: first.id, page: 1, present: false } : null);
}

/** What goes on the wire: `steps` is the screen's count, never sent back (PAIR-13). */
const wire = (/** @type {Shown} */ at) => {
  const { steps: _, ...rest } = at;
  return rest;
};
/** `at` for a command to another page or item: it opens at its start, with no build state. */
const newPage = (/** @type {Shown} */ at) => {
  const { step: _, steps: __, ...rest } = at;
  return rest;
};

/** The builds shown and the page's total, END resolved; `steps` is 0 until the screen has reported this page's. */
export function buildsOf(/** @type {Shown} */ at) {
  const steps = at.steps ?? 0;
  return { steps, step: at.step === -1 ? steps : Math.min(at.step ?? 0, steps) };
}

/** The build a Next (1) or Prev (-1) lands on, or null when it turns the page (no builds known, or none that way). */
export function buildTo(/** @type {Shown} */ at, /** @type {number} */ dir) {
  const { steps, step } = buildsOf(at);
  const to = step + dir;
  return steps && to >= 0 && to <= steps ? to : null;
}

/** Pages, a photo or a video; a link or a guest's deck is a card. */
export const canPresent = (/** @type {Item} */ item, /** @type {PhoneView} */ view) =>
  !!pagesOf(item, view) || onStage(item);

/**
 * The command a tap makes, or null if it changes nothing. A new item starts at page 1, or where this phone last saw it
 * (`left`), playing with sound (TUNE: a
 * screen that holds sound reports blocked again), presenting on if it can. Sound from blocked asks for sound. `step`
 * (Next, Prev) walks the builds, then turns the page (Prev opens the earlier page at its last build); `slide` turns
 * the page at its start. The result keeps `steps` while the command is out, so a second tap still walks builds. While
 * the screen is black a tap only brings the picture back, as a clicker's does, unless it stops or picks another item.
 * @param {PhoneView} view
 * @param {Shown} from
 * @param {{item: string} | {step: number} | {slide: number} | {present: true} | {play: true} | {sound: true} | {black: true}} tap
 * @param {{page: number, step?: number}} [left]
 * @returns {Shown | null}
 */
function command(view, from, tap, left) {
  const { black, ...at } = from;
  if (black && !("present" in tap) && !("item" in tap && tap.item !== at.item)) return at;
  if ("item" in tap) {
    const item = view.items.find((x) => x.id === tap.item);
    if (item?.kind !== "file") return null;
    const next = {
      ...newPage(at),
      item: item.id,
      page: 1,
      ...left,
      present: at.present && canPresent(item, view),
      ...TUNE,
    };
    return item.id === at.item && at.page === 1 && next.present === at.present ? null : next;
  }
  const item = view.items.find((x) => x.id === at.item);
  if (!item) return null;
  if ("black" in tap) return at.present && canPresent(item, view) ? { ...at, black: true } : null;
  if ("play" in tap) return { ...at, play: !tuneOf(at).play };
  if ("sound" in tap) return { ...at, sound: tuneOf(at).sound === "on" ? "off" : "on" };
  if ("present" in tap) return canPresent(item, view) ? { ...at, present: !at.present } : null;
  const pages = pagesOf(item, view);
  if (!pages) return null;
  const dir = "step" in tap ? tap.step : tap.slide;
  const to = "step" in tap ? buildTo(at, dir) : null;
  if (to !== null) return { ...at, step: to };
  const page = stepPage(at.page - 1, dir, pages.length) + 1;
  if (page === at.page) return null;
  return { ...newPage(at), page, ...("step" in tap && dir < 0 ? { step: -1 } : {}) };
}

/**
 * @typedef {{ok: true, value: PhoneView} | {ok: false, error: ErrorCode}} Answer
 * @param {{
 *   view: () => PhoneView | null,
 *   post: (command: ShownCommand) => Promise<Answer>,
 *   adopt: (view: PhoneView) => void,
 *   refused: (code: ErrorCode) => void,
 *   paint: () => void,
 *   now?: () => number,
 * }} io adopt renders, so the remote repaints
 */
export function createRemote(io) {
  let last = 0;
  let pending = 0;
  /** @type {Shown | null} */
  let mine = null;
  /** Where each item was last seen, so a deck left for a video comes back on its slide. @type {Map<string, {page: number, step?: number}>} */
  const places = new Map();
  const at = () => {
    const view = io.view();
    const now = pending ? mine : view && current(view);
    if (now) places.set(now.item, { page: now.page, ...(now.step === undefined ? {} : { step: now.step }) });
    return now;
  };
  return {
    at,
    /** A command is on its way. */
    busy: () => pending > 0,
    async tap(/** @type {Parameters<typeof command>[2]} */ tap) {
      const view = io.view();
      const from = at();
      const left = "item" in tap && tap.item !== from?.item ? places.get(tap.item) : undefined;
      const next = view && from && command(view, from, tap, left);
      if (!next) return;
      mine = next;
      pending += 1;
      io.paint();
      last = nextSeq(Math.max(last, view.seq), io.now?.());
      const res = await io.post({ ...wire(next), seq: last });
      pending -= 1;
      // A stale seq answers with the current view; an equal `v` is the state held.
      if (res.ok && res.value.v > (io.view()?.v ?? -1)) return io.adopt(res.value);
      if (!res.ok) io.refused(res.error);
      io.paint();
    },
  };
}
