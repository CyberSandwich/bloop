// The sidebar: the search field (its query shared with the pulled one, pull.js), the places, what the account pinned, the types the library holds, and the add actions the
// room allows (the dock holds the rest). It repaints on the keys it reads, keeps each row until its own face changes,
// and decides which add actions it holds (`docked`), which the dock leaves out.
/** @import {State} from "./state.js" */
/** @import {Item} from "./tree.js" */

import { F } from "../core/copy-library.js";
import { C } from "../core/copy-library-chrome.js";
import { moduleLook } from "../core/module-look.js";
import { fade, fold, slide, timing, tint, tintAt, turnBack, widen } from "../core/motion.js";
import { fit } from "../core/placement.js";
import { kindTile } from "../core/tiles.js";
import { byId, el } from "../core/ui.js";
import { TYPES } from "../shared/prefs.js";
import { chosen } from "./chosen.js";
import { CHROME_ICONS } from "./chrome-icons.js";
import { commandById, perform, register } from "./commands.js";
import { device } from "./device.js";
import { GLYPHS, glyphsOf } from "./glyph.js";
import { createKeyed } from "./keyed.js";
import { names } from "./list.js";
import { savePrefs } from "./prefs.js";
import { mountPull } from "./pull.js";
import { room } from "./room.js";
import { searchField } from "./search-field.js";
import { searching, sideFloating, sideShown, store } from "./state.js";
import { onPage, PAGE, placeOf } from "./tree.js";

const glyph = glyphsOf({
  ...GLYPHS,
  ...CHROME_ICONS,
  // Read as it is drawn: a library that holds a module has its glyph in by then (read.js).
  get module() {
    return moduleLook.icon(undefined);
  },
});

/** Each type's palette and glyph: its files' own color on a line glyph, no tile. @type {Record<string, [palette: string, glyph: string]>} */
const TYPE_TILE = {
  documents: ["docx", "file-text"],
  spreadsheets: ["xlsx", "table"],
  presentations: ["pptx", "presentation"],
  images: ["image", "image"],
  videos: ["video", "film"],
  links: ["link", "link"],
  modules: ["module", "module"],
  other: ["any", "file"],
};

// The list names itself by the same words.
names.group = (key) => C.group[/** @type {keyof typeof C.group} */ (key)] ?? key;

/** The add actions a docked sidebar can hold, in the order they leave when the window is too short (the last first). */
const DOCKABLE = ["add-link", "new-module", "new-folder", "upload"];
/** How the docked ones read in the card, top to bottom: id, glyph, label. */
const ADD_ROWS = [
  ["upload", "upload", C.addRow.upload],
  ["new-folder", "folder-plus", C.addRow.newFolder],
  ["add-link", "link", C.addRow.addLink],
  ["new-module", "module", C.addRow.newModule],
];

/** The sections folded away are a device's choice, not the account's. */
const SHUT_KEY = "fm.shut";

/** @returns {Set<string>} */
function savedShut() {
  try {
    const kept = JSON.parse(device.get(SHUT_KEY) ?? "[]");
    return new Set(Array.isArray(kept) ? kept.filter((k) => typeof k === "string") : []);
  } catch {
    return new Set();
  }
}

/** The item `id` names when it is in the library and not in Trash. @param {State} s @param {string} id */
export const liveItem = (s, id) => {
  const item = s.tree?.byId.get(id);
  return item && item.days === 0 ? item : undefined;
};

/** The item a pin command is about: the one it was pointed at, else the one selected. @param {State} s @param {string | undefined} arg */
const pinTarget = (s, arg) => arg ?? (chosen(s).length === 1 ? chosen(s)[0] : undefined);

/** The places a section's heading folds: the rows after it. @param {string} key @returns {HTMLElement[]} */
function sectionRows(key) {
  /** @type {HTMLElement[]} */
  const rows = [];
  const head = byId("side").querySelector(`[data-act="sec"][data-arg="${key}"]`);
  for (let n = head?.nextElementSibling; n instanceof HTMLElement && n.matches(".fm-nav"); n = n.nextElementSibling)
    rows.push(n);
  return rows;
}

/** @param {string} key @param {boolean} shut */
function setShut(key, shut) {
  const next = new Set(store.get().shut);
  if (next.has(key) === shut) return;
  if (shut) next.add(key);
  else next.delete(key);
  device.set(SHUT_KEY, JSON.stringify([...next]));
  store.set({ shut: next });
  store.flush();
}

/** The section on the move: a click on its heading turns it back, one on another lands it. @type {{key: string, turn: () => void, land: () => void} | null} */
let moving = null;
/**
 * A heading folds its rows away, or opens them, and the sidebar (as wide as its widest label) glides to the width that
 * leaves. Its rows are drawn while they move: the state opens before them and shuts after.
 * @param {string} key
 */
