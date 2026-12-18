// The sidebar: the search field, the places, what the account pinned, the types the library holds, and the add actions the
// room allows (the dock holds the rest). It repaints on the keys it reads, keeps each row until its own face changes,
// and decides which add actions it holds (`docked`), which the dock leaves out.
/** @import {State} from "./state.js" */
/** @import {Item} from "./tree.js" */

import { F } from "../core/copy-library.js";
import { C } from "../core/copy-library-chrome.js";
import { fade, fold, slide, timing, tint, tintAt, widen } from "../core/motion.js";
import { fit } from "../core/placement.js";
import { kindTile } from "../core/tiles.js";
import { byId, el } from "../core/ui.js";
import { TYPES } from "../shared/prefs.js";
import { CHROME_ICONS } from "./chrome-icons.js";
import { perform, register } from "./commands.js";
import { device } from "./device.js";
import { GLYPHS, glyphsOf } from "./glyph.js";
import { createKeyed } from "./keyed.js";
import { savePrefs } from "./prefs.js";
import { need, warm } from "./regions.js";
import { insetPx, room } from "./room.js";
import { searching, sideFloating, sideShown, store } from "./state.js";

const glyph = glyphsOf({ ...GLYPHS, ...CHROME_ICONS });

/** Each type's palette and glyph: its files' own color on a line glyph, no tile. @type {Record<string, [palette: string, glyph: string]>} */
const TYPE_TILE = {
  documents: ["docx", "file-text"],
  spreadsheets: ["xlsx", "table"],
  presentations: ["pptx", "presentation"],
  images: ["image", "image"],
  videos: ["video", "film"],
  links: ["link", "link"],
  other: ["any", "file"],
};

