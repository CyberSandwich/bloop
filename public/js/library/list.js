// The list region: the view's rows in one card under their header, or the skeleton while the library loads, or the one
// Add Files row of an empty folder. It repaints when what it reads changes (state.js) and keeps each row it drew
// until that row's own face changes, so a loaded picture is never made again.
/** @import {State} from "./state.js" */
/** @import {Item, Node} from "./tree.js" */
import { F } from "../core/copy-library.js";
import { fadeIn } from "../core/fade-in.js";
import { loader } from "../core/loader.js";
import { byId, el } from "../core/ui.js";
import { splitName } from "../shared/formats.js";
import { COLS, colsOf, lineTwo, measureColumns, spreadColumns } from "./columns.js";
import { glyph, kindTile } from "./glyph.js";
import { picking, searching, sideShown } from "./state.js";
import { isLink, listing, orderOf } from "./tree.js";

/** Folders show up to this many items on their icon; more read "99+". */
const COUNT_MAX = 99;
const SKELETON_ROWS = 8;
/** The converting ring is drawn in a square of this many units, `inset` in from its edge, its corners `radius` round. */
const RING = { box: 100, inset: 3, radius: 18, path: 100 };
const RING_SIDE = RING.box - 2 * RING.inset;
/** The rect's path starts at the end of its top-left corner; this shifts its start to the top's middle. */
const RING_OFF =
  -((RING_SIDE / 2 - RING.radius) / (4 * (RING_SIDE - 2 * RING.radius) + 2 * Math.PI * RING.radius)) * RING.path;

/** @param {string} tag @param {Record<string, string>} attrs @param {Element[]} [kids] */
function svg(tag, attrs, kids = []) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  node.append(...kids);
  return node;
}

/** The converting ring: fills clockwise from the top along the tile's own rounded edge, the percentage inside. @param {number} p */
export function ring(p) {
  const side = String(RING_SIDE);
  const rect = svg("rect", {
    x: String(RING.inset),
    y: String(RING.inset),
    width: side,
    height: side,
    rx: String(RING.radius),
    pathLength: String(RING.path),
    "stroke-dasharray": `${p * RING.path} ${RING.path}`,
    "stroke-dashoffset": String(RING_OFF),
  });
  const box = `0 0 ${RING.box} ${RING.box}`;
  return [
    svg("svg", { class: `fm-ring${p <= 0 ? " is-out" : ""}`, viewBox: box, "aria-hidden": "true" }, [rect]),
    el("span", { class: "fm-ring-pct" }, [F.pct(Math.round(p * 100))]),
  ];
}

/** A failed file's tile: a white warning triangle on solid red, never glass. @param {string} cls */
export const failedTile = (cls) =>
  el("span", { class: `${cls} fm-failed`, role: "img", "aria-label": F.failed }, [glyph("triangle-alert")]);

/** What a row's picture is: a folder with its count, the ring, the failed tile, the file's own picture (a link's is its site's icon), or its kind's tile. @param {Item} it */
export function picture(it) {
  if (it.isFolder) {
    const count = it.count > COUNT_MAX ? `${COUNT_MAX}+` : String(it.count);
    return [glyph("folder", "fm-folder"), el("span", { class: "fm-folder fm-fc", "aria-hidden": "true" }, [count])];
  }
  if (it.status === "converting")
    return [el("span", { class: "thumb fm-conv", role: "img", "aria-label": F.converting }, ring(it.progress))];
  if (it.status === "failed") return [failedTile("thumb")];
  if (it.thumb && it.status !== "uploading") {
    const img = el("img", { class: "thumb", src: it.thumb, alt: "", loading: "lazy" });
    img.addEventListener("error", () => img.replaceWith(kindTile(it)), { once: true });
    return [fadeIn(img)];
  }
  return [kindTile(it)];
}

/** A cell of `column`, as wide as the column is (`--w-<column>`, set by columns.js). @param {string} c @param {string} text */
function cell(c, text) {
  const node = el("span", { class: "fm-c", "data-c": c }, [text]);
  node.style.setProperty("--w", `var(--w-${c})`);
  return node;
}

/** One row's face, its parts fixed by `it` and the view's columns; the selection is painted over it later. @param {Item} it @param {number} depth @param {boolean} open @param {State} s @param {string[]} cols */
function rowFace(it, depth, open, s, cols) {
  const [head, tail] = splitName(it.name);
  const tree = it.isFolder && s.view !== "trash";
  const cls = [
    "row fm-row",
    it.status !== "ready" && "is-off",
    it.status === "uploading" && "upload",
    isLink(it) && "is-link",
  ].filter(Boolean);
  const row = el(
    "div",
    {
      class: cls.join(" "),
      role: "treeitem",
      "data-id": it.id,
      "aria-level": String(depth + 1),
      "aria-selected": "false",
      tabindex: "-1",
      title: it.name,
      ...(it.isFolder ? { ...(tree ? { "aria-expanded": String(open) } : {}), "data-drop": it.id } : {}),
    },
    [
      ...(it.status === "uploading" ? [loader(it.name, null)] : []),
      ...(depth ? [el("span", { class: "fm-indent" })] : []),
      el(
        "span",
        {
          class: "fm-pic",
          role: "checkbox",
          "aria-checked": "false",
          "aria-label": F.selectItem(it.name),
          "data-act": "pic",
        },
        [
          ...picture(it),
          ...(tree
            ? [glyph("chevron-right", "fm-chev"), el("span", { class: "fm-mark" }, [glyph("chevron-right")])]
            : []),
          el("span", { class: "fm-box" }, [glyph("check")]),
        ],
      ),
      el("span", { class: "row-text" }, [
        el("span", { class: "row-name fm-name" }, [
          el("span", { class: "head" }, [head]),
          el("span", { class: "tail" }, [el("bdi", { dir: "ltr" }, [tail])]),
        ]),
        el("span", { class: "small fm-line2" }, [lineTwo(it, s.view, cols, s.now)]),
      ]),
      el(
        "span",
        { class: "fm-cols" },
        cols.map((c) => cell(c, COLS[c]?.value(it, s.now) ?? "")),
      ),
      el("span", { class: "fm-act" }, [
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
      ]),
    ],
  );
  row.style.setProperty("--depth", String(depth));
  return row;
}

