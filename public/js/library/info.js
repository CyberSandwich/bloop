// The Information rows of an item, for the pane and the info sheet: its identity, then what it holds, then its file facts
// and dates. A row with nothing to say is left out, never shown as "--". What the file itself says (a picture's size,
// camera, lens and moment taken, a video's length) is what the conversion read, never a place.
/** @import {Item, Tree} from "./tree.js" */

import { F } from "../core/copy-library.js";
import { C } from "../core/copy-library-chrome.js";
import { V } from "../core/copy-library-pane.js";
import { dateLabel } from "../shared/date.js";
import { clock } from "../shared/duration.js";
import { sizeLabel } from "../shared/units.js";
import { whenOf } from "./when.js";

/** @param {string} label @param {string} value @returns {[string, string][]} */
const row = (label, value) => (value ? [[label, value]] : []);

/** What a folder weighs: every file below it. @param {Tree} tree @param {Item} it @returns {number} */
export const bytesOf = (tree, it) =>
  it.isFolder ? (tree.kids.get(it.id) ?? []).reduce((n, kid) => n + bytesOf(tree, kid), 0) : it.bytes;

/** "3 Presentations, 1 Image": a folder's own items by type, most first. @param {Tree} tree @param {Item} it */
function contentsOf(tree, it) {
  /** @type {Map<string, number>} */
  const n = new Map();
  for (const kid of tree.kids.get(it.id) ?? []) {
    const name = kid.isFolder
      ? `${F.folder}s`
      : (C.group[/** @type {keyof typeof C.group} */ (kid.group)] ?? kid.group);
    n.set(name, (n.get(name) ?? 0) + 1);
  }
  return [...n]
    .sort((a, b) => b[1] - a[1])
    .map(([name, count]) => `${count} ${count === 1 ? name.replace(/s$/, "") : name}`)
    .join(", ");
}

/** "3024 x 4032 (12 MP)": a picture's size and its megapixels; a video's has no megapixels. @param {Item} it */
function dimsOf({ info, group }) {
  if (!info?.w || !info.h) return [];
  const mp = Math.round((info.w * info.h) / 1e6);
  return row(V.row.dims, `${V.row.size(info.w, info.h)}${group === "images" && mp ? ` (${V.row.mp(mp)})` : ""}`);
}

/** The moment taken, on the camera's own clock: "Nov 24, 2026 at 2:41 PM". @param {Item} it */
function takenOf({ info }) {
  const at = info?.taken ? new Date(info.taken) : null;
  if (!at || Number.isNaN(at.getTime())) return [];
  const clock = at.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  return row(V.row.taken, V.row.at(dateLabel(at.getTime(), { year: true }), clock));
}

/** "f/1.8, 1/120 s, ISO 64": whichever of the three the camera wrote. @param {Item} it */
function exposureOf({ info }) {
  const parts = [
    info?.fnum ? V.row.aperture(info.fnum) : "",
    info?.shutter ? V.row.shutter(info.shutter) : "",
    info?.iso ? V.row.iso(info.iso) : "",
  ];
  return row(V.row.exposure, parts.filter(Boolean).join(", "));
}

/** What the file says about itself, between its kind and its file facts. @param {Item} it */
function aboutOf(it) {
  const { info } = it;
  if (it.group === "images") {
    return [
      ...dimsOf(it),
      ...takenOf(it),
      ...row(V.row.camera, info?.camera ?? ""),
      ...row(V.row.lens, info?.lens ?? ""),
      ...exposureOf(it),
      ...row(V.row.software, info?.software ?? ""),
      ...row(V.row.colorSpace, info?.colorSpace ?? ""),
      ...row(V.row.profile, info?.profile ?? ""),
    ];
  }
  if (it.group === "videos")
    return [
      ...row(V.row.duration, info?.durationMs ? clock(Math.round(info.durationMs / 1000)) : ""),
      ...dimsOf(it),
      ...row(V.row.codec, info?.codec ?? ""),
      ...row(V.row.fps, info?.fps ? V.row.rate(info.fps) : ""),
      ...row(V.row.audio, info?.audio ?? ""),
    ];
  return [];
}

/**
 * @param {Tree} tree @param {Item} it @param {number} now
 * @returns {[label: string, value: string][]}
 */
export function infoRows(tree, it, now) {
  const where = it.parent === null ? F.rootName : (tree.byId.get(it.parent)?.name ?? "");
  const facts = [
    ...row(F.col.size, sizeLabel(bytesOf(tree, it))),
    ...row(V.row.where, where),
    ...(it.mod ? row(F.col.mod, whenOf(it.mod, now)) : []),
    ...(it.created ? row(F.col.created, whenOf(it.created, now)) : []),
    ...(it.days ? row(F.col.days, F.days(it.days)) : []),
  ];
  if (it.isFolder)
    return [
      ...row(F.col.kind, F.folder),
      ...row(V.row.items, String(it.count)),
      ...row(V.row.contents, contentsOf(tree, it)),
      ...facts,
    ];
  // Text and spreadsheets are read, not shown on a screen: no Last Presented.
  const deck = it.group === "presentations";
  const presented =
    deck || it.group === "images" || it.group === "videos" || (it.group === "documents" && !/^(txt|md)$/.test(it.ext));
  const pages = deck || it.group === "documents" ? String(it.pages || "") : "";
  return [
    ...row(F.col.kind, it.label),
    ...row(deck ? F.col.slides : V.row.pages, pages),
    ...aboutOf(it),
    ...facts,
    ...(presented ? row(F.col.presented, whenOf(it.shownAt, now)) : []),
  ];
}
