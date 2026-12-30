// The phone's added files (design.md, Phone: Add a File), as its chooser lists them (phone/feed.js) and its
// words count them. The server's staged rows are the truth for what exists; this page's own records (core/add.js) add
// progress, a preview and a reason.
/** @import {AddRec, PhonePage} from "../types.js" */

/** Still on its way to the server. @type {readonly AddRec["state"][]} */
const COMING = ["preparing", "uploading", "waiting", "checking"];

/**
 * Whether a guest's files can be shown now: one is ready, and none is still on its way, since Show takes the ready ones
 * alone and ends the adding.
 * @param {Pick<PhonePage, "adds" | "view">} c
 */
export const allIn = ({ adds, view }) =>
  !!view?.staged.some((r) => r.ready) && !adds.some((a) => COMING.includes(a.state));

/**
 * The page's added files: its own records, after the server's staged rows this page holds none for (a reload).
 * @param {Pick<PhonePage, "adds" | "view">} c
 * @returns {AddRec[]}
 */
export function addedRows({ adds, view }) {
  const own = new Set(adds.map((a) => a.fileId));
  const kept = (view?.staged ?? [])
    .filter((r) => !own.has(r.id))
    .map(
      (r) =>
        /** @type {AddRec} */ ({
          key: r.id,
          name: r.name,
          size: r.size,
          type: r.type,
          thumb: null,
          state: r.ready ? "ready" : "paused",
          fraction: null,
          reason: "",
          retry: false,
          uid: null,
          fileId: r.id,
          kind: "file",
        }),
    );
  return [...kept, ...adds];
}
