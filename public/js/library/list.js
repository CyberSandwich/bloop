// The list region: the view's rows in one card under their header, or the skeleton while the library loads, or the one
// Add Files row of an empty folder. It repaints when what it reads changes (state.js) and keeps each row it drew
// until that row's own face changes, so a loaded picture is never made again.
/** @import {State} from "./state.js" */
/** @import {Item, Node} from "./tree.js" */
import { F } from "../core/copy-library.js";
import { fileRow, stubRow as fileStub, joinRuns } from "../core/file-rows.js";
import { failedTile, kindTile, pictureOr, ringTile, setRing } from "../core/tiles.js";
import { byId, el } from "../core/ui.js";
import { sizeLabel } from "../shared/units.js";
import { COLS, colsOf, lineTwo, measureColumns, spreadColumns } from "./columns.js";
import { glyph } from "./glyph.js";
import { picking, REPAINTS, searching, sideShown } from "./state.js";
import { isLink, listing, orderOf, tickable } from "./tree.js";

/** Folders show up to this many items on their icon; more read "99+". */
const COUNT_MAX = 99;
const SKELETON_ROWS = 8;
/** The button that opens a folder in a chooser. */
const ARROW = "button.fm-act";

/** What a row's picture is: a folder with its count, the ring (converting or uploading), the failed tile, the file's own picture (a link's is its site's icon), or its kind's tile. @param {Item} it @param {boolean} [chooser] */
export function picture(it, chooser = false) {
  if (it.isFolder) {
    const count = it.count > COUNT_MAX ? `${COUNT_MAX}+` : String(it.count);
    return [glyph("folder", "fm-folder"), el("span", { class: "fm-folder fm-fc", "aria-hidden": "true" }, [count])];
  }
  // A chooser is never told how far a conversion is: the file keeps its own tile, and its line says Preparing.
  if (it.status === "converting" && !chooser) return [ringTile(it.progress, F.converting)];
  // How far an upload is comes from `sent` (paintUp), in place.
  if (it.status === "uploading") return [ringTile(0, F.uploading)];
  if (it.status === "failed") return [failedTile("thumb", F.failed)];
  return [pictureOr(it.thumb, () => kindTile(it))];
}

/**
 * An upload's ring (a row's, or the pane's) moved to how far its file is.
 * @param {ParentNode} root @param {Readonly<Record<string, number>>} [sent]
 */
export function paintUp(root, sent) {
  for (const row of root.querySelectorAll(".fm-row.upload"))
    setRing(row.querySelector(".fm-conv") ?? row, sent?.[/** @type {HTMLElement} */ (row).dataset.id ?? ""] ?? 0);
  for (const box of root.querySelectorAll("[data-up]"))
    setRing(box, sent?.[/** @type {HTMLElement} */ (box).dataset.up ?? ""] ?? 0);
}

/** A cell of `column`, as wide as the column is (`--w-<column>`, set by columns.js). @param {string} c @param {string} text */
function cell(c, text) {
  const node = el("span", { class: "fm-c", "data-c": c }, [text]);
  node.style.setProperty("--w", `var(--w-${c})`);
  return node;
}

/** Whether a row has its "more" button: every row's in the Library, a chooser's own added rows alone. @param {Item} it @param {State} s */
const hasMore = (it, s) => !s.chooser || s.mine.has(it.id);

/**
 * Why a failed row failed, in words, where the list has them: a chooser's add carries its own (phone/feed.js passes the
 * add's reason as its code); a Library file's code is worded by the pane (detail.js failLine), so its row has none.
 * @param {Item} it @param {State} s
 */
const reasonOf = (it, s) => (it.status === "failed" && s.chooser ? (it.code ?? "") : "");

/**
 * A row's second line. A chooser says there that a deck's slides are still being made, or not today, and a link names its host alone:
 * shown whole, a path would push the row's own words away. @param {Item} it @param {State} s @param {string[]} cols
 */
function under(it, s, cols) {
  if (s.chooser && it.status === "converting") return (it.code && s.heldLine) || F.converting;
  return s.chooser && isLink(it) && it.url ? new URL(it.url).hostname : lineTwo(it, s.view, cols, s.now);
}