function toggleSection(key) {
  if (moving?.key === key) return moving.turn();
  moving?.land();
  const side = byId("side");
  let open = store.get().shut.has(key);
  let from = side.offsetWidth;
  if (open) setShut(key, false);
  const rows = sectionRows(key);
  let to = side.offsetWidth;
  if (!open) {
    // The width once folded, measured with the rows out of layout for this one synchronous read.
    from = to;
    for (const r of rows) r.style.display = "none";
    to = side.offsetWidth;
    for (const r of rows) r.style.removeProperty("display");
  }
  const width = widen(side, from, to);
  const run = fold(rows, open, side.querySelector(`[data-act="sec"][data-arg="${key}"] .fm-sec-chev`));
  let turns = 0;
  const me = {
    key,
    turn() {
      open = !open;
      turns += 1;
      if (width) turnBack(width);
      follow(run.turn());
    },
    land() {
      if (moving !== me) return;
      moving = null;
      setShut(key, !open);
      width?.cancel();
      // The closed rows are kept by their keyed cache: a fill still held would hide them again on reopen.
      run.cancel();
    },
  };
  const follow = (/** @type {Promise<unknown>} */ done) => {
    const mine = turns;
    void done.then(() => mine === turns && me.land());
  };
  moving = me;
  follow(run.done);
}

register([
  {
    // A heading folds its rows away, as in Finder; the fold is kept on this device.
    id: "sec",
    label: C.pinned,
    keys: [],
    when: () => true,
    run: (arg) => (arg ? toggleSection(arg) : undefined),
  },
  {
    id: "pin",
    label: C.pin,
    keys: [],
    when(s, arg) {
      const id = pinTarget(s, arg);
      return id !== undefined && !!liveItem(s, id) && !onPage(s.tree, id) && !s.pins.includes(id);
    },
    run(arg) {
      const s = store.get();
      const id = pinTarget(s, arg);
      if (id) void savePrefs({ pins: [...s.pins, id] });
    },
  },
  {
    id: "unpin",
    label: C.unpin,
    keys: [],
    when: (s, arg) => s.pins.includes(pinTarget(s, arg) ?? ""),
    run(arg) {
      const s = store.get();
      const id = pinTarget(s, arg);
      if (id) void savePrefs({ pins: s.pins.filter((p) => p !== id) });
    },
  },
]);

/** The types the library holds, in the account's order, those it never ordered after in the default one. @param {State} s */
export function typesHeld(s) {
  const held = new Set(s.tree?.all.filter((i) => !i.isFolder).map((i) => i.group));
  const at = (/** @type {string} */ g) => {
    const i = s.types.indexOf(g);
    return i < 0 ? TYPES.indexOf(g) + s.types.length : i;
  };
  return [...held].sort((a, b) => at(a) - at(b));
}

/** @param {Record<string, string>} attrs @param {(Element | string)[]} kids */
const row = (attrs, kids) => el("button", { class: "fm-nav", type: "button", ...attrs }, kids);

/** A place's label, holding its bold width so the current place turning bold never widens the sidebar. @param {string} text */
const label = (text) => el("span", { class: "fm-nav-t", "data-t": text }, [text]);

/** The place the list is of; results are of no folder, so none is current (Recents and Trash stay while they are searched). @param {State} s @param {string} place the `nav` argument it goes to */
function current(s, place) {
  if (place === "recents" || place === "trash") return s.view === place;
  if (searching(s)) return false;
  return s.view === "files" && placeOf(s) === (place === "root" ? null : place);
}

/** A pin's picture: a folder's glyph, or a file's own small tile. @param {Item} it */
const pinPic = (it) => (it.isFolder ? glyph("folder") : el("span", { class: "fm-pin-pic" }, [kindTile(it)]));

/**
 * Mounts the sidebar into #side, and the search field above the list into #pull (pull.js). The sidebar's field is built
 * once and never replaced, so what is typed in it keeps its caret.
 * @param {ReturnType<typeof import("./state.js").createStore>} state
 */
