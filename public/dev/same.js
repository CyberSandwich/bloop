// Whether two pages that share a part show it alike. On any /dev page's console: `(await import("/dev/same.js")).compare()`,
// or `compare(390, 844)` for a phone, compares the Library with the page where files are chosen; `compare(390, 844, "presenting")`
// another of `PAIRS`. It opens both in frames of that size, walks each, notes what is there and what clicks and keys do, and
// answers the lines that differ, the first page's note, then the other's. What differs on purpose stands with its reason.
// The Library's walk is here: looking, picking, folders, Your Page, search, Move, Trash and Recents. One item's is same-slide.js's.

import { layoutFor } from "../js/core/placement.js";
import { perform } from "../js/library/commands.js";
import { store } from "../js/library/state.js";

const LIBRARY = "/library?state=l-list";
const CHOOSER = "/a?state=p-choose-library";
/** Both samples' day, as fit.js pins it. */
const DAY = "&now=1800000000000&motion=reduce";
const FILES = "Archive,Budget,Clip L,comparative,dataset,Guest,Handout,Horizontal,Live Poll,Seminar".split(",");
/** The places a button is noted in. The top row is each page's own. */
const PLACES = { side: "#side", dock: "#dock", head: ".fm-head", pane: ".fm-right", "Your Page": ".fm-page-card" };
/** The page is still once nothing in it has changed for this long. */
const STILL_MS = 60;
/** A page with a running clock is never still: it is waited for no longer. */
const RESTLESS_MS = 2000;
/** How long the pane may take to come. */
const PANE_MS = 1500;
/** A page that has not come by then is noted as it stands. */
const LATE_MS = 15_000;

/**
 * A difference that is decided, by its key, the one page's note and the other's, and why; `phone`: on a phone alone, or never.
 * @typedef {{is: (key: string, was: string, now: string) => boolean, why: string, phone?: boolean}} Meant
 */
/** @type {Meant[]} */
const CHOOSING = [
  { is: (key, _, now) => key.includes(", row ") && now.includes("no-tick"), why: "No screen can show it: no tick" },
  {
    is: (key, was, now) => key.includes(", row ") && was.includes("fm-conv") && was.replace(" is-off", "") === now,
    why: "One still being prepared can be ticked, so it is not dimmed",
  },
  { is: (key) => key.startsWith("two picked, pane"), why: "The pane shows the file clicked last" },
  {
    is: (key, was, now) => key.includes(", row ") && was === now.replace(" is-peek", ""),
    why: "The row in the pane is named so, looking as any other",
  },
  {
    is: (key) => /^Select on, (Escape|ArrowDown)$/.test(key),
    why: "What is ticked is what Present shows, so no key takes a tick away",
  },
  {
    phone: true,
    is: (key) => /, dock, (Add|Add Files|Present|Select|Select All|Done|Show Sidebar)$/.test(key),
    why: "A phone's bar holds the page's act and one Add, and Select stands in the top row",
  },
];

/** @param {RegExp} key @param {string} why @param {boolean} [phone] @returns {Meant} */
const of = (key, why, phone) => ({ is: (k) => key.test(k), why, ...(phone !== undefined && { phone }) });
/** @type {Meant} */
const INK = {
  is: (key, was, now) => key === "name" && was.replace("rgb(0, 0, 0)", "rgb(30, 30, 28)") === now,
  why: "The Library's dialog leaves its title the browser's black; the page's ink stands here",
};
/** @type {Meant[]} */
const PRESENTING = [
  INK,
  of(/^(name|page count), place$/, "The page's row with the time is over the name, and the count is by the pads", true),
  of(
    /^(box|arrow prev|arrow next|thumbnails)$/,
    "One slide with its thumbnails under it, not all pages scrolled",
    true,
  ),
  of(/^a click on (Next|Previous)$/, "The Library's phone has no arrows: its pages are scrolled", true),
  of(
    /^button (Download|Close|Present)\b/,
    "Close ends the session, by that name; and Present is on already: Stop, with Download back after it",
  ),
  of(/^button (Ends in|End Session|Stop Presenting|Hide|Show)/, "What driving a session needs"),
  of(/^button (Previous|Next)\b/, "Under the thumb, to press without looking", true),
  of(/^key (Home|End|Space|Escape)$/, "A clicker's keys: first and last page, on, and stop"),
  of(/^name, place$/, "The name is a button with an arrow: it opens the session's files", false),
  of(/^page count, place$/, "The bar's middle holds other buttons", false),
];

