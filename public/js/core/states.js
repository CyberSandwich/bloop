// State to view mapping: the server's view plus what only the client knows become one state key; the phone's is in
// phone/states.js. Pure; the pages render the key through their copy (core/copy-phone.js, core/copy-screen.js).
/** @import {FileItem, Item, PhoneView, ScreenStateKey, ScreenView} from "../../../src/shared/protocol.ts" */
/** @import {ScreenCtx} from "../types.js" */

/**
 * The first file of a view's items, or null: the one an approval launches.
 * @param {Item[]} items
 * @returns {FileItem | null}
 */
export const firstFile = (items) => /** @type {FileItem | undefined} */ (items.find((i) => i.kind === "file")) ?? null;

/**
 * A photo or a video: a file with no pages. Never a deck of any type, converting or not: its pages come from its
 * bundle, and a photo's link ask (viewer.js `image`) would mark it refused. @param {Item | null} item
 */
export const onStage = (item) =>
  item?.kind === "file" && item.show !== "deck" && item.type !== "pptx" && item.type !== "pdf";

/** What the screen's own viewer shows of an approved file (a PDF still goes the open way). @type {readonly string[]} */
const VIEWED = ["deck", "image", "video"];

/**
 * A live set's first file the room screen shows itself, from its converted pages or its own bytes, unless the phone
 * chose the app (`via`); a guest's added files are items like any other. A deck still converting counts: the viewer
 * holds its place until the pages arrive.
 * @param {ScreenView | PhoneView | null} v
 */
export function liveViewable(v) {
  if (v?.mode !== "live" || v.shown?.via === "app") return false;
  return VIEWED.includes(firstFile(v.items)?.show ?? "");
}

/** A deck whose conversion has not finished: its flags arrive with `derivedReady`; a held one never will. @param {Item | null} item */
export const converting = (item) => item?.kind === "file" && item.show === "deck" && !item.derived && !item.held;

/** A deck shown as a PDF is the fallback; a file that is a PDF is just opened as one. */
export const pdfKey = (/** @type {ScreenView | PhoneView} */ v) =>
  firstFile(v.items)?.type === "pdf" ? "pdf_file" : "pdf_fallback";

/**
 * Whether a PDF view can exist: a PDF is its own, and a source converts a deck. A guest's deck and any photo or video
 * have none (the route answers `pdf_unavailable`).
 * @param {ScreenView | null} v
 */
export function hasPdf(v) {
  const type = firstFile(v?.items ?? [])?.type;
  return type === "pdf" || (type === "pptx" && v?.kind !== "guest");
}

/**
 * @param {ScreenCtx} c
 * @returns {ScreenStateKey}
 */
export function screenKey(c) {
  if (c.limited) return "rate_limited";
  if (c.link === "offline") return "offline";
  if (c.link === "blocked") return "network_blocked";
  if (c.link === "down") return "service_down";
  if (c.errored) return "error";
  const v = c.view;
  if (!v) return "offline";
  switch (v.state) {
    case "claimed":
      return v.stagedCount > 0 ? "files_waiting" : "scanned";
    case "choosing":
    case "uploading":
      return "choosing";
    case "offered":
      return "files_waiting";
    case "approved":
    case "opening":
    case "open":
      // The page shows the file itself, so a reload or a lost frame lands here too.
      // So do links alone: with no file, nothing is launched, fetched or reported.
      if (v.mode === "demo" || liveViewable(v) || !firstFile(v.items)) return "demo_open";
      if (v.state === "approved") return "approved";
      if (v.openMode === "download") return "open_fallback";
      if (v.openMode === "pdf") return pdfKey(v);
      return v.state === "opening" ? "opening" : "open";
    case "ended":
      return "ended";
    case "closed":
      return "service_down";
    default:
      return "waiting";
  }
}
