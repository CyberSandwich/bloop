// An added file's row on the phone (design-surfaces.md, Phone: Add a File): the listed files' row, with the loader's
// fill and a line that says where the file is (core/copy-phone.js), and Cancel beside it. The server's staged rows
// are the truth for what exists; this page's own records (core/add.js) add progress, a preview and a reason.
/** @import {AddRec, PhonePage} from "../types.js" */
import { addLine } from "./copy-phone.js";
import { ICONS } from "./icons.js";
import { loader, setProgress } from "./loader.js";
import { rowFace, tickMark } from "./rows.js";
import { el, icon, setText } from "./ui.js";

const BUSY = ["preparing", "uploading", "waiting", "checking"];
const OFF = ["failed", "refused"];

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
  const item = /** @type {import("../../../src/shared/protocol.ts").Item} */ ({
    kind: "file",
    id: a.fileId ?? a.key,
    name: a.name,
    type: a.type,
    size: a.size,
  });
  const off = OFF.includes(a.state);
  const id = a.fileId;
  const input = !guest && id && !off ? el("input", { type: "checkbox", name: "item", value: id }) : null;
  input?.addEventListener("change", () => id && ticked(id, /** @type {HTMLInputElement} */ (input).checked));
  const busy = BUSY.includes(a.state);
  const row = el(input ? "label" : "div", { class: `row${busy ? " upload" : ""}${off ? " is-off" : ""}` }, [
    ...(busy ? [loader(a.name, null)] : []),
    ...(input ? [input] : []),
    ...rowFace(item, a.thumb),
    ...(input ? [tickMark()] : []),
  ]);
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

/** The fill and the line of every row not yet ready, in place: a rebuild would lose focus mid-upload. @param {HTMLElement} list @param {AddRec[]} adds */
export function paintAdds(list, adds) {
  for (const a of adds) {
    if (a.state === "ready") continue;
    const li = list.querySelector(`[data-add="${a.key}"]`);
    const part = li?.querySelector(".loader");
    if (part instanceof HTMLElement) setProgress(part, a.fraction);
    const line = li?.querySelector(".small");
    if (line instanceof HTMLElement) setText(line, addLine(a));
  }
}
