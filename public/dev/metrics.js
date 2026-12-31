// Parity probe (dev only, never in a deploy build): the parity tool (a local script outside this repo) frames a page, asks it to measure
// itself and diffs the rows against another page's. Importing this module first on a page (stage.js does; the oracle
// mockup's dev hook does) also pins what makes two loads differ: `?now=<ms>` freezes Date.now and stops intervals (so
// no progress bar moves), `?motion=reduce` ends animation and answers the reduced-motion query, `?hold=loading` keeps the
// oracle's skeleton (the mockup shows it for 2.5 s, the gallery's never ends), `?do=<verb=arg;...>` replays what a person
// does on the oracle, which has a mode for few of the states the port has (`click=<selector>`, `key=<KeyboardEvent.key>`,
// `contextmenu=<selector>|<dx>|<dy>`: a right-click dx, dy from the element's bottom left, `store=<localStorage key>=<value>`
// before the page boots; the gallery's own steps do this on the port, so it skips there), `?net=off` refuses every
// cross-origin fetch (the oracle renames a link from what its site says, live, so its rows differ per run and per network).

import { wake } from "./unseen.js";

// Before all else, so that the timers taken below are the sweep's.
const beat = parent === window ? null : /** @type {any} */ (parent).sweepClock;
if (beat) wake(window, beat);

const query = new URLSearchParams(location.search);
const NOW = Number(query.get("now"));
if (NOW) {
  Date.now = () => NOW;
  window.setInterval = () => 0;
}
if (query.get("hold") === "loading") {
  const set = window.setTimeout.bind(window);
  window.setTimeout = /** @type {typeof setTimeout} */ ((fn, ms, ...rest) => (ms === 2500 ? 0 : set(fn, ms, ...rest)));
}
if (query.get("net") === "off") {
  const send = window.fetch.bind(window);
  window.fetch = (input, init) =>
    new URL(input instanceof Request ? input.url : String(input), location.href).origin === location.origin
      ? send(input, init)
      : Promise.reject(new TypeError("offline"));
}
if (query.get("motion") === "reduce") {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(
    "*,*::before,*::after{animation:none!important;transition:none!important;scroll-behavior:auto!important}",
  );
  document.adoptedStyleSheets = [sheet];
  const ask = window.matchMedia.bind(window);
  window.matchMedia = (q) =>
    /prefers-reduced-motion:\s*reduce/.test(q) ? { ...ask("all"), matches: true, media: q } : ask(q);
}

const SELECTOR =
  "[role],[data-id],[aria-label],button,a[href],input,select,textarea,summary,dialog,header,nav,main,aside,section,h1,h2,h3,p,.thumb,.plate";
const IMPLICIT = {
  a: "link",
  button: "button",
  input: "textbox",
  select: "combobox",
  textarea: "textbox",
  summary: "button",
  dialog: "dialog",
  header: "banner",
  nav: "navigation",
  main: "main",
  aside: "complementary",
  section: "region",
  h1: "heading",
  h2: "heading",
  h3: "heading",
};
/** The mockup's own mode panel is no part of the product. */
const SKIP = "#dev";
const TEXT_MAX = 60;
const px = (/** @type {string} */ v) => Math.round(Number.parseFloat(v) * 100) / 100;

/** Row field names, in order: the diff reads them back by position. */
const FIELDS = ["key", "x", "y", "w", "h", "radius", "size", "weight", "color", "bg", "opacity", "text"];

/** @param {Element} el */
function label(el) {
  const own = el.hasAttribute("data-id")
    ? ""
    : (el.getAttribute("aria-label") ?? (el.children.length ? "" : (el.textContent ?? "")));
  return own.replace(/\s+/g, " ").trim().slice(0, 30);
}

/** @param {Element} el */
function ownText(el) {
  const text = el.children.length
    ? [...el.childNodes]
        .filter((n) => n.nodeType === 3)
        .map((n) => n.textContent)
        .join(" ")
    : /** @type {HTMLElement} */ (el).innerText;
  return (text ?? "").replace(/\s+/g, " ").trim().slice(0, TEXT_MAX);
}

/**
 * One row per visible element that has a role, a name, a `data-id` or a landmark tag.
 * @returns {(string | number)[][]} rows in `FIELDS` order; a key seen twice gets `~2`, `~3`.
 */