/** One row's face, its parts fixed by `it` and the view's columns; the selection is painted over it later. @param {Item} it @param {number} depth @param {boolean} open @param {State} s @param {string[]} cols */
function rowFace(it, depth, open, s, cols) {
  const tree = it.isFolder && s.view !== "trash";
  const reason = reasonOf(it, s);
  const line = reason || under(it, s, cols);
  const making = s.chooser && it.status === "converting";
  const fold = open ? F.closeNamed(it.name) : F.openNamed(it.name);
  const row = fileRow({
    cls: [
      it.status !== "ready" && "is-off",
      it.status === "uploading" && "upload",
      isLink(it) && "is-link",
      making && "is-making",
      making && !tickable(it) && "no-tick",
    ],
    attrs: {
      role: "treeitem",
      "data-id": it.id,
      "aria-level": String(depth + 1),
      "aria-selected": "false",
      tabindex: "-1",
      title: it.name,
      ...(it.isFolder ? { ...(tree ? { "aria-expanded": String(open) } : {}), "data-drop": it.id } : {}),
    },
    lead: depth ? [el("span", { class: "fm-indent" })] : [],
    pic: { role: "checkbox", "aria-checked": "false", "aria-label": F.selectItem(it.name), "data-act": "pic" },
    picture: [...picture(it, s.chooser), ...(tree ? [el("span", { class: "fm-mark" }, [glyph("chevron-right")])] : [])],
    name: it.name,
    line: el("span", { class: `small fm-line2${reason ? " fm-reason" : ""}`, title: line }, [line]),
    end: [
      el(
        "span",
        { class: "fm-cols" },
        cols.map((c) => cell(c, COLS[c]?.value(it, s.now) ?? "")),
      ),
      hasMore(it, s)
        ? el("span", { class: "fm-act" }, [
            el(
              "button",
              {
                class: "row-act fm-more",
                type: "button",
                "data-act": "more",
                "data-id": it.id,
                tabindex: "-1",
                "aria-label": F.moreFor(it.name),
                title: F.more,
              },
              [glyph("ellipsis")],
            ),
          ])
        : tree
          ? el(
              "button",
              {
                class: "row-act fm-act",
                type: "button",
                "data-act": "toggle-open",
                "data-id": it.id,
                "aria-label": fold,
                title: fold,
              },
              [glyph("chevron-right")],
            )
          : el("span", { class: "fm-act" }),
    ],
  });
  // A chooser's folder may have only some of its files ticked: the tick's box holds a bar for that too (files.css).
  if (s.chooser && it.isFolder) row.querySelector(".fm-box")?.append(glyph("minus"));
  row.style.setProperty("--depth", String(depth));
  return row;
}

/** A row shaped as a file's with a plus tile: an empty folder's one row. @param {"div" | "button" | "p"} tag @param {Record<string, string>} attrs @param {string} icon @param {string} label @param {string} [line] @param {number} [depth] */
function stubRow(tag, attrs, icon, label, line, depth = 0) {
  const lead = depth ? [el("span", { class: "fm-indent" })] : [];
  const row = fileStub({ tag, attrs, glyph: glyph(icon), label, line, lead });
  row.style.setProperty("--depth", String(depth));
  return row;
}

/** The empty folder's one row, Add Files into `dest` (the library's top is "root"), at the `depth` of the rows it stands for. @param {string | null} dest @param {number} [depth] @param {string} [line] */
const addRow = (dest, depth = 0, line = undefined) =>
  stubRow(
    "button",
    { type: "button", "data-act": "upload-to", "data-id": dest ?? "root", "data-drop": dest ?? "root" },
    "plus",
    F.addFiles,
    line,
    depth,
  );

/**
 * An empty folder's one row: Add Files in the Library. A chooser adds from the device into the pick, never into a
 * folder, so its empty list offers the same Add Files (its add-file command) and an empty folder in it a plain row.
 * @param {State} s @param {string | null} dest @param {number} [depth]
 */
