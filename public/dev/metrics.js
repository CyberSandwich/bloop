// Parity probe (dev only, never in a deploy build): the parity tool (a local script outside this repo) frames a page, asks it to measure
// itself and diffs the rows against another page's. Importing this module first on a page (stage.js does; the oracle
// mockup's dev hook does) also pins what makes two loads differ: `?now=<ms>` freezes Date.now and stops intervals (so
// no progress bar moves), `?motion=reduce` ends animation and answers the reduced-motion query, `?hold=loading` keeps the
// oracle's skeleton (the mockup shows it for 2.5 s, the gallery's never ends).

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
  "[role],[data-id],[aria-label],button,a[href],input,select,textarea,summary,dialog,header,nav,main,aside,section,h1,h2,h3";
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
    if (el.closest(SKIP) || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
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

// The collector page asks by message and the answer goes back to it; only the window that framed this page is answered.
addEventListener("message", (e) => {
  if (e.source === parent && e.data === "parity-measure")
    parent.postMessage({ parity: measure(), fields: FIELDS }, "*");
});