/** The room screen's viewer keeps its own frame. @type {Meant[]} */
const FULL_SCREEN = [
  of(/^(name|name, place|picture|page count|page count, place|thumbnails)$/, "Covered by the slide in the Library"),
  of(/^button (Download|Present|Close|Skip to Content)\b/, "Covered by the slide"),
];
/** @type {Meant[]} */
const MODULE = [
  {
    is: (key, was, now) =>
      key === "name" && was.replace(".bloop", "").replace("rgb(0, 0, 0)", "rgb(30, 30, 28)") === now,
    why: "A session names a module by its title, without .bloop; and the page's ink",
  },
  of(
    /^button (Download|Close|Present)\b/,
    "Close ends the session, by that name; and Present is on already: Stop, with Download back after it",
  ),
  of(/^button (Ends in|End Session|Stop Presenting|Hide|Show)/, "What driving a session needs"),
  of(/^(name|page count), place$/, "The name is a button with an arrow: it opens the session's files"),
  of(/^module, (Save|Play on Two Phones)$/, "The Library saves the game and starts one; a session's is the room's"),
  of(/^module, (Pause|Undo)$/, "Another moment of the game: it runs, with a move to take back"),
  of(/^module$/, "In the Library it also shows what the room would see"),
  of(/^box$/, "The page's row with the time is over the name", true),
];
/** @type {Meant[]} */
const LIST = [
  of(/, line under$/, "A session says what is on the screen, and holds no date"),
  of(/, menu$/, "A session's files are shown or opened; what changes a library stays there"),
  of(/^(folder|xlsx|docx|zip|key|md|html|mov), /, "No such file is in the session's sample"),
  { is: (key, _, now) => key.endsWith(", row") && now.includes("color("), why: "The one on the screen is marked" },
  {
    is: (key, was, now) => key.endsWith(", picture") && was.replace("an icon", "a picture") === now,
    why: "The Library's first file of the kind has no picture in the sample",
  },
  {
    is: (key, was, now) => key === "link, row" && was.replace(" is-link", "") === now,
    why: "A name for what stands under a link; it looks the same",
  },
  {
    phone: false,
    is: (key, was, now) => key.endsWith(", row") && was.replace(/^60 /, "56 ").replace(" is-link", "") === now,
    why: "A row in the Library's columns is 4 px higher; the list under the name is as narrow as a phone's",
  },
];

/**
 * What can be compared: two pages, the walk that notes them (`library` here; `slide` and `list` in same-slide.js), and what
 * is meant.
 * @type {Record<string, {one: string, other: string, walk: "library" | "slide" | "list", meant: Meant[]}>}
 */
export const PAIRS = {
  choosing: { one: LIBRARY, other: CHOOSER, walk: "library", meant: CHOOSING },
  presenting: {
    one: "/library?state=l-large",
    other: "/a?state=p-remote-files-plain",
    walk: "slide",
    meant: PRESENTING,
  },
  "full-screen": {
    one: "/library?state=l-large-present",
    other: "/s?state=s-view-presenting-deck",
    walk: "slide",
    meant: FULL_SCREEN,
  },
  module: { one: "/library?state=l-large-module", other: "/a?state=p-remote-chess-on", walk: "slide", meant: MODULE },
  demo: {
    one: "/a?state=p-remote-deck",
    other: "/a?state=p-remote-live-nonotes",
    walk: "slide",
    meant: [
      of(/^(name|name, place|page count, place|thumbnails)$/, "Another deck: its name and how many pages it has"),
      of(/^button (Present|Stop Presenting|Hide|Show|Next)\b|^key Escape$/, "The one is not on the screen yet"),
    ],
  },
  list: { one: CHOOSER, other: "/a?state=p-remote-files-plain", walk: "list", meant: LIST },
};

/** Waits by messages, not by a timer or a frame: Chrome holds both back in a tab nobody looks at. */
export async function rest() {
  store.flush();
  let last = performance.now();
  const watch = new MutationObserver(() => {
    last = performance.now();
  });
  watch.observe(document.body, { subtree: true, childList: true, attributes: true });
  const { port1, port2 } = new MessageChannel();
  const till = performance.now() + RESTLESS_MS;
  while (performance.now() - last < STILL_MS && performance.now() < till)
    await new Promise((done) => {
      port1.onmessage = done;
      port2.postMessage(0);
    });
  watch.disconnect();
  for (const a of document.getAnimations()) if (Number.isFinite(a.effect?.getComputedTiming().endTime)) a.finish();
  store.flush();
}
export const seen = (/** @type {Element} */ e) => e.getClientRects().length > 0;
export const all = (/** @type {string} */ sel) =>
  /** @type {HTMLElement[]} */ ([...document.querySelectorAll(sel)]).filter((e) => seen(e));
