// State to view mapping: the server's view plus what only the client knows become one state key; the phone's is in
// phone/states.js. Pure; the pages render the key through their copy (core/copy-phone.js, core/copy-screen.js).
/** @import {FileItem, Item, PhoneView, ScreenStateKey, ScreenView} from "../../../src/shared/protocol.ts" */
/** @import {ScreenCtx} from "../types.js" */
import { staged, stands } from "../shared/stage.js";

/**
 * The file an approval launches: the first item, if it is a file; else null. Behind a module no file launches (the
 * server asks the same: `launchIndex`, src/worker/items.ts).
 * @param {Item[]} items
 * @returns {FileItem | null}
 */
export const firstFile = ([first]) => (first?.kind === "file" ? first : null);

/**
 * What stands with no pages: a photo, a video, a text or a module. Never a deck of any type, converting or not: its pages come
 * from its bundle, and a photo's link ask (viewer.js `image`) would mark it refused. @param {Item | null} item
 */
export const onStage = (item) => stands(item) && !(item?.kind === "file" && item.show === "deck");

/**
 * Whether an item opens apart from the screen's page, in an app or a window of its own: the file the approval launched,
 * when it cannot stand. Not one that came to lead an open session, which nothing launched.
 * @param {ScreenView | PhoneView} v
 * @param {Item | null} [item] the first file when not said
 */
export const opensApart = (v, item = firstFile(v.items)) =>
  !!item && item === firstFile(v.items) && !stands(item) && (v.state !== "open" || !!v.openMode || !v.shown);

/**
 * A live session whose item on stage is in the screen's own viewer: the one shown, else the first. A deck still
 * converting counts (the viewer holds its place until the pages arrive), and links alone: nothing launches there.
 * @param {ScreenView | PhoneView | null} v
 */
export const liveViewable = (v) => v?.mode === "live" && !opensApart(v, staged(v.items, v.shown));

/**
 * A live session's PDF with no pages for the viewer, behind the first file: nothing launched it, so the room screen's Open does.
 * @param {ScreenView | PhoneView | null} v @param {Item | null | undefined} item
 */
export const opensByHand = (v, item) =>
  v?.mode === "live" && item?.kind === "file" && item.type === "pdf" && !stands(item);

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
    case "choosing":
      if (v.stagedCount > 0) return "files_waiting";
      return v.state === "claimed" ? "scanned" : "choosing";
    case "approved":
    case "opening":
    case "open":
      // The page shows the item itself, so a reload or a lost frame lands here too.
      if (v.mode === "demo" || liveViewable(v)) return "demo_open";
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
