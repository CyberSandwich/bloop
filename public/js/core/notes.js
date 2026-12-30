// The presenter's notes on the phone (design.md section 7, Phone page): one component, its box, its scrolling and its
// empty state, loaded by the remote (core/remote-ui.js) on the first Present of a paged item, with its stylesheet. The
// layout that places it is `mount`. The text is only ever set as text.
/** @import {Shown} from "../../../src/shared/protocol.ts" */
/** @import {PhonePage} from "../types.js" */
/** @import {Api} from "./api.js" */
import { createApi } from "./api.js";
import { pagesOf } from "./demo.js";
import { ICONS } from "./icons.js";
import { styled } from "./lazy.js";
import { el, icon } from "./ui.js";

await styled("/css/notes.css");

/** One page's note, "" when it has none: a note of only blanks is none. @param {string[]} notes @param {number} page 1-based */
function noteFor(notes, page) {
  const note = notes[page - 1] ?? "";
  return note.trim() === "" ? "" : note;
}

/** Whether any page has a note: a file with none keeps the plain layout. @param {string[]} notes */
const hasNotes = (notes) => notes.some((note) => note.trim() !== "");

/**
 * The item's notes, or null when there are none to be had: a failed call, or an answer that is not a list, is no notes.
 * @param {Pick<Api, "get">} api
 * @param {string | null} pid
 * @param {string} item the phone's own item id
 * @returns {Promise<string[] | null>}
 */
async function loadNotes(api, pid, item) {
  const res = await api.get(`/api/notes?item=${encodeURIComponent(item)}`, pid);
  const notes = res.ok ? res.value?.notes : null;
  return Array.isArray(notes) ? notes.map((note) => (typeof note === "string" ? note : "")) : null;
}

/** The note's sizes, read at arm's length; the first is the start. */
const SIZES = /** @type {const} */ ([
  ["Medium", 22],
  ["Large", 28],
  ["Small", 17],
]);
const KEY = "notes-size";
/** The size this phone last chose; storage may be blocked. */
const kept = () => {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
};
const keep = (/** @type {string} */ name) => {
  try {
    localStorage.setItem(KEY, name);
  } catch {
    // blocked: the choice lasts as long as the page
  }
};

/** The notes box: it scrolls inside itself and keeps its size whatever it holds; a page with no note shows a glass pill. */
function createBox() {
  const text = el("p", { class: "notes-text" });
  const none = el("p", { class: "notes-none glass" }, ["No Notes for This Slide"]);
  const size = el("button", { type: "button", class: "notes-size" }, ["Aa"]);
  const box = el("div", { class: "notes", role: "region", "aria-label": "Notes", tabindex: "0" }, [size, text, none]);
  let at = SIZES.findIndex(([name]) => name === kept());
  const sized = () => {
    const [name, px] = SIZES[at] ?? SIZES[0];
    size.ariaLabel = `Notes Size, ${name}`;
    box.style.setProperty("--notes-size", `var(--fs-${px})`);
    return name;
  };
  if (at < 0) at = 0;
  sized();
  size.addEventListener("click", () => {
    at = (at + 1) % SIZES.length;
    keep(sized());
  });
  let held = "";
  let shown = "";
  return {
    box,
    /** @param {string} note "" for none @param {string} slide names the slide: a different one starts at the top */
    show(note, slide) {
      // A new note fades in over a box already placed (an arriving box has its own entry); a restart needs the class off.
      if (note !== shown && box.isConnected) {
        box.classList.remove("is-swap");
        box.getBoundingClientRect();
        box.classList.add("is-swap");
      }
      shown = note;
      text.textContent = note;
      text.hidden = note === "";
      none.hidden = note !== "";
      box.classList.toggle("notes-blank", note === "");
      if (slide !== held) box.scrollTop = 0;
      held = slide;
    },
  };
}

/**
 * Places the box before the pads and, where css/live.css says so, folds the list to the row on screen. Returns the
 * function the remote calls on every paint.
 * @param {PhonePage} c
 * @param {() => Shown | null | false} at the slide on screen; false while the remote is away
 * @param {() => void} place the remote's own: a tap on the fold runs it like a paint does
 * @param {HTMLElement} pads
 * @returns {() => void}
 */
export function mount(c, at, place, pads) {
  const api = createApi();
  const list = /** @type {HTMLElement} */ (document.getElementById("file-list"));
  const { box, show } = createBox();
  /** Per session and item: a note read for one pairing is never shown for another. @type {Map<string, string[]>} */
  const held = new Map();
  /** Asked during this Present: a failed call is asked again at the next one, not at every paint. */
  const asked = new Set();
  let on = false;
  let folded = true;
  let item = "";

  function release() {
    on = false;
    folded = true;
    item = "";
    box.remove();
    list.classList.remove("notes-folded");
    for (const x of list.querySelectorAll(".notes-chevron, [aria-expanded]")) {
      if (x.classList.contains("notes-chevron")) x.remove();
      else x.removeAttribute("aria-expanded");
    }
  }

  /** Where live.css folds the list, read from the page, not from a width written here too. */
  const folding = () => getComputedStyle(list).getPropertyValue("--folds") === "1";

  function update() {
    const now = at() || null;
    const view = c.view;
    if (!now?.present) asked.clear();
    const it = now && now.present ? view?.items.find((x) => x.id === now.item) : undefined;
    // A live file says whether it has notes (`extra`); the demo's does not say, so it asks.
    const paged = !!it && !!view && !!pagesOf(it, view) && it.extra?.notes !== false;
    const key = it ? `${c.pid}:${it.id}` : "";
    const notes = it && paged ? held.get(key) : undefined;
    if (it && paged && !notes && !asked.has(key)) {
      asked.add(key);
      loadNotes(api, c.pid, it.id).then((got) => {
        if (got) held.set(key, got);
        place();
      });
    }
    if (!now || !it || !notes || !hasNotes(notes)) return release();
    on = true;
    if (it.id !== item) {
      item = it.id;
      folded = true;
    }
    const folds = folding();
    const row = list.querySelector("[aria-current]");
    list.classList.toggle("notes-folded", folds && folded);
    for (const x of list.querySelectorAll(".notes-chevron")) if (!folds || !row?.contains(x)) x.remove();
    for (const x of list.querySelectorAll("[aria-expanded]")) x.removeAttribute("aria-expanded");
    if (row && folds) {
      row.setAttribute("aria-expanded", String(!folded));
      if (!row.querySelector(".notes-chevron")) {
        const chevron = icon(ICONS["chevron-up"], true);
        chevron.classList.add("notes-chevron");
        row.append(chevron);
      }
    }
    if (!folds || folded) {
      show(noteFor(notes, now.page), `${it.id}:${now.page}`);
      if (!box.isConnected) pads.before(box);
    } else box.remove();
  }

  // The row on screen is the fold's handle: a tap opens or folds the list and is no command (not "page 1 again").
  list.addEventListener(
    "click",
    (e) => {
      if (!on || !folding() || !(e.target instanceof Element) || !e.target.closest("[aria-current]")) return;
      e.stopPropagation();
      folded = !folded;
      place();
    },
    true,
  );
  return update;
}