const row = (/** @type {string} */ name) => all("#list .fm-row").find((r) => r.title.startsWith(name));

/** @param {Element} e */
export function face(e) {
  const c = getComputedStyle(e);
  const height = Math.round(e.getBoundingClientRect().height);
  return [height, c.backgroundColor, c.color, c.fontSize, c.fontWeight, c.borderRadius, c.opacity].join(" ");
}

/** The menu a right click on `e` opens. @param {HTMLElement} e */
export async function menuOf(e) {
  const b = e.getBoundingClientRect();
  const at = { clientX: b.left + Math.min(120, b.width / 2), clientY: b.top + 8 };
  e.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, ...at }));
  await rest();
  const items = all('[role^="menuitem"]').map((i) => (i.textContent ?? "").trim());
  // With no menu to close, Escape would be the page's own key.
  // One that can be prevented, as a real one: the menu keeps it from the page.
  const away = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  if (items.length) document.activeElement?.dispatchEvent(away);
  await rest();
  return items.join(", ");
}

/** A press as a mouse makes it, once or twice. @param {HTMLElement} e @param {MouseEventInit} [how] @param {number} [times] */
export async function press(e, how = {}, times = 1) {
  const all = { bubbles: true, cancelable: true, ...how };
  for (let detail = 1; detail <= times; detail++)
    for (const type of ["mousedown", "mouseup", "click"]) e.dispatchEvent(new MouseEvent(type, { ...all, detail }));
  if (times > 1) e.dispatchEvent(new MouseEvent("dblclick", { ...all, detail: times }));
  await rest();
}

/** What a press left: the place, the mode, what is picked and what the large view shows. */
function left() {
  const { view, folder, selmode, sel, tree, large, open } = store.get();
  const named = (/** @type {Iterable<string>} */ ids) =>
    [...ids]
      .map((id) => tree?.byId.get(id)?.name ?? id)
      .sort()
      .join(", ");
  return `${view} ${named(folder ? [folder] : [])} | ${selmode ? "Select" : "View"} | picked ${named(sel)} | open ${named(open)} | large ${named(large ? [large] : [])}`;
}

/** @returns {Promise<Record<string, string>>} what the page shows, by where and in what state */
async function notes() {
  /** @type {Record<string, string>} */
  const out = {};
  const host = { load() {}, ready: Promise.resolve() };
  const sort = { key: "name", dir: 1 };
  const base = { view: "files", folder: null, space: null, sort, multi: false, selmode: false, q: "", pull: false };
  const show = async (/** @type {object} */ o) => {
    store.set({ ...base, sel: new Set(), peek: null, open: new Set(), ...o });
    await rest();
  };
  const shot = (/** @type {string} */ tag) => {
    for (const r of all("#list .fm-row")) {
      const pic = r.querySelector(".fm-pic");
      const box = pic?.querySelector(".fm-box");
      out[`${tag}, row ${r.title}`] = [
        r.className,
        r.querySelector(".fm-line2")?.textContent,
        pic?.firstElementChild?.className,
        box && seen(box) ? "box" : "no box",
        face(r),
      ].join(" | ");
    }
    for (const [place, sel] of Object.entries(PLACES))
      for (const e of all(`${sel} :is(button, a, input, textarea)`))
        out[`${tag}, ${place}, ${(e.ariaLabel ?? e.textContent ?? "").trim()}`] =
          `${e.matches(":disabled") ? "off " : ""}${face(e)}`;
    out[`${tag}, pane`] = all(".fm-right")[0]?.textContent ?? "";
  };
  const menus = async (/** @type {string} */ tag) => {
    for (const r of all("#list .fm-row")) out[`${tag}, menu of ${r.title}`] = await menuOf(r);
  };
  const id = (/** @type {string} */ name) => row(name)?.dataset.id ?? "";

  await show({});
  shot("looking");
  for (const name of FILES) {
    const r = row(name);
    if (r) out[`looking, menu of ${name}`] = await menuOf(r);
  }
  for (const e of all("#side .fm-nav, .fm-head [data-c]")) out[`menu of ${e.textContent}`] = await menuOf(e);
  const [one, two, folder] = [id("Budget"), id("Handout"), id("Archive")];
  const first = { selmode: true, sel: new Set([one]), anchor: one, focus: one, peek: one };
  await show(first);
  // The pane is fetched at the first pick, and a phone has none.
  const till = performance.now() + PANE_MS;
  while (!all(".fm-right")[0]?.textContent && performance.now() < till) await rest();
  shot("one picked");
  await show({ selmode: true, sel: new Set([one, two]), multi: true, anchor: two, focus: two, peek: two });
  shot("two picked");
  const picked = row("Handout");
  if (picked) out["two picked, menu"] = await menuOf(picked);
  // Real presses: what is set by hand above says nothing of what a click does.
  const presses = /** @type {[string, string, MouseEventInit, number][]} */ ([
    ["a click", "Budget", {}, 1],
    ["a click with Shift", "Clip P", { shiftKey: true }, 1],
    ["a click on a picked one", "Clip P", {}, 1],
    ["a double click on a folder", "Archive", {}, 2],
  ]);
  await show({ selmode: true });
  for (const [what, name, how, times] of presses) {
    const r = row(name);
    if (r) await press(r, how, times);
    out[`Select on, ${what}`] = left();
  }
  await show({ selmode: true });
  const arrow = row("Archive")?.querySelector('[data-act="toggle-open"]');
  if (arrow instanceof HTMLElement) await press(arrow);
  out["Select on, a folder's arrow"] = left();
  for (const key of ["ArrowDown", "Escape"]) {
    await show({ ...first });
    row("Budget")?.focus();
    (document.activeElement ?? document.body).dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
    );
    await rest();
    out[`Select on, ${key}`] = left();
  }
  await show({});
  perform("move", one, host);
  await rest();
  shot("moving");
  perform("move-cancel", undefined, host);
  await show({ open: new Set([folder]) });
  shot("a folder open in place");
  await show({ folder });
  shot("in a folder");
  await show({ space: "page" });
  shot("Your Page");
  await menus("Your Page");
  await show({ q: "le", pull: true });
  shot("searching");
  await show({ view: "trash" });
  shot("Trash");
  await menus("Trash");
  await show({ view: "recents" });
  shot("Recents");
  return out;
}

