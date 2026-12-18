// An added file's row on the phone (design-surfaces.md, Phone: Add a File): the library's file row (core/rows.js fileRow)
// with the ring filling on its tile while it sends, the failed tile and its reason when refused, and Cancel beside it.
// The server's staged rows are the truth for what exists; this page's own records (core/add.js) add progress, a preview
// and a reason.
/** @import {AddRec, PhonePage} from "../types.js" */
import { addLine } from "./copy-phone.js";
import { itemLine } from "./format.js";
import { ICONS } from "./icons.js";
import { fileRow } from "./rows.js";
import { extTile, failedTile, pictureOr, ringTile, setRing } from "./tiles.js";
import { el, icon, setText } from "./ui.js";

const BUSY = ["preparing", "uploading", "waiting", "checking"];
const OFF = ["failed", "refused"];
/** The ring holds below full until the server answers (design.md, Loader). */
const RING_MAX = 0.99;
const sent = (/** @type {AddRec} */ a) => Math.min(a.fraction ?? 0, RING_MAX);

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

/** What a row is built from: a change in it rebuilds the list, any other change paints in place. @param {AddRec} a */
export const sigOf = (a) => `${a.key}:${a.state}:${a.retry}:${!!a.thumb}:${a.name}:${a.fileId}`;

/**
 * @param {AddRec} a
 * @param {boolean} guest a guest phone has no list and no Approve: its rows are not ticked
 * @param {(id: string, on: boolean) => void} ticked
 */
export function addRow(a, guest, ticked) {
  const off = OFF.includes(a.state);
  const busy = BUSY.includes(a.state);
  const id = a.fileId;
  // A row still on its way shows its ring where the tick box would be (design.md, Lists: no tick until it is done); it
  // stays chosen or not by a tap, its tint saying which, and a chosen one holds Approve until it lands (D10).
  const input = !guest && id && !off ? el("input", { type: "checkbox", name: "item", value: id }) : null;
  input?.addEventListener("change", () => id && ticked(id, /** @type {HTMLInputElement} */ (input).checked));
  // A ready file keeps its type and size; one on its way or refused says where it is or why.
  const line =
    a.state === "ready"
      ? itemLine(
          /** @type {import("../../../src/shared/protocol.ts").Item} */ ({ kind: "file", type: a.type, size: a.size }),
        )
      : addLine(a);
  const row = fileRow({
    tag: input ? "label" : "div",
    cls: [off && "is-off", busy && "is-off"],
    lead: input ? [input] : [],
    picture: [
      busy ? ringTile(sent(a), line) : off ? failedTile("thumb", a.reason) : pictureOr(a.thumb, () => extTile(a.type)),
    ],
    name: a.name,
    line: el("span", { class: "small" }, [line]),
    tick: !!input && !busy,
  });
  /** @param {string} act @param {string | null} name @param {(Node | string)[]} kids */
  const tool = (act, name, kids) =>
    el(
      "button",
      {
        type: "button",
        class: "row-act",
        "data-act": act,
        "data-key": a.key,
        "data-feature": `add-${act}`,
        ...(name ? { "aria-label": name } : {}),
      },
      kids,
    );
  return el(
    "li",
    {
      class: `has-tools${a.retry || a.state === "paused" ? " wide" : ""}`,
      "data-add": a.key,
    },
    [
      row,
      el("span", { class: "row-tools" }, [
        ...(a.retry ? [tool("retry", `Try ${a.name} Again`, ["Try Again"])] : []),
        ...(a.state === "paused" ? [tool("choose", null, ["Choose File"])] : []),
        tool("cancel", `${off ? "Remove" : "Cancel"} ${a.name}`, [icon(ICONS.x)]),
      ]),
    ],
  );
}

/** The ring and the line of every row not yet ready, in place: a rebuild would lose focus mid-upload. @param {HTMLElement} list @param {AddRec[]} adds */
export function paintAdds(list, adds) {
  for (const a of adds) {
    if (!BUSY.includes(a.state)) continue;
    const li = list.querySelector(`[data-add="${a.key}"]`);
    const tile = li?.querySelector(".fm-conv");
    if (tile) {
      setRing(tile, sent(a));
      tile.setAttribute("aria-label", addLine(a));
    }
    const line = li?.querySelector(".small");
    if (line instanceof HTMLElement) setText(line, addLine(a));
  }
}