export function mountSide(state) {
  const [side, app] = [byId("side"), byId("app")];
  const field = searchField();
  const places = el("div", { class: "list" });
  const pageCard = el("div", { class: "list fm-side-page", "data-space": PAGE });
  const addCard = el("div", { class: "list" });
  const scrim = el("div", { class: "fm-scrim", "data-act": "side-close" });
  // The strip at the sidebar's edge that resizes it (the gestures bring its work).
  const edge = el("span", { class: "fm-edge grip", role: "separator", "aria-label": C.resizeSidebar });
  side.replaceChildren(places, edge);
  const keyed = createKeyed();
  const pageKeyed = createKeyed();
  const addKeyed = createKeyed();

  /** @param {string} key @param {string} text @param {boolean} open @param {string} [cls] */
  const heading = (key, text, open, cls = "") =>
    keyed.get(`h:${key}`, [text, open], () =>
      el(
        "button",
        {
          type: "button",
          class: `fm-nav-h${cls}`,
          "data-act": "sec",
          "data-arg": key,
          "aria-expanded": String(open),
        },
        [el("span", {}, [text]), glyph("chevron-right", "fm-sec-chev")],
      ),
    );

  /** One place: `attrs` its button's, `kids` what it shows; rebuilt when its sig changes. @param {string} key @param {unknown} sig @param {Record<string, string>} attrs @param {() => Element[]} kids */
  const place = (key, sig, attrs, kids) => keyed.get(key, sig, () => row(attrs, kids()));

  /** @param {State} s @returns {Element[]} */
  function placesOf(s) {
    const shut = (/** @type {string} */ k) => s.shut.has(k);
    /** @param {string} key @param {string} ic @param {string} text @param {boolean} drop */
    const go = (key, ic, text, drop) => {
      const on = current(s, key);
      return place(
        key,
        [text, on],
        {
          "data-act": "nav",
          "data-arg": key,
          ...(drop ? { "data-drop": key } : {}),
          ...(on ? { "aria-current": "page" } : {}),
        },
        () => [glyph(ic), label(text)],
      );
    };
    const nodes = [go("root", "file", F.rootName, true)];
    if (s.tree?.all.some((i) => !i.isFolder)) nodes.push(go("recents", "clock", F.recents, false));
    // While rows are dragged, Trash and Pinned are there to take them, though empty or folded.
    if (s.tree?.trash.length || s.carrying) nodes.push(go("trash", "trash-2", F.trash, true));
    const pins = s.pins.map((id) => liveItem(s, id)).filter((it) => it !== undefined);
    if (pins.length || s.carrying) {
      const open = !shut("pins") || !!s.carrying;
      nodes.push(heading("pins", C.pinned, open, " fm-pin-h"));
      if (open) {
        for (const it of pins) {
          const on = it.isFolder && current(s, it.id);
          nodes.push(
            place(
              `pin:${it.id}`,
              [it, on],
              {
                "data-act": it.isFolder ? "nav" : "open",
                "data-arg": it.id,
                "data-pin": it.id,
                draggable: "true",
                title: it.name,
                ...(it.isFolder ? { "data-drop": it.id } : {}),
                ...(on ? { "aria-current": "page" } : {}),
              },
              () => [pinPic(it), el("span", { class: "fm-nav-t" }, [it.name])],
            ),
          );
        }
      }
    }
    const types = typesHeld(s);
    if (types.length) {
      nodes.push(heading("types", C.types, !shut("types"), " fm-type-h"));
      if (!shut("types")) {
        for (const g of types) {
          const on = s.view === "kind" && s.group === g;
          const [palette, ic] = TYPE_TILE[g] ?? TYPE_TILE.other ?? ["any", "file"];
          const text = names.group(g);
          nodes.push(
            place(
              `type:${g}`,
              [g, on],
              {
                "data-act": "nav",
                "data-arg": `kind:${g}`,
                "data-type": g,
                draggable: "true",
                ...(on ? { "aria-current": "page" } : {}),
              },
              () => [el("span", { class: `fm-type fm-k-${palette}` }, [glyph(ic)]), label(text)],
            ),
          );
        }
      }
    }
    return nodes;
  }

  /** Your Page in a card of its own under the others, apart from the private places; none while public pages are off. @param {State} s */
  function paintPage(s) {
    if (s.answer?.switches?.public !== "on" || !s.tree) return pageCard.remove();
    const on = current(s, PAGE);
    const attrs = { "data-act": "nav", "data-arg": PAGE, "data-drop": PAGE, ...(on ? { "aria-current": "page" } : {}) };
    pageKeyed.apply(pageCard, [pageKeyed.get(PAGE, [on], () => row(attrs, [glyph("globe"), label(F.ownPage)]))]);
    pageKeyed.done();
    if (!pageCard.isConnected) side.insertBefore(pageCard, edge);
  }

  /** The add actions this side can hold now: none in Trash's bar or while it floats, else those the page has. @param {State} s */
  const dockable = (s) =>
    sideShown(s) && s.layout === "wide" && s.view !== "trash"
      ? DOCKABLE.filter((act) => commandById(act)?.when(s, undefined))
      : [];

  /** The add card with the first `count` of `acts` as rows. @param {State} s @param {readonly string[]} acts */
  function paintAdd(s, acts) {
    const open = !s.shut.has("add");
    const rows = ADD_ROWS.filter(([act]) => acts.includes(String(act))).map(([act, ic, text]) =>
      addKeyed.get(`add:${act}`, [text], () => {
        const pic = glyph(String(ic));
        // The row stands only while modules are on: its glyph then takes the plain file's place as it comes.
        if (ic === "module")
          void import("../core/module-icons.js").then(
            () => pic.replaceWith(glyph(ic)),
            () => {},
          );
        return row({ "data-act": String(act) }, [pic, String(text)]);
      }),
    );
    const head = addKeyed.get("h:add", [open], () =>
      el(
        "button",
        { type: "button", class: "fm-nav-h", "data-act": "sec", "data-arg": "add", "aria-expanded": String(open) },
        [el("span", {}, [C.add]), glyph("chevron-right", "fm-sec-chev")],
      ),
    );
    addKeyed.apply(addCard, [head, ...(open ? rows : [])]);
    addKeyed.done();
  }

  /** How many of `acts` fit the window with the places at their full height, from one measure of the side holding all of them: each drop frees its row and the gap above it. @param {readonly string[]} acts */
  function fitCount(acts) {
    const gap = Number.parseFloat(getComputedStyle(addCard).rowGap);
    const space = Number.parseFloat(getComputedStyle(side).maxHeight);
    let [k, height] = [acts.length, side.offsetHeight + places.scrollHeight - places.clientHeight];
    for (; k > 0 && Math.round(height) > space; k--) {
      const rowEl = addCard.querySelector(`[data-act="${acts[k - 1]}"]`);
      height -= (rowEl?.getBoundingClientRect().height ?? 0) + gap;
    }
    return k;
  }

  /** Which add actions the side holds: rows leave while the window is too short for them; a shut Add card holds every action in its fold. */
  function fitAdd() {
    const s = state.get();
    const acts = dockable(s);
    const rows = ADD_ROWS.map(([act]) => String(act)).filter((act) => acts.includes(act));
    const open = !s.shut.has("add");
    if (!acts.length) {
      addCard.remove();
      return dock(new Set());
    }
    if (!addCard.isConnected) places.after(addCard);
    paintAdd(s, rows);
    const kept = open ? fitCount(acts) : acts.length;
    if (!kept) addCard.remove();
    else if (open) paintAdd(s, acts.slice(0, kept));
    dock(new Set(acts.slice(0, kept)));
  }

  /** @param {Set<string>} held */
  function dock(held) {
    const was = state.get().docked;
    if (was.size !== held.size || [...held].some((a) => !was.has(a))) state.set({ docked: held });
  }

  /** The scrim over the page fades in with a floating sidebar and out with it: the one on show leaves as a copy, so a reopening takes the scrim itself. @param {boolean} on */
  function dim(on) {
    if (on === scrim.isConnected) return;
    const opts = timing("--dur-float", "--ease-out");
    if (on) {
      app.append(scrim);
      return fade(scrim, false, opts);
    }
    const gone = /** @type {HTMLElement} */ (scrim.cloneNode());
    gone.inert = true;
    scrim.replaceWith(gone);
    fade(gone, true, opts);
  }

  /** @param {State} s */
  function paint(s) {
    const current = () => /** @type {HTMLElement | null} */ (places.querySelector(".fm-nav[aria-current]"));
    // Changing place, the current place's tint travels to its new row.
    const [held, was] = [current(), side.hidden ? null : tintAt(places, current())];
    slide(side, !sideShown(s), -1);
    const nodes = placesOf(s);
    keyed.apply(places, [field, ...nodes]);
    keyed.done();
    paintPage(s);
    if (was && sideShown(s) && current() !== held) tint(current(), was, places);
    dim(sideFloating(s));
    fitAdd();
  }

  state.set({ shut: savedShut() });
  state.flush();
  state.on(
    [
      "tree",
      "view",
      "folder",
      "space",
      "group",
      "found",
      "pins",
      "types",
      "shut",
      "layout",
      "sideOpen",
      "sideHidden",
      "carrying",
    ],
    paint,
  );
  // The first paint takes the state as it is: nothing slides on load.
  side.hidden = !sideShown(state.get());
  paint(state.get());
  mountPull(state, byId("pull"), {
    input: /** @type {HTMLInputElement} */ (field.querySelector("input")),
    show(host) {
      if (!sideShown(state.get())) perform("side", undefined, host);
    },
  });
  // The add rows are measured against the window's room, so a change of it re-decides them.
  fit.add(room(), fitAdd);
}