/** A row shaped as a file's with a plus tile: an empty folder's one row. @param {"div" | "button" | "p"} tag @param {Record<string, string>} attrs @param {string} icon @param {string} label @param {string} [line] @param {number} [depth] */
function stubRow(tag, attrs, icon, label, line, depth = 0) {
  const row = el(tag, { class: "row fm-add", ...attrs }, [
    ...(depth ? [el("span", { class: "fm-indent" })] : []),
    el("span", { class: "fm-pic" }, [el("span", { class: "thumb fm-add-tile" }, [glyph(icon)])]),
    el("span", { class: "row-text" }, [
      el("span", { class: "row-name fm-name" }, [label]),
      ...(line ? [el("span", { class: "small" }, [line])] : []),
    ]),
  ]);
  row.style.setProperty("--depth", String(depth));
  return row;
}

/** The empty folder's one row, Add Files into `dest` (the library's top is "root"), at the `depth` of the rows it stands for. @param {string | null} dest @param {number} [depth] */
const addRow = (dest, depth = 0) =>
  stubRow(
    "button",
    { type: "button", "data-act": "upload-to", "data-id": dest ?? "root", "data-drop": dest ?? "root" },
    "plus",
    F.addFiles,
    undefined,
    depth,
  );

/** The order the header marks: Recents' Last Used, a view's own sort, none while searching. @param {State} s */
const sortShown = (s) =>
  s.view === "recents" ? { key: "used", dir: -1 } : searching(s) ? null : s.view === "trash" ? s.trashSort : s.sort;

/**
 * The header: the sidebar's toggle, a button per heading (Recents and a search have their one order, so their headings are
 * labels), the preview pane's toggle.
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
    el(
      "button",
      {
        class: "row-act fm-head-side",
        type: "button",
        "data-act": "side",
      },
      [glyph("panel-left")],
    ),
    heading("name", F.col.name),
    el(
      "span",
      { class: "fm-cols" },
      cols.map((c) => heading(c, COLS[c]?.label ?? "")),
    ),
    el("span", { class: "fm-act" }, [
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
    ]),
  ]);
}

/** @param {State} s */
function labelOf(s) {
  if (s.view === "trash") return F.trash;
  if (s.view === "recents") return F.recents;
  if (s.view === "kind") return s.group ?? "";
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
  const card = el("div", { class: "list" });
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
    const sig = JSON.stringify([item, depth, open, s.view, cols]);
    let held = drawn.get(item.id);
    if (held?.sig !== sig) {
      held = { sig, node: rowFace(item, depth, open, s, cols) };
      drawn.set(item.id, held);
    }
    if (!kids) return [held.node];
    const inner = el("div", {}, kids.length ? kids.flatMap((k) => rowsOf(k, depth + 1, s, cols)) : []);
    inner.style.setProperty("--depth", String(depth));
    if (!kids.length) inner.append(addRow(item.id, depth + 1));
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
    const sig = JSON.stringify([s.view, sortShown(s), searching(s), cols]);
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
          tree.append(addRow(s.folder));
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
    if (held)
      /** @type {HTMLElement | null} */ (files.querySelector(`.fm-row[data-id="${CSS.escape(held)}"]`))?.focus();
  }

  /** Selection, focus and the ticks over the rows drawn: a run of selected rows joins into one block. @param {State} s */
  function paintSelection(s) {
    const ticks = picking(s);
    const first = orderOf(s)[0];
    const rows = [...list.querySelectorAll(".fm-row")];
    for (const r of rows) {
      const row = /** @type {HTMLElement} */ (r);
      const on = s.sel.has(row.dataset.id ?? "");
      row.classList.toggle("is-sel", on);
      row.setAttribute("aria-selected", String(on));
      row.querySelector(".fm-pic")?.setAttribute("aria-checked", String(on && ticks));
      row.tabIndex = row.dataset.id === (s.focus ?? first) ? 0 : -1;
    }
    const run = (/** @type {Element | undefined} */ r) =>
      r?.classList.contains("is-sel") ? "sel" : r?.classList.contains("upload") ? "up" : "";
    rows.forEach((r, i) => {
      const k = run(r);
      r.classList.toggle("is-join-up", !!k && run(rows[i - 1]) === k);
      r.classList.toggle("is-join-down", !!k && run(rows[i + 1]) === k);
    });
    files.classList.toggle("fm-picking", ticks);
    files.classList.toggle("fm-selmode", s.selmode);
  }

  store.on(
    ["error", "view", "found", "sort", "trashSort", "cols", "layout", "sideOpen", "sideHidden", "paneOn"],
    paintHead,
  );
  store.on(["tree", "loading", "error", "view", "folder", "group", "found", "sort", "trashSort", "cols", "open"], (s) =>
    move.rows(s, () => paintRows(store.get())),
  );
  store.on(["sel", "focus", "multi", "selmode"], (s) => move.pick(() => paintSelection(s)));
  // The store starts loading, so nothing changes to bring the header and skeleton: they are drawn now.
  paintHead(store.get());
  paintRows(store.get());
}
