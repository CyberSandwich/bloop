// The presenter's notes on the phone (design.md section 7, Phone page): one component, its box and its
// scrolling, loaded by the remote (core/remote-ui.js) on the first Present of a paged item, with its stylesheet. Where it
// stands is the remote's. The text is only ever set as text, its bold, italics and lists as elements of ours.
/** @import {NoteLine, Shown} from "../../../src/shared/protocol.ts" */
/** @import {PhonePage} from "../types.js" */
/** @import {Api} from "./api.js" */
import { createApi } from "./api.js";
import { pagesOf } from "./demo.js";
import { markEdges } from "./edges.js";
import { styled } from "./lazy.js";
import { el } from "./ui.js";

await styled("/css/notes.css");

/** @typedef {{notes: string[], rich: NoteLine[][]}} Notes `rich`: the same with their look, empty where only the words are known */

/** One page's note, null when it has none: a note of only blanks is none. @param {Notes} all @param {number} page 1-based */
function noteFor(all, page) {
  const [note = "", lines = []] = [all.notes[page - 1], all.rich[page - 1]];
  return note.trim() === "" ? null : { note, lines };
}

/** @param {NoteLine["runs"]} runs */
const words = (runs) =>
  runs.map(({ text, bold, italic }) => {
    const inner = italic ? el("em", {}, [text]) : text;
    return bold ? el("strong", {}, [inner]) : inner;
  });

/** A note's paragraphs, those of a list in lists as deep as they stand. @param {NoteLine[]} lines @returns {HTMLElement[]} */
function drawn(lines) {
  /** @type {HTMLElement[]} */
  const out = [];
  /** The lists open at this line, the outermost first. @type {HTMLElement[]} */
  let open = [];
  for (const { list, level = 0, runs } of lines) {
    if (!list) {
      open = [];
      // An empty paragraph is PowerPoint's own gap: the paragraphs' margin is one already.
      if (runs.length) out.push(el("p", {}, words(runs)));
      continue;
    }
    const tag = list === "number" ? "ol" : "ul";
    // Another kind at the same depth is a list of its own.
    open = open.slice(0, level + 1);
    if (open[level] && open[level].localName !== tag) open.pop();
    while (open.length <= level) {
      const made = el(tag);
      const into = open.at(-1);
      if (into) (into.lastElementChild ?? into).append(made);
      else out.push(made);
      open.push(made);
    }
    open.at(-1)?.append(el("li", {}, words(runs)));
  }
  return out;
}

/**
 * The item's notes, or null when there are none to be had: a failed call, or an answer that is not a list, is no notes.
 * @param {Pick<Api, "get">} api
 * @param {string | null} pid
 * @param {string} item the phone's own item id
 * @returns {Promise<Notes | null>}
 */
async function loadNotes(api, pid, item) {
  const res = await api.get(`/api/notes?item=${encodeURIComponent(item)}`, pid);
  const { notes, rich } = (res.ok && res.value) || {};
  if (!Array.isArray(notes)) return null;
  return {
    notes: notes.map((note) => (typeof note === "string" ? note : "")),
    rich: Array.isArray(rich) ? rich : [],
  };
}

/** The notes box: it scrolls inside itself. */
function createBox() {
  const text = el("div", { class: "notes-text" });
  const region = { role: "region", "aria-label": "Notes", tabindex: "0" };
  const box = el("div", { class: "notes", ...region }, [text]);
  const more = markEdges(box, text);
  let held = "";
  let shown = "";
  return {
    box,
    /** @param {{note: string, lines: NoteLine[]}} o @param {string} slide names the slide: a different one starts at the top */
    show({ note, lines }, slide) {
      // A new note fades in over a box already placed (an arriving box has its own entry); a restart needs the class off.
      const same = note === shown && slide === held;
      if (note !== shown && box.isConnected) {
        box.classList.remove("is-swap");
        box.getBoundingClientRect();
        box.classList.add("is-swap");
      }
      shown = note;
      if (!same) text.replaceChildren(...(lines.length ? drawn(lines) : [el("p", {}, [note])]));
      if (slide !== held) box.scrollTop = 0;
      held = slide;
      more();
    },
  };
}

/**
 * The notes of the slide on screen, in a box the page places. Returns what the remote asks at every paint: the box, filled,
 * or null where the slide has none: it then has the room.
 * @param {PhonePage} c
 * @param {() => Shown | null | false} at the slide on screen; false while the remote is away
 * @param {() => void} came the notes are in: the remote paints again
 * @returns {() => HTMLElement | null}
 */
export function mount(c, at, came) {
  const api = createApi();
  const { box, show } = createBox();
  /** Per session and item: a note read for one pairing is never shown for another. @type {Map<string, Notes>} */
  const held = new Map();
  /** Asked during this Present: a failed call is asked again at the next one, not at every paint. */
  const asked = new Set();

  return () => {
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
        came();
      });
    }
    const note = now && notes ? noteFor(notes, now.page) : null;
    if (!now || !it || !note) return null;
    show(note, `${it.id}:${now.page}`);
    return box;
  };
}