/** One page's notes, from a frame of that size. @param {string} page @param {number} width @param {number} height @param {string} walk @returns {Promise<Record<string, string>>} */
async function framed(page, width, height, walk) {
  const frame = document.createElement("iframe");
  Object.assign(frame, { width: String(width), height: String(height), src: `${page}${DAY}` });
  Object.assign(frame.style, { position: "fixed", inset: "0 auto auto 0", border: "0", background: "white" });
  // stage.js loads this file there too, which answers here.
  const answer = new Promise((done, fail) => {
    /** @type {any} */ (window).sameAsked = { done, fail, walk };
    // Only a page under /dev may hold another page; elsewhere the browser shows an error in its place and nothing answers.
    frame.onload = () => frame.contentDocument || fail(new Error("Run it on a page under /dev"));
  });
  document.body.append(frame);
  try {
    return await answer;
  } finally {
    /** @type {any} */ (window).sameAsked = null;
    frame.remove();
  }
}

/** @param {number} [width] @param {number} [height] @param {string} [pair] one of `PAIRS` */
export async function compare(width = 1440, height = 900, pair = "choosing") {
  const p = PAIRS[pair];
  if (!p) throw new Error(`No such pair: ${Object.keys(PAIRS).join(", ")}`);
  const was = await framed(p.one, width, height, p.walk);
  const now = await framed(p.other, width, height, p.walk);
  const phone = layoutFor(width) === "phone";
  const differ = [...new Set([...Object.keys(was), ...Object.keys(now)])].filter(
    (k) => (was[k] ?? "") !== (now[k] ?? ""),
  );
  /** Why each one that is meant is. @type {Record<string, string>} */
  const meant = {};
  const lines = [];
  for (const k of differ) {
    const [a, b] = [was[k] ?? "", now[k] ?? ""];
    const why = p.meant.find((m) => (m.phone ?? phone) === phone && m.is(k, a, b))?.why;
    if (why) meant[k] = why;
    else lines.push(`${k}\n  - ${was[k] ?? "(not there)"}\n  + ${now[k] ?? "(not there)"}`);
  }
  return { noted: Object.keys(was).length, meant: Object.keys(meant).length, lines, why: meant };
}

/** A page's notes by the walk it is asked for. @param {string} walk */
async function ready(walk) {
  if (walk === "library") return libraryReady();
  const m = await import("./same-slide.js");
  return walk === "list" ? m.list() : m.slide();
}

/** The rows and the sidebar are in, and a chooser has its own library in place of the pairing's list. */
async function libraryReady() {
  const till = performance.now() + LATE_MS;
  const here = () => all("#list .fm-row").length > 0 && !!document.querySelector("#side button") && !store.get().bare;
  while (!here() && performance.now() < till) await rest();
  return notes();
}

// In a frame `compare` opened, it answers with that page's notes.
const sameAsked = parent === window ? null : /** @type {any} */ (parent).sameAsked;
if (sameAsked) ready(sameAsked.walk).then(sameAsked.done, sameAsked.fail);