const emptyRow = (s, dest, depth = 0) =>
  !s.chooser
    ? s.view === "trash" || s.tree?.all.length
      ? addRow(dest, depth)
      : firstRow(s)
    : dest
      ? stubRow("div", {}, "minus", F.none, undefined, depth)
      : stubRow(
          "button",
          { type: "button", "data-act": "add-file" },
          "plus",
          F.addFiles,
          s.cap ? F.upTo(sizeLabel(s.cap)) : undefined,
        );

/** A library with nothing in it says what it is for, and under that what it takes and how large. @param {State} s */
function firstRow(s) {
  const row = addRow(s.folder, 0, F.addFirst);
  const max = /** @type {any} */ (s.answer)?.limits?.maxFileBytes;
  if (max) row.querySelector(".row-text")?.append(el("span", { class: "small" }, [F.takes(sizeLabel(max))]));
  return row;
}

/** The order the header marks: Recents' Last Used, a view's own sort, none while searching. @param {State} s */
const sortShown = (s) =>
  s.view === "recents" ? { key: "used", dir: -1 } : searching(s) ? null : s.view === "trash" ? s.trashSort : s.sort;

/**
 * The header: the sidebar's toggle, a button per heading (Recents and a search have their one order, so their headings are
 * labels), the preview pane's toggle. A chooser has no sidebar and keeps its pane, so it has neither toggle.
 * @param {State} s @param {string[]} cols
 */
function header(s, cols) {
  const recents = s.view === "recents";
  const fixed = recents || searching(s);
  const sort = sortShown(s);
  /** @param {string} k @param {string} label */
  const heading = (k, label) => {
    /** @type {Record<string, string>} */
    const attrs = fixed
      ? { class: `${k === "name" ? "fm-head-name" : "fm-c"} fm-hfix`, title: recents ? F.recentsOrder : F.searchOrder }
      : { class: k === "name" ? "fm-head-name" : "fm-c", type: "button", "data-act": "sort", "data-arg": k };
    const on = sort?.key === k;
    const node = el(
      fixed ? "span" : "button",
      { ...attrs, "data-c": k, ...(on ? { "aria-sort": sort.dir > 0 ? "ascending" : "descending" } : {}) },
      [el("span", { class: "fm-hl" }, [label]), ...(on ? [glyph(sort.dir > 0 ? "arrow-up" : "arrow-down")] : [])],
    );
    if (k !== "name") node.style.setProperty("--w", `var(--w-${k})`);
    return node;
  };
  return el("div", { class: "fm-head", "data-head": "" }, [
    ...(s.chooser
      ? []
      : [
          el(
            "button",
            {
              class: "row-act fm-head-side",
              type: "button",
              "data-act": "side",
            },
            [glyph("panel-left")],
          ),
        ]),
    heading("name", F.col.name),
    el(
      "span",
      { class: "fm-cols" },
      cols.map((c) => heading(c, COLS[c]?.label ?? "")),
    ),
    el(
      "span",
      { class: "fm-act" },
      s.chooser
        ? []
        : [
            el(
              "button",
              {
                class: "row-act",
                type: "button",
                "data-act": "pane",
                "aria-label": F.previewPane,
                title: F.previewPaneKey,
              },
              [glyph("panel-right")],
            ),
          ],
    ),
  ]);
}

/** A type's name as the sidebar says it: side.js, which alone opens one, brings the words. */
export const names = { group: (/** @type {string} */ key) => key };

/** @param {State} s */
function labelOf(s) {
  if (s.view === "trash") return F.trash;
  if (s.view === "recents") return F.recents;
  if (s.view === "kind") return names.group(s.group ?? "");
  return (s.folder ? s.tree?.byId.get(s.folder)?.name : null) ?? F.rootName;
}

/** What a lazy region puts round a redraw so the rows move (core/motion.js): each takes the draw and runs it, as it does until one is in. */
export const move = {
  rows: (/** @type {State} */ _s, /** @type {() => void} */ draw) => draw(),
  pick: (/** @type {() => void} */ draw) => draw(),
};

/**
 * Paints the list into #list: the header on its own subscription (it changes with the view, the sort and the toggles,
 * and its toggles change in place), the rows on the data keys alone, and the selection over the rows on its own.
 * @param {ReturnType<typeof import("./state.js").createStore>} store
 */
