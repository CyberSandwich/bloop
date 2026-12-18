// The phone page's list: the files to tick (a demo's items, a live source's files, the files this phone added) and, in
// a session, the items shown. It also asks the server for the files and keeps the ticks.
/** @import {Entry, Item} from "../../../src/shared/protocol.ts" */
import { addRow } from "../core/add-rows.js";
import { thumbOf } from "../core/demo.js";
import { loadFiles } from "../core/files.js";
import { ago, itemLine, itemName } from "../core/format.js";
import { ICONS } from "../core/icons.js";
import { fileRow, joinRuns, linkRow, rowFace, splitAt, stubRow } from "../core/rows.js";
import { extTile, pictureOr } from "../core/tiles.js";
import { byId, el, icon } from "../core/ui.js";
import { orderItems } from "../shared/session.js";
import { api, c, look } from "./page.js";

/**
 * @param {{render: () => void, fail: (code: import("../../../src/shared/protocol.ts").ErrorCode, retry?: (() => void) | null) => void}} page
 * @param {{pickFile: () => void, rowAction: (act: string, key: string) => void}} drop
 */
export function createList({ render, fail }, drop) {
  const fileList = byId("file-list");
  let listing = false;
  /** The staged ids this page has met, so one the owner unticked is never ticked again. */
  const met = new Set();

  /** An added file's staged id: the ids ticked besides the list's own. */
  const isStaged = (/** @type {string} */ id) => !!c.view?.staged.some((r) => r.id === id);

  /** The files Approve waits for: ticked and still arriving, or just picked and not yet on the server (D10). */
  const holding = () =>
    c.selected.filter((id) => c.view?.staged.some((r) => r.id === id && !r.ready)).length +
    c.adds.filter((a) => !a.fileId && (a.state === "preparing" || a.state === "uploading")).length;

  /** Demo: any items, ticked (checkboxes); live: the source's files, none ticked, one chosen at a time (radios). */
  function buildRows(
    /** @type {Entry[]} */ all,
    /** @type {boolean} */ add,
    /** @type {import("../types.js").AddRec[]} */ adds,
  ) {
    const demo = c.info?.mode === "demo";
    const many = demo;
    const entries = /** @type {Entry[]} */ (orderItems(demo ? all : all.filter((e) => e.kind === "file")));
    // A chooser: every row shows its tick box, as the library's list does while picking.
    fileList.classList.add("fm-picking");
    fileList.replaceChildren(
      ...entries.map((entry) => {
        const input = el("input", {
          type: many ? "checkbox" : "radio",
          name: "item",
          value: entry.id,
        });
        input.addEventListener("change", () => {
          // Added files stay as they were: a radio only chooses among the list's own.
          const on = new Set(many ? c.selected.filter((id) => !isStaged(id)) : []);
          if (input.checked) on.add(entry.id);
          else on.delete(entry.id);
          c.selected = [...entries.filter((e) => on.has(e.id)).map((e) => e.id), ...c.selected.filter(isStaged)];
          render();
        });
        // A demo entry's date is made up by the catalog, so it shows none (design.md section 6).
        const date = entry.kind === "file" && !demo ? `Edited ${ago(Date.now(), entry.modifiedAt)}` : null;
        const link = entry.kind === "link";
        return el("li", {}, [
          fileRow({
            tag: "label",
            lead: [input],
            picture: [pictureOr(thumbOf(entry, look()), () => extTile(link ? "" : entry.type, link))],
            name: itemName(entry),
            line: el("span", { class: "small" }, [itemLine(entry, date)]),
          }),
        ]);
      }),
      ...adds.map((a) =>
        addRow(a, c.info?.kind === "guest", (id, on) => {
          c.selected = on ? [...c.selected, id] : c.selected.filter((x) => x !== id);
          render();
        }),
      ),
      ...(add
        ? [
            el("li", {}, [
              stubRow({
                tag: "button",
                attrs: { type: "button", "data-action": "send-file" },
                glyph: icon(ICONS.plus),
                label: "Add a File",
              }),
            ]),
          ]
        : []),
    );
    paintTicks();
  }

  /** The ticks as `c.selected` has them: each chosen row tinted, a run of them one block (core/rows.js joinRuns). */
  function paintTicks() {
    for (const input of fileList.querySelectorAll("input")) {
      input.checked = c.selected.includes(input.value);
      input.closest(".fm-row")?.classList.toggle("is-sel", input.checked);
    }
    joinRuns([...fileList.querySelectorAll(".fm-row")]);
  }

  /** With the remote (`tap`), a file's row is a button that puts it on the screen. */
  function buildItems(/** @type {Item[]} */ items, /** @type {boolean} */ tap) {
    const had = document.activeElement?.getAttribute("data-id");
    fileList.classList.remove("fm-picking");
    const split = splitAt(items);
    fileList.replaceChildren(
      ...items.map((item, i) => {
        const face = rowFace(item, thumbOf(item, look()));
        // A link opens here, in a new tab: never a `shown` command (LINK-01), never marked as on the screen. With the
        // remote, its tap asks the screen to open it instead (LINK-02, core/link-ask.js).
        if (item.kind === "link")
          return el("li", { "data-link": item.id, ...(i === split ? { class: "split" } : {}) }, [
            linkRow(item.url, "row", face),
          ]);
        const button = tap && item.kind === "file";
        /** @type {Record<string, string>} */
        const attrs = button ? { type: "button", class: "row", "data-id": item.id } : { class: "row" };
        return el("li", {}, [el(button ? "button" : "div", attrs, face)]);
      }),
    );
    if (had) /** @type {HTMLElement | null} */ (fileList.querySelector(`[data-id="${had}"]`))?.focus();
  }

  function buildSkeleton() {
    fileList.classList.remove("fm-picking");
    fileList.replaceChildren(...Array.from({ length: 5 }, () => el("li", { class: "skel" })));
  }

  /** An added file is ticked once it exists (the list's own are ticked when it opens); one the server dropped is not. */
  function tickStaged() {
    const live = new Set((c.view?.staged ?? []).map((r) => r.id));
    for (const id of live) {
      if (met.has(id)) continue;
      met.add(id);
      if (c.info?.kind !== "guest") c.selected.push(id);
    }
    c.selected = c.selected.filter((id) => !met.has(id) || live.has(id));
  }

  async function listFiles() {
    c.files = null;
    c.selected = c.selected.filter(isStaged);
    render();
    listing = true;
    const res = await loadFiles(api, /** @type {string} */ (c.pid));
    listing = false;
    if (!res.ok) return fail(res.error, listFiles);
    c.files = res.files;
    // The demo ticks every item; a live list ticks none.
    c.selected = [...(c.info?.mode === "demo" ? res.files.map((e) => e.id) : []), ...c.selected.filter(isStaged)];
    render();
    c.account = c.info?.mode === "live" && (await signedInToOneDrive());
    render();
  }

  /** Only the Graph source has an account to disconnect; the mock and demo sources answer `source: mock`. */
  async function signedInToOneDrive() {
    const res = await api.get("/api/me");
    return res.ok && res.value?.source === "graph" && res.value?.signedIn === true;
  }

  fileList.addEventListener("click", (e) => {
    const hit = e.target instanceof Element ? e.target.closest("[data-action='send-file'], [data-act]") : null;
    if (!hit) return;
    const act = hit.getAttribute("data-act");
    if (act) drop.rowAction(act, hit.getAttribute("data-key") ?? "");
    else drop.pickFile();
  });

  return {
    buildRows,
    paintTicks,
    buildItems,
    buildSkeleton,
    tickStaged,
    isStaged,
    holding,
    listFiles,
    /** The list is an owner's (a guest's is its Add a File row), and asked for once: a confirmed push can beat the answer. */
    listOwn: (/** @type {import("../../../src/shared/protocol.ts").PhoneView["kind"]} */ kind) => {
      if (kind !== "guest" && !c.files && !listing) listFiles();
    },
  };
}
