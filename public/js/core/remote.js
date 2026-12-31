// The remote's state, no DOM (core/remote-ui.js draws it). While a command is on its way it shows the last tap, then
// the server's `shown` (PAIR-13).
/** @import {ErrorCode, Item, PhoneView, Shown, ShownCommand} from "../../../src/shared/protocol.ts" */
import { filmAt } from "../shared/film.js";
import { inPlayer } from "../shared/links.js";
import { TUNE, tuneOf } from "../shared/session.js";
import { nextSeq, pagesOf } from "./demo.js";
import { onStage } from "./states.js";
import { END, stepPage } from "./steps.js";

/** Whether it is a video: a film, or a link to one. */
export const isFilm = (/** @type {Item} */ item) => inPlayer(item) || (item.kind === "file" && item.show === "video");
/** A link with no player: looked at on this page alone, then opened on the big screen as a page of its own (core/link-ask.js). */
export const isPage = (/** @type {Item} */ item) => item.kind === "link" && !inPlayer(item);
/** What a command may name: a file, what stands with none, or a film's link. Any other link has its own way (core/link-ask.js). */
const steered = (/** @type {Item} */ item) => !isPage(item);

/** The stored `shown`, else the first item's first page, as the screen starts: a link's card, when more came behind one. */
function current(/** @type {PhoneView} */ view, /** @type {() => ReadonlySet<string>} */ lost) {
  if (view.shown) return view.shown;
  const first = view.items.some(steered) && (view.items.find((x) => !unseen(x, view, lost())) ?? view.items[0]);
  return first ? { item: first.id, page: 1, present: false } : null;
}

/** The taps that mean a place in a video. After any other it goes on by the server's own count: `time` is left out. */
const PLACES = ["item", "present", "play", "time"];
/** What goes on the wire: `steps` and `length` are the screen's, `since` the server's, never sent back (PAIR-13). @param {Shown} at @param {object} tap */
const wire = ({ steps: _, length: __, since: ___, time, ...rest }, tap) =>
  time !== undefined && PLACES.some((name) => name in tap) ? { ...rest, time } : rest;
/** Where a video is (shared/film.js), to a tenth of a second; at its start until somebody has said. @param {Shown} at @param {number} now the server's time */
export const timeOf = (at, now) => Math.round(10 * (filmAt({ ...at, time: at.time ?? 0 }, now) ?? 0)) / 10;
/** `at` with a video's place as it is now, before what it counts on by changes. @param {Shown} at @param {number} now @returns {Shown} */
const placed = (at, now) => (at.time === undefined ? at : { ...at, time: timeOf(at, now), since: now });
/** `at` for a command to another page or item: it opens at its start, with no build state. */
const newPage = (/** @type {Shown} */ at) => {
  const { step: _, steps: __, at: ___, zoom: ____, time: _____, since: ______, length: _______, ...rest } = at;
  return rest;
};

/** The builds shown and the page's total, END resolved; `steps` is 0 until the screen has reported this page's. */
export function buildsOf(/** @type {Shown} */ at) {
  const steps = at.steps ?? 0;
  return { steps, step: at.step === END ? steps : Math.min(at.step ?? 0, steps) };
}

/** The build a Next (1) or Prev (-1) lands on, or null when it turns the page (no builds known, or none that way). */
export function buildTo(/** @type {Shown} */ at, /** @type {number} */ dir) {
  const { steps, step } = buildsOf(at);
  const to = step + dir;
  return steps && to >= 0 && to <= steps ? to : null;
}

/** Pages, a photo, a film (a link's too), a text or a module; any other link or a guest's deck is a card. */
export const canPresent = (/** @type {Item} */ item, /** @type {PhoneView} */ view) =>
  !!pagesOf(item, view) || onStage(item) || inPlayer(item);

/** Whether there is nothing of a file to look at, now or later. @param {Item} item @param {PhoneView} view @param {ReadonlySet<string>} lost whose first page this phone could not read */
export const unseen = (item, view, lost) =>
  item.kind === "file" && (lost.has(item.id) || (!canPresent(item, view) && (!!item.held || !item.show)));

/**
 * The command a tap makes, or null if it changes nothing. A new item starts at page 1, or where this phone last saw it
 * (`left`), a film before its start and with sound (TUNE: a
 * screen that holds sound reports blocked again), presenting on if it can. Sound from blocked asks for sound. `step`
 * (Next, Prev) walks the builds, then turns the page (Prev opens the earlier page at its last build); `slide` turns
 * the page at its start, and `page` goes to one (a thumbnail, Home and End). The result keeps `steps` while the command is out, so a second tap still walks builds. While
 * the screen is black a tap only brings the picture back, as a clicker's does, unless it stops or picks another item.
 * @param {PhoneView} view
 * @param {Shown} from
 * @param {{item: string} | {page: number} | {step: number} | {slide: number} | {present: true, time?: number} | {play: true} | {sound: true} | {black: true} | {at: number} | {zoom: number} | {time: number}} tap `time`: a video's
 *   place in seconds; with `present`, where it stood on this page
 * @param {number} now the server's time
 * @param {{page: number, step?: number, at?: number, zoom?: number, time?: number}} [left]
 * @returns {Shown | null}
 */