export function mountList(store) {
  const [list, files] = [byId("list"), byId("files")];
  const card = el("div", { class: "list fm-card" });
  list.append(card);
  /** The header in the card, and what its structure was made from. @type {HTMLElement | null} */
  let head = null;
  let headSig = "";
  /** What the card holds under the header: the rows, the skeleton or the one stub. @type {Element[]} */
  let body = [];
  /** The rows drawn, by id, each with what its face was made from. @type {Map<string, {sig: string, node: HTMLElement}>} */
  const drawn = new Map();

  /** @param {Node} node @param {number} depth @param {State} s @param {string[]} cols @returns {HTMLElement[]} */
  function rowsOf({ item, kids }, depth, s, cols) {
    const open = kids !== null;
    const sig = JSON.stringify([item, depth, open, s.view, cols, hasMore(item, s)]);
    let held = drawn.get(item.id);
    if (held?.sig !== sig) {
      held = { sig, node: rowFace(item, depth, open, s, cols) };
      drawn.set(item.id, held);
    }
    if (!kids) return [held.node];
    const inner = el("div", {}, kids.length ? kids.flatMap((k) => rowsOf(k, depth + 1, s, cols)) : []);
    inner.style.setProperty("--depth", String(depth));
    if (!kids.length) inner.append(emptyRow(s, item.id, depth + 1));
    return [held.node, el("div", { class: "fm-kids", role: "group", "data-kids": item.id }, [inner])];
  }

  /** The header: rebuilt when its structure changes (focus on a heading is kept), its toggles set in place. @param {State} s */
  function paintHead(s) {
    if (s.error) {
      head?.remove();
      head = null;
      headSig = "";
      return;
    }
    const cols = colsOf(s.view, s.cols);
    const sig = JSON.stringify([s.view, sortShown(s), searching(s), cols, s.chooser]);
    if (!head || sig !== headSig) {
      const held = head?.contains(document.activeElement) ? document.activeElement?.getAttribute("data-c") : null;
      const next = header(s, cols);
      if (head) head.replaceWith(next);
      else card.prepend(next);
      head = next;
      headSig = sig;
      if (held) /** @type {HTMLElement | null} */ (next.querySelector(`[data-c="${held}"]`))?.focus();
    }
    const side = sideShown(s) ? F.hideSidebar : F.showSidebar;
    const toggle = head.querySelector('[data-act="side"]');
    toggle?.setAttribute("aria-expanded", String(sideShown(s)));
    toggle?.setAttribute("aria-label", side);
    toggle?.setAttribute("title", side);
    head.querySelector('[data-act="pane"]')?.setAttribute("aria-pressed", String(s.paneOn));
  }

  /** The rows, the skeleton or the stub under the header, then the selection over them. @param {State} s */
  function paintRows(s) {
    files.classList.toggle("fm-trash", s.view === "trash");
    const cols = colsOf(s.view, s.cols);
    const held = document.activeElement?.closest(".fm-row")?.getAttribute("data-id");
    const arrow = document.activeElement?.matches(ARROW) ?? false;
    const was = held ? [...files.querySelectorAll(".fm-row")].map((r) => r.getAttribute("data-id")) : [];
    for (const node of body) node.remove();
    card.toggleAttribute("aria-busy", !s.error && (s.loading || !s.tree));
    if (s.error) {
      body = [stubRow("button", { type: "button", "data-act": "reload" }, "triangle-alert", F.notLoaded, F.tryAgain)];
    } else if (s.loading || !s.tree) {
      body = Array.from({ length: SKELETON_ROWS }, () =>
        el("div", { class: "fm-skel" }, [el("span", { class: "skel" }), el("span", { class: "skel" })]),
      );
    } else {
      const nodes = listing(s.tree, { name: s.view, folder: s.folder, group: s.group }, s);
      if (nodes.length === 0 && searching(s)) {
        body = [stubRow("p", { "aria-live": "polite" }, "minus", F.noMatches)];
      } else {
        const tree = el("div", { role: "tree", "aria-label": labelOf(s) });
        if (nodes.length === 0) {
          tree.append(emptyRow(s, s.folder));
        } else {
          tree.setAttribute("aria-multiselectable", "true");
          tree.append(...nodes.flatMap((n) => rowsOf(n, 0, s, cols)));
        }
        body = [tree];
      }
      for (const id of drawn.keys()) if (!s.tree.byId.has(id)) drawn.delete(id);
    }
    card.append(...body);
    if (!s.error && s.tree) {
      measureColumns(files, s.tree, cols, s.now);
      spreadColumns(files);
    }
    paintSelection(s);
    if (held) refocus(held, was, arrow);
  }

  /**
   * Focus stays in the list over a redraw: on the row that had it, or, that row gone (moved, trashed), on the nearest
   * one that stayed, after it else before it. A folder's arrow that had it keeps it. The page stays
   * for a row that kept its place, and follows one that has a new one (renamed, sorted).
   * @param {string} held @param {(string | null)[]} was the rows' ids before the redraw @param {boolean} arrow
   */
  function refocus(held, was, arrow) {
    const rows = new Map(
      [...files.querySelectorAll(".fm-row")].map((r) => [r.getAttribute("data-id"), /** @type {HTMLElement} */ (r)]),
    );
    const at = was.indexOf(held);
    const id = [held, ...was.slice(at + 1), ...was.slice(0, at).reverse()].find((i) => rows.has(i)) ?? null;
    const to = rows.get(id) ?? /** @type {HTMLElement | null} */ (files.querySelector("#list .fm-row, button.fm-add"));
    /** @type {HTMLElement | null | undefined} */ ((arrow && to?.querySelector(ARROW)) || to)?.focus({
      preventScroll: id === held && [...rows.keys()].indexOf(id) === at,
    });
    const now = to?.dataset.id;
    if (now && now !== held) store.set({ focus: now });
  }

  /** Selection, focus and the ticks over the rows drawn (and a chooser's previewed row): a run of selected rows joins into one block. @param {State} s */
  function paintSelection(s) {
    const ticks = picking(s);
    const rows = [...list.querySelectorAll(".fm-row")];
    // Tab reaches the list at the focused row while it is drawn, else at the first.
    const stop = rows.some((r) => r.getAttribute("data-id") === s.focus) ? s.focus : orderOf(s)[0];
    for (const r of rows) {
      const row = /** @type {HTMLElement} */ (r);
      const on = s.sel.has(row.dataset.id ?? "");
      row.classList.toggle("is-sel", on);
      row.classList.toggle("is-peek", s.chooser && row.dataset.id === s.peek);
      row.setAttribute("aria-selected", String(on));
      const pic = row.querySelector(".fm-pic");
      // While nothing is being picked, a folder's picture opens it in place: a button, not a tick.
      const opens = !ticks && row.hasAttribute("aria-expanded");
      const named = !opens ? F.selectItem : row.getAttribute("aria-expanded") === "true" ? F.closeNamed : F.openNamed;
      pic?.setAttribute("role", opens ? "button" : "checkbox");
      pic?.setAttribute("aria-label", named(row.title));
      if (opens) pic?.removeAttribute("aria-checked");
      else pic?.setAttribute("aria-checked", s.some?.has(row.dataset.id ?? "") ? "mixed" : String(on && ticks));
      row.tabIndex = row.dataset.id === stop ? 0 : -1;
    }
    joinRuns(rows);
    files.classList.toggle("fm-picking", ticks);
    files.classList.toggle("fm-selmode", s.selmode);
  }

  store.on(
    ["error", "view", "found", "sort", "trashSort", "cols", "layout", "sideOpen", "sideHidden", "paneOn", "chooser"],
    paintHead,
  );
  store.on([...REPAINTS, "chooser", "mine"], (s) => move.rows(s, () => paintRows(store.get())));
  store.on(["sel", "some", "focus", "multi", "selmode", "chooser", "peek"], (s) => move.pick(() => paintSelection(s)));
  // The store starts loading, so nothing changes to bring the header and skeleton: they are drawn now.
  paintHead(store.get());
  paintRows(store.get());
}