function measure() {
  const seen = new Map();
  const rows = [];
  for (const el of document.querySelectorAll(SELECTOR)) {
    // A canvas is a drawn picture, which the mockup's <img> (no row) is too.
    if (
      el.localName === "canvas" ||
      el.closest(SKIP) ||
      !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })
    )
      continue;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    const cs = getComputedStyle(el);
    const tag = el.tagName.toLowerCase();
    const id = el.getAttribute("data-id");
    const base = id
      ? `#${id}`
      : `${el.getAttribute("role") ?? IMPLICIT[/** @type {keyof typeof IMPLICIT} */ (tag)] ?? tag}:${label(el)}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    const corners = [
      cs.borderTopLeftRadius,
      cs.borderTopRightRadius,
      cs.borderBottomRightRadius,
      cs.borderBottomLeftRadius,
    ].map(px);
    rows.push([
      n > 1 ? `${base}~${n}` : base,
      px(String(r.left + scrollX)),
      px(String(r.top + scrollY)),
      px(String(r.width)),
      px(String(r.height)),
      new Set(corners).size === 1 ? String(corners[0]) : corners.join("/"),
      px(cs.fontSize),
      Number(cs.fontWeight),
      cs.color,
      cs.backgroundColor,
      Number(cs.opacity),
      ownText(el),
    ]);
  }
  return rows;
}

/** Work the page does on its own after load (the gallery's steps): the state is not ready until it ends. */
let pending = 0;
/** @param {Promise<unknown>} work */
export function busy(work) {
  pending++;
  work.finally(() => pending--);
}

/** Whether such work is still under way. */
export const working = () => pending > 0;

/** How long no file may have arrived: a lazy module still being fetched shows as a page that has stopped changing. */
const QUIET_MS = 1000;

/**
 * Whether the page has finished arriving, as opposed to merely holding still: a slow cold load can show the same
 * partial page (or none) for seconds. The collector counts only ready answers as settled.
 * @param {number} rowCount
 */
function ready(rowCount) {
  const lastFile = Math.max(0, ...performance.getEntriesByType("resource").map((r) => r.responseEnd));
  // A covered tab draws no frame, so a page that says it is done there has not drawn what it has.
  return (
    document.readyState === "complete" &&
    !document.hidden &&
    rowCount > 0 &&
    !pending &&
    performance.now() - lastFile >= QUIET_MS
  );
}

/** @param {string} selector */
async function appears(selector) {
  for (let waited = 0; waited < 8000; waited += 50) {
    const found = document.querySelector(selector);
    if (found) return found;
    await new Promise((go) => setTimeout(go, 50));
  }
  return null;
}

const DO = (query.get("do") ?? "")
  .split(";")
  .filter(Boolean)
  .map((s) => [s.slice(0, s.indexOf("=")), s.slice(s.indexOf("=") + 1)]);
if (DO.length && !query.has("state")) {
  for (const [verb, arg] of DO)
    if (verb === "store") localStorage.setItem(arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1));
  busy(
    (async () => {
      // The mockup's own settling timers (520 ms) are over first.
      await new Promise((go) => addEventListener("load", go, { once: true }));
      await new Promise((go) => setTimeout(go, 800));
      for (const [verb, arg] of DO) {
        if (verb === "click") /** @type {HTMLElement | null} */ (await appears(arg))?.click();
        if (verb === "key")
          (document.activeElement ?? document.body).dispatchEvent(
            new KeyboardEvent("keydown", { key: arg, bubbles: true, cancelable: true }),
          );
        if (verb === "contextmenu") {
          const [selector = "", dx = "0", dy = "0"] = arg.split("|");
          const node = await appears(selector);
          const box = node?.getBoundingClientRect();
          node?.dispatchEvent(
            new MouseEvent("contextmenu", {
              bubbles: true,
              cancelable: true,
              clientX: (box?.left ?? 0) + Number(dx),
              clientY: (box?.bottom ?? 0) + Number(dy),
            }),
          );
        }
        await new Promise((go) => setTimeout(go, 150));
      }
    })(),
  );
}

// The collector page asks by message and the answer goes back to it; only the window that framed this page is answered.
addEventListener("message", (e) => {
  if (e.source !== parent || e.data !== "parity-measure") return;
  const rows = measure();
  parent.postMessage({ parity: rows, fields: FIELDS, ready: ready(rows.length) }, "*");
});