function command(view, from, tap, now, left) {
  const { black, ...at } = from.black ? placed(from, now) : from;
  if (black && !("present" in tap) && !("item" in tap && tap.item !== at.item)) return at;
  if ("item" in tap) {
    const item = view.items.find((x) => x.id === tap.item);
    if (!item || !steered(item)) return null;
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
  if ("black" in tap) return at.present && canPresent(item, view) ? { ...placed(at, now), black: true } : null;
  if ("at" in tap) return tap.at === (at.at ?? 0) ? null : { ...at, at: tap.at };
  if ("zoom" in tap) return { ...at, zoom: tap.zoom };
  if ("play" in tap) return { ...at, play: !tuneOf(at).play, time: timeOf(at, now), since: now };
  if ("sound" in tap) return { ...at, sound: tuneOf(at).sound === "on" ? "off" : "on" };
  if ("present" in tap) {
    if (!canPresent(item, view)) return null;
    const next = { ...at, present: !at.present };
    // A video changes hands paused, where it is.
    return isFilm(item) ? { ...next, play: false, time: tap.time ?? timeOf(at, now), since: now } : next;
  }
  if ("time" in tap) return { ...at, time: tap.time, since: now };
  const pages = pagesOf(item, view);
  if (!pages) return null;
  if ("page" in tap) {
    const page = Math.min(Math.max(tap.page, 1), pages.length);
    return page === at.page ? null : { ...newPage(at), page };
  }
  const dir = "step" in tap ? tap.step : tap.slide;
  const to = "step" in tap ? buildTo(at, dir) : null;
  if (to !== null) return { ...at, step: to };
  const page = stepPage(at.page - 1, dir, pages.length) + 1;
  if (page === at.page) return null;
  return { ...newPage(at), page, ...("step" in tap && dir < 0 ? { step: END } : {}) };
}

/**
 * @typedef {{ok: true, value: PhoneView} | {ok: false, error: ErrorCode}} Answer
 * @param {{
 *   view: () => PhoneView | null,
 *   lost: () => ReadonlySet<string>,
 *   post: (command: ShownCommand) => Promise<Answer>,
 *   adopt: (view: PhoneView) => void,
 *   refused: (code: ErrorCode) => void,
 *   paint: () => void,
 *   now: () => number,
 * }} io adopt renders, so the remote repaints; `now`: the server's time
 */
export function createRemote(io) {
  let last = 0;
  let pending = 0;
  /** @type {Shown | null} */
  let mine = null;
  /** Where each item was last seen, so a deck left for a video comes back on its slide, a text at its line and size, a video at its moment. @type {Map<string, {page: number, step?: number, at?: number, zoom?: number, time?: number}>} */
  const places = new Map();
  /** The page looked at here (`isPage`), while the big screen keeps what it has. @type {string | null} */
  let aside = null;
  const at = () => {
    const view = io.view();
    if (aside && view?.items.some((x) => x.id === aside)) return { item: aside, page: 1, present: false };
    aside = null;
    const now = pending ? mine : view && current(view, io.lost);
    if (now) {
      const { page, step, at: line, zoom } = now;
      places.set(now.item, {
        page,
        ...(step !== undefined && { step }),
        ...(line !== undefined && { at: line }),
        ...(zoom !== undefined && { zoom }),
        ...(now.time !== undefined && { time: timeOf(now, io.now()) }),
      });
    }
    return now;
  };
  return {
    at,
    /** What the big screen shows now, whatever is looked at here. */
    presented: () => {
      const view = io.view();
      const now = pending ? mine : view && current(view, io.lost);
      return now?.present ? now.item : null;
    },
    /** A command is on its way. */
    busy: () => pending > 0,
    async tap(/** @type {Parameters<typeof command>[2]} */ tap) {
      const view = io.view();
      const looked = aside;
      if ("item" in tap) {
        const item = view?.items.find((x) => x.id === tap.item);
        aside = item && isPage(item) ? item.id : null;
        if (aside) return io.paint();
      }
      if (aside) return;
      const from = at();
      // Back from a page looked at here: the big screen has it, where it was.
      if (looked && "item" in tap && tap.item === from?.item) return io.paint();
      const left = "item" in tap && tap.item !== from?.item ? places.get(tap.item) : undefined;
      const next = view && from && command(view, from, tap, io.now(), left);
      if (!next) return;
      mine = next;
      pending += 1;
      io.paint();
      last = nextSeq(Math.max(last, view.seq), io.now());
      const res = await io.post({ ...wire(next, tap), seq: last });
      pending -= 1;
      // A stale seq answers with the current view; an equal `v` is the state held.
      if (res.ok && res.value.v > (io.view()?.v ?? -1)) return io.adopt(res.value);
      if (!res.ok) io.refused(res.error);
      io.paint();
    },
  };
}
