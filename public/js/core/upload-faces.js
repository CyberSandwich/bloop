// The pill's faces: what it shows for one file in flight, for several, for a duplicate and for a paused row. Each takes
// the engine's snapshot and the controls the pill owns, and returns the pill's props, what the polite region says and
// how long the face stays once it is done. Nothing here touches the page.
/** @import {Batch, FileSnap} from "./upload/rec.js" */
import { FORMATS, isFormat } from "../shared/formats.js";
import { extOf } from "./drop.js";
import { ICONS } from "./icons.js";
import { lineOf, starting, T, titleOf } from "./upload-copy.js";
import { progressLine } from "./upload-format.js";

export const SAVED_MS = 2000;
const ACTION_MS = 8000;

/** What the engine's files are drawn with; any other glyph is a document's. */
const ICON_OF = { deck: ICONS.presentation, image: ICONS.image, video: ICONS.film };

/** @param {string} name @returns {import("../types.js").IconPart[]} */
export function glyphOf(name) {
  const ext = extOf(name);
  return (isFormat(ext) && ICON_OF[/** @type {keyof typeof ICON_OF} */ (FORMATS[ext].glyph)]) || ICONS["file-text"];
}

/**
 * The controls a face puts in the pill's slot, each the same node on every render of a file (the pill's `keep`).
 * @typedef {object} Controls
 * @property {(f: FileSnap) => HTMLElement} again
 * @property {(f: FileSnap, where: string) => HTMLElement[]} holder Pause or Resume, or none
 * @property {(f: FileSnap, where: string) => HTMLElement} closer
 * @property {(f: FileSnap, where: string) => HTMLElement} keepBoth
 * @property {(f: FileSnap, where: string) => HTMLElement} skipper
 * @property {(f: FileSnap) => HTMLElement} choose
 * @property {(f: FileSnap) => HTMLElement} retry
 * @property {() => HTMLElement} cancelAll
 */
/** @typedef {{props: Record<string, any>, say: string, leaveMs: number | null}} Face */

/**
 * One file in flight, saved or settling.
 * @param {FileSnap} f
 * @param {object} io
 * @param {boolean} io.added it went onto Up Next
 * @param {HTMLElement | null} io.action the Add to Up Next button, when it is offered
 * @param {boolean} io.waitingLong
 * @param {(v: number | null) => number | null} io.level the fill, never going back
 * @param {Controls} io.controls
 * @returns {Face}
 */
export function singleFace(f, { added, action, waitingLong, level, controls }) {
  const done = f.state === "saved";
  const settling = f.state === "checking" || f.state === "unsettled";
  const text = lineOf(f, waitingLong);
  const title = titleOf(f, added);
  const slot =
    f.state === "unsettled"
      ? [controls.again(f)]
      : settling || done
        ? action
          ? [action]
          : []
        : [...controls.holder(f, "pill"), controls.closer(f, "pill")];
  return {
    props: {
      title,
      wrap: f.state === "unsettled",
      line: text,
      label: T.aria.pill(f.name),
      glyph: glyphOf(f.name),
      fill: starting(f) ? level(null) : level(settling || done ? 1 : f.fraction),
      sheen: !["waiting", "unsettled", "user-paused"].includes(f.state) && !done,
      press: null,
      slot,
    },
    say: f.state === "waiting" ? text : f.state === "user-paused" ? T.pausedSay : title,
    leaveMs: done ? (action ? ACTION_MS : SAVED_MS) : null,
  };
}

/**
 * Several files: one pill that opens the sheet.
 * @param {FileSnap[]} files @param {Batch} batch
 * @param {{level: (v: number | null) => number | null, open: () => void, controls: Controls}} io
 * @returns {Face & {title: string}}
 */
export function severalFace(files, batch, { level, open, controls }) {
  const saved = files.filter((f) => f.state === "saved").length;
  const { active } = batch;
  const title = active ? T.uploadingMany(files.length) : T.savedMany(saved);
  return {
    title,
    props: {
      title,
      label: T.uploadingMany(files.length),
      line: active ? progressLine(batch.loaded, batch.total, batch.etaMs) : "",
      glyph: ICONS["file-text"],
      fill: level(active ? batch.fraction : 1),
      sheen: active,
      press: open,
      slot: active ? [controls.cancelAll()] : [],
    },
    say: files.some((f) => f.state === "waiting") ? T.waiting : title,
    leaveMs: active ? null : SAVED_MS,
  };
}

/**
 * A file the owner already has saved: Keep Both is the action, the close is Skip.
 * @param {FileSnap} f @param {Controls} controls
 * @returns {Face}
 */
export function duplicateFace(f, controls) {
  return {
    props: {
      title: T.duplicate,
      line: T.twinLine(f.name, f.twinFolder),
      label: T.aria.duplicate(f.name),
      glyph: glyphOf(f.name),
      fill: null,
      sheen: false,
      press: null,
      slot: [controls.keepBoth(f, "pill"), controls.skipper(f, "pill")],
    },
    say: T.aria.duplicate(f.name),
    leaveMs: null,
  };
}

/** @param {FileSnap} f @param {Controls} controls @returns {Face} */
export function pausedFace(f, controls) {
  const title = T.pausedTitle(f.name);
  return {
    props: {
      title,
      wrap: true,
      line: T.pausedLine,
      label: title,
      glyph: glyphOf(f.name),
      fill: null,
      sheen: false,
      press: null,
      slot: [controls.choose(f), controls.closer(f, "pill")],
    },
    say: title,
    leaveMs: null,
  };
}