/** The add actions a docked sidebar can hold, in the order they leave when the window is too short (the last first). */
const DOCKABLE = ["add-link", "new-folder", "upload"];
/** How the docked ones read in the card, top to bottom: id, glyph, label. */
const ADD_ROWS = [
  ["new-folder", "folder-plus", C.addRow.newFolder],
  ["add-link", "link", C.addRow.addLink],
  ["upload", "upload", C.addRow.upload],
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
const pinTarget = (s, arg) => arg ?? (s.sel.size === 1 ? [...s.sel][0] : undefined);

/** The places a section's heading folds: the rows after it. @param {string} key @returns {HTMLElement[]} */
function sectionRows(key) {
  /** @type {HTMLElement[]} */
  const rows = [];
  const head = byId("side").querySelector(`[data-act="sec"][data-arg="${key}"]`);
  for (let n = head?.nextElementSibling; n instanceof HTMLElement && n.matches(".fm-nav"); n = n.nextElementSibling)
    rows.push(n);
  return rows;
}

let folding = false;
/**
 * A heading folds its rows away, or opens them, and the sidebar (as wide as its widest label) glides to the width that
 * leaves: the rows go first, then the state changes and the sidebar redraws.
 * @param {string} key
 */
async function toggleSection(key) {
  if (folding) return;
  const [side, shut] = [byId("side"), store.get().shut];
  const [opening, from] = [shut.has(key), side.offsetWidth];
  const chevron = side.querySelector(`[data-act="sec"][data-arg="${key}"] .fm-sec-chev`);
  /** @type {Animation | null} */
  let width = null;
  /** @type {ReturnType<typeof fold> | null} */
  let closing = null;
  if (!opening) {
    folding = true;
    const rows = sectionRows(key);
    // The width once folded, measured with the rows out of layout for this one synchronous read.
    for (const r of rows) r.style.display = "none";
    const to = side.offsetWidth;
    for (const r of rows) r.style.removeProperty("display");
    width = widen(side, from, to);
    closing = fold(rows, false, chevron);
    await closing.done;
    folding = false;
  }
  const next = new Set(shut);
  if (!next.delete(key)) next.add(key);
  device.set(SHUT_KEY, JSON.stringify([...next]));
  store.set({ shut: next });
  store.flush();
  width?.cancel();
  // The closed rows are kept by their keyed cache: a fill still held would hide them again on reopen.
  closing?.cancel();
  if (!opening) return;
  width = widen(side, from, side.offsetWidth);
  width?.finished.then(
    () => width?.cancel(),
    () => {},
  );
  void fold(sectionRows(key), true, side.querySelector(`[data-act="sec"][data-arg="${key}"] .fm-sec-chev`));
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
      return id !== undefined && liveItem(s, id) !== undefined && !s.pins.includes(id);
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
  return s.view === "files" && s.folder === (place === "root" ? null : place);
}

/** A pin's picture: a folder's glyph, or a file's own small tile. @param {Item} it */
const pinPic = (it) => (it.isFolder ? glyph("folder") : el("span", { class: "fm-pin-pic" }, [kindTile(it)]));

const searchField = () =>
  el("label", { class: "fm-search" }, [
    glyph("search"),
    el("input", { type: "search", "data-q": "", placeholder: C.search, "aria-label": C.search }),
    el(
      "button",
      { type: "button", class: "fm-clear", "data-act": "clear-q", "aria-label": C.clearSearch, title: C.clearSearch },
      [glyph("x")],
    ),
  ]);

/** A pull down of this many px past the top, or a wheel up of this many, opens the phone's field. */
const PULL_PX = 50;
const WHEEL_UP = -20;

/**
 * The two search fields (the sidebar's and the phone's, pulled down above the list) hold the one query; the phone's field
 * opens with a pull gesture, `/` or Cmd K, or while it holds a query.
 * @param {ReturnType<typeof import("./state.js").createStore>} state
 * @param {HTMLInputElement[]} inputs @param {HTMLElement} pull
 */
function searchFields(state, inputs, pull) {
  /** What the fields hold; any typed letter loads search.js, which keeps the finds in step from then on. @param {string} q */
  function search(q) {
    const { sel } = state.get();
    state.set({ q, sel: sel.size ? new Set() : sel });
    if (q) void need("search").then((m) => m?.mountSearch(state));
  }
  for (const input of inputs) {
    input.addEventListener("focus", () => warm("search"));
    input.addEventListener("input", () => search(input.value));
    input.addEventListener("keydown", (e) => e.key === "Escape" && input.blur());
  }
  state.on(["q"], (s) => {
    for (const input of inputs) if (input.value !== s.q) input.value = s.q;
  });
  state.on(["pull", "q"], (s) => pull.classList.toggle("is-open", s.pull || s.q !== ""));
  const reveal = () => {
    const s = state.get();
    if (!s.pull && s.layout === "phone" && scrollY <= 0) state.set({ pull: true });
  };
  let touchY = -1;
  addEventListener("touchstart", (e) => (touchY = e.touches[0]?.clientY ?? -1), { passive: true });
  addEventListener("touchmove", (e) => (e.touches[0]?.clientY ?? 0) - touchY > PULL_PX && reveal(), { passive: true });
  addEventListener("wheel", (e) => e.deltaY < WHEEL_UP && reveal(), { passive: true });

  /** Focuses the field in sight: the pulled one on the phone, else the sidebar's, shown first when it is hidden. @param {import("./commands.js").Host} host */
  function focusField(host) {
    const phone = state.get().layout === "phone";
    if (phone) state.set({ pull: true });
    else if (!sideShown(state.get())) perform("side", undefined, host);
    state.flush();
    inputs[phone ? 1 : 0]?.focus();
  }
  register([
    {
      // "/" as Drive has it, Cmd or Ctrl K as most web apps do.
      id: "find",
      label: C.search,
      keys: [{ key: "/" }, { key: "k", mod: true }],
      when: () => true,
      run: (_arg, host) => focusField(host),
    },
    {
      id: "clear-q",
      label: C.clearSearch,
      keys: [],
      when: () => true,
      run(_arg, host) {
        search("");
        focusField(host);
      },
    },
  ]);
}

/**
 * Mounts the sidebar into #side, and the phone's second search field into #pull. The sidebar's field is built once and
 * never replaced, so what is typed in it keeps its caret.
 * @param {ReturnType<typeof import("./state.js").createStore>} state
 */
export function mountSide(state) {
  const [side, app, files, pull] = [byId("side"), byId("app"), byId("files"), byId("pull")];
  const [field, pulled] = [searchField(), searchField()];
  pull.replaceChildren(pulled);
  const inputs = [field, pulled].map((f) => /** @type {HTMLInputElement} */ (f.querySelector("input")));
  const places = el("div", { class: "list" });
  const addCard = el("div", { class: "list" });
  const scrim = el("div", { class: "fm-scrim", "data-act": "side-close" });
  // The strip at the sidebar's edge that resizes it (the gestures bring its work).
  const edge = el("span", { class: "fm-edge", role: "separator", "aria-label": C.resizeSidebar });
  side.replaceChildren(places, edge);
  const keyed = createKeyed();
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
          const text = C.group[/** @type {keyof typeof C.group} */ (g)] ?? g;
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

  /** The add actions this side can hold now: none in Trash's bar or while it floats. @param {State} s */
  const dockable = (s) => (sideShown(s) && s.layout === "wide" && s.view !== "trash" ? DOCKABLE : []);

  /** The add card with the first `count` of `acts` as rows. @param {State} s @param {readonly string[]} acts */
  function paintAdd(s, acts) {
    const open = !s.shut.has("add");
    const rows = ADD_ROWS.filter(([act]) => acts.includes(String(act))).map(([act, ic, text]) =>
      addKeyed.get(`add:${act}`, [text], () => row({ "data-act": String(act) }, [glyph(String(ic)), String(text)])),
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

  /** How many of `acts` fit `room`, from one measure of the side holding all of them: each drop frees its row and the gap above it. @param {readonly string[]} acts @param {number} space */
  function fitCount(acts, space) {
    const gap = Number.parseFloat(getComputedStyle(addCard).rowGap);
    let [k, height] = [acts.length, side.offsetHeight];
    for (; k > 0 && Math.round(height) > space; k--) {
      const rowEl = addCard.querySelector(`[data-act="${acts[k - 1]}"]`);
      height -= (rowEl?.getBoundingClientRect().height ?? 0) + gap;
    }
    return k;
  }

  /** Which add actions the side holds: rows leave only while the list outgrows the side (it sticks, its foot below the window); a shut Add card holds every action in its fold. */
  function fitAdd() {
    const s = state.get();
    const acts = dockable(s);
    const rows = ADD_ROWS.map(([act]) => String(act)).filter((act) => acts.includes(act));
    const open = !s.shut.has("add");
    if (!acts.length) {
      addCard.remove();
      return dock(new Set());
    }
    if (!addCard.isConnected) side.insertBefore(addCard, places.nextSibling);
    paintAdd(s, rows);
    const sticks = files.offsetHeight > side.offsetHeight;
    const space = room().clientHeight - 2 * insetPx();
    const kept = open && sticks ? fitCount(acts, space) : acts.length;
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
  searchFields(state, inputs, pull);
  // The add rows are measured against the window's room and the list's height, so a change of either re-decides them.
  fit.add(room(), fitAdd);
  fit.add(files, fitAdd);
}
