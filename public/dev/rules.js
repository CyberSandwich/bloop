// The plain rules a settled page is held to, whatever its size (fit.js frames it and asks). Each finding is under its
// rule's name: `scroll` (a page wider than its window; a room screen taller too), `empty` (a stage with nothing drawn),
// `dock` (stays under the dock), `overlap` (two targets), `covered` (words something else stands over), `tap` (a target
// under 44), `cut` (words cut off, or a target past the side of the window or of a box that scrolls), `line` (neighbors in a row that miss one line),
// `near` (a step's number against its button), `small` (words under 13 px), `qr` (a code under its floor, or smaller in
// a wider or taller window held upright), `room` (a code small for a room's window), `across` (two cards half over each
// other), `tile` (a stretched tile, or an icon lost on it), `word` (a heading that breaks inside a word).
// Words cut with an ellipsis are no fault where a title on them, or on what holds them, says them in full. Planted
// cases prove that rule, `dock`, `room`, `across`, `tile`, `word`, a target past a side and a list's header before each
// sweep.
// A toast, an open menu and the dock float over the page: that is a warning, but red where no scrolling frees what is under
// the dock. What a scrolling box cuts off overlaps nothing.
import { parseSize } from "./sizes.js";

const TAP = 44;
const KIOSK = new Set(["s", "signin"]);
const HEADINGS = "h1, h2, h3, .title";
const TARGETS = "a, button, input, select, textarea, [role=button], [tabindex]";
const NATIVE = "a, button, input, select, textarea, [role=button]";
/** Smaller than TAP to a mouse, which a sweep has, and as large to a finger: a row's picture (library.css, `pointer: coarse`). */
const FINGER = ".fm-pic";
/** 5 px a module: what a camera reads from arm's length (screen-qr.js). */
const QR_LEAST = 205;
/** The code's least share of the window's height in a room, and from what width a window is one. */
const ROOM_SHARE = 0.35;
const ROOM_W = 1024;
/** How far a tile's sides may differ, and the least share of it that its icon takes. */
const TILE_OFF = 0.1;
const TILE_ICON = 0.4;
/** A tile that stands in for a picture: as large as the picture would be, whatever its icon takes (live.css). */
const STAND_IN = ".face > .thumb";
/** What is meant to scroll sideways: past its side a target waits, it is not cut. */
const SIDEWAYS = ".tabs, .nav-links, .fm-text-table";
/** What lies over its neighbors by design: a lifted layer, a list's standing header, the fan of several selected, and the
 * chevron on a folder's picture. A dialog lies over the page too, but what is in it is held to the rule. */
const LIFTED = ".toast, :popover-open, .fm-dock, .fm-head, .fm-stack, .fm-mark";
/** The smallest step of the type scale (base.css). */
const TEXT_LEAST = 13;
/** The least between a step's number and its button, beside it or under it. Bars and rows stand closer on purpose. */
const NEAR = 8;
const NO_FILL = /^(?:transparent|rgba\(.*, 0\))$/;
/** What sets its children side by side, each centered on the others. */
const ROWS = ".actions, .actions-row, .sheet-foot, .fm-bar, .fm-controls, .code-row, .step-name, .bar";

/** A short name for an element in a report. */
const named = (/** @type {Element} */ el) => {
  const id = el.id ? `#${el.id}` : "";
  const cls = !id && el.classList.length ? `.${[...el.classList].join(".")}` : "";
  const text = (el.getAttribute("aria-label") ?? el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 24);
  return `${el.localName}${id}${cls}${text ? ` "${text}"` : ""}`;
};

/** The box of an element a person can see, or null: hidden, screen-reader-only or wholly off the page's start. */
function seen(/** @type {Element} */ el) {
  if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return null;
  const r = el.getBoundingClientRect();
  return r.width > 1 && r.height > 1 && r.right > 0 && r.bottom > 0 ? r : null;
}

/** The scrolling boxes around an element, inside out, up to what is lifted off the page: a dialog, a menu, the dock. */
function scrollers(/** @type {Element} */ el) {
  const boxes = [];
  for (let up = /** @type {Element | null} */ (el); up && up !== el.ownerDocument.body; up = up.parentElement) {
    const style = el.ownerDocument.defaultView?.getComputedStyle(up);
    if (up !== el && /auto|scroll/.test(style?.overflowY ?? "")) boxes.push(up);
    if (style?.position === "fixed" || up.matches("dialog:modal, :popover-open")) break;
  }
  return boxes;
}

/** An element's lines as a person can tap them: less what the scrolling boxes around it cut off. */
function lines(/** @type {Element} */ el) {
  const cuts = scrollers(el).map((box) => box.getBoundingClientRect());
  return [...el.getClientRects()].map((r) => ({
    left: Math.max(r.left, ...cuts.map((c) => c.left)),
    top: Math.max(r.top, ...cuts.map((c) => c.top)),
    right: Math.min(r.right, ...cuts.map((c) => c.right)),
    bottom: Math.min(r.bottom, ...cuts.map((c) => c.bottom)),
  }));
}

/** The side a target passes, or "": the window's, or that of a box around it that scrolls down, not sideways. */
function pastSide(/** @type {Element} */ el, /** @type {Window} */ win) {
  if (el.closest(SIDEWAYS)) return "";
  const r = el.getBoundingClientRect();
  if (r.left < -0.5 || r.right > win.innerWidth + 0.5) return "the window's side";
  const box = scrollers(el).find((b) => {
    const c = b.getBoundingClientRect();
    return r.left < c.left - 0.5 || r.right > c.right + 0.5;
  });
  return box ? `the side of ${named(box)}` : "";
}

/** How far up an element still goes when everything around it scrolls to its end. Fixed, it stays; sticky, it goes as far
 * as the place it sticks at. */
function climb(/** @type {Element} */ el) {
  const root = el.ownerDocument.scrollingElement;
  let sum = 0;
  let most = Number.POSITIVE_INFINITY;
  for (let up = /** @type {Element | null} */ (el); up; up = up.parentElement) {
    const style = el.ownerDocument.defaultView?.getComputedStyle(up);
    if (up !== el && (up === root || /auto|scroll/.test(style?.overflowY ?? ""))) {
      sum += Math.min(most, up.scrollHeight - up.clientHeight - up.scrollTop);
      most = Number.POSITIVE_INFINITY;
    }
    if (style?.position === "fixed" || up.matches("dialog:modal, :popover-open")) break;
    if (style?.position !== "sticky") continue;
    const from = scrollers(up)[0]?.getBoundingClientRect().top ?? 0;
    // Stuck by its foot alone (top: auto) it does not go up at all.
    most = Math.min(most, Math.max(0, up.getBoundingClientRect().top - from - Number.parseFloat(style.top)) || 0);
  }
  return sum;
}

/** Whether `el`, now behind the dock, comes clear above it at the end of its scroll. */
const clears = (/** @type {Element} */ el, /** @type {Element} */ dock) =>
  el.getBoundingClientRect().bottom - climb(el) <= dock.getBoundingClientRect().top + 0.5;

/** Whether `el` stays under one of the dock's bars at the end of its scroll. The dock's own box is as wide as the window
 * and takes no tap: what stands beside its bars is free. */
function docked(/** @type {Element} */ el, /** @type {Element} */ dock) {
  const r = el.getBoundingClientRect();
  return [...(paints(dock) ? [dock] : dock.children)].some((bar) => {
    const b = bar.getBoundingClientRect();
    return b.width > 0 && r.right > b.left && r.left < b.right && r.bottom > b.top && !clears(el, bar);
  });
}

/** Whether `over` floats over `under` by design: a toast, an open menu, the dock over what can be scrolled clear of it,
 * and a list's standing header over a row that has scrolled under it, but not over the row that has focus. */
function floats(/** @type {Element} */ over, /** @type {Element} */ under) {
  const layer = over.closest(".toast, :popover-open");
  if (layer && !layer.contains(under)) return true;
  const dock = over.closest(".fm-dock");
  if (dock && !dock.contains(under) && clears(under, dock)) return true;
  const row = over.closest(".fm-head") && under.closest(".fm-row");
  if (!row || row.matches(":focus-within")) return false;
  return [row.ownerDocument.scrollingElement, ...scrollers(row)].some((box) => box && box.scrollTop > 0);
}

/** The size two targets share, or null. Line by line: the one box around a wrapped link also covers its neighbors' words. */
function overlap(/** @type {Element} */ a, /** @type {Element} */ b) {
  for (const p of lines(a))
    for (const q of lines(b)) {
      const w = Math.min(p.right, q.right) - Math.max(p.left, q.left);
      const h = Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top);
      if (w > 0.5 && h > 0.5) return `${Math.round(w)}×${Math.round(h)}`;
    }
  return null;
}

/**
 * A link among words is held to its line, not to a button's size (WCAG 2.5.8, inline). In a bullet or a table cell the
 * words must stand right beside it, in its line: a link that is the whole of either, sits by a button or is placed
 * outside the line is a target of its own.
 */
const inSentence = (/** @type {Element} */ el) => {
  if (el.localName !== "a") return false;
  const words = (/** @type {Element | null | undefined} */ e) => (e?.textContent ?? "").replace(/\s+/g, "").length;
  if (words(el.closest("p")) > words(el)) return true;
  if (el.ownerDocument.defaultView?.getComputedStyle(el).display !== "inline") return false;
  const line = el.parentElement;
  return /^(?:li|th|td)$/.test(line?.localName ?? "") && [...(line?.childNodes ?? [])].some(isWords);
};
const isWords = (/** @type {Node} */ node) => node.nodeType === Node.TEXT_NODE && /\p{L}/u.test(node.nodeValue ?? "");

/** Shortened on purpose, by an ellipsis, and said in full by a title on the element or on what holds it. */
function toldInFull(/** @type {Element} */ el, /** @type {CSSStyleDeclaration} */ style) {
  if (style.textOverflow !== "ellipsis" && !(Number(style.webkitLineClamp) > 0)) return false;
  const plain = (/** @type {string | null | undefined} */ text) => (text ?? "").replace(/\s+/g, " ").trim();
  for (let up = /** @type {Element | null} */ (el); up; up = up.parentElement)
    if (plain(up.getAttribute("title")).includes(plain(el.textContent))) return true;
  return false;
}

/** Whether a person sees only part of an element's words and nothing says the rest. */
function cut(/** @type {Element} */ el, /** @type {Window} */ win) {
  if (!el.textContent?.trim() || el.clientWidth <= 1 || el.clientHeight <= 1) return false;
  const style = win.getComputedStyle(el);
  const x = /hidden|clip/.test(style.overflowX) && el.scrollWidth - el.clientWidth > 1;
  const y = /hidden|clip/.test(style.overflowY) && el.scrollHeight - el.clientHeight > 1;
  // Held to some lines with nothing hiding the rest: the next line shows over what stands below.
  if (Number(style.webkitLineClamp) > 0 && style.overflowY === "visible" && el.scrollHeight - el.clientHeight > 1)
    return Boolean(seen(el));
  return (x || y) && Boolean(seen(el)) && !toldInFull(el, style);
}

/** Whether an element has a surface of its own: a fill or a shadow. */
function surfaced(/** @type {Element} */ el) {
  const style = el.ownerDocument.defaultView?.getComputedStyle(el);
  return !NO_FILL.test(style?.backgroundColor ?? "") || (style?.boxShadow ?? "none") !== "none";
}

/** An element's box less what any box around it clips. */
function shown(/** @type {Element} */ el) {
  const r = el.getBoundingClientRect();
  const box = { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
  for (let up = el.parentElement; up && up !== el.ownerDocument.body; up = up.parentElement) {
    if (el.ownerDocument.defaultView?.getComputedStyle(up).overflow === "visible") continue;
    const c = up.getBoundingClientRect();
    box.left = Math.max(box.left, c.left);
    box.top = Math.max(box.top, c.top);
    box.right = Math.min(box.right, c.right);
    box.bottom = Math.min(box.bottom, c.bottom);
  }
  return box;
}

/** The pairs of surfaces that lie half over each other: neither holds the other, and each sticks out. */
function crossed(/** @type {Iterable<Element>} */ els) {
  const cards = [...els]
    .filter((el) => !el.closest(`svg, .sr, [inert], ${LIFTED}`) && seen(el) && surfaced(el))
    .map((el) => ({ el, r: shown(el) }))
    .filter(({ r }) => r.right - r.left > 1 && r.bottom - r.top > 1);
  const within = (/** @type {typeof cards[0]["r"]} */ a, /** @type {typeof cards[0]["r"]} */ b) =>
    a.left >= b.left - 1 && a.top >= b.top - 1 && a.right <= b.right + 1 && a.bottom <= b.bottom + 1;
  return cards.flatMap((a, i) =>
    cards.slice(i + 1).flatMap((b) => {
      if (a.el.closest("dialog") !== b.el.closest("dialog")) return [];
      if (a.el.contains(b.el) || within(a.r, b.r) || within(b.r, a.r)) return [];
      const w = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
      const h = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
      return w > 1 && h > 1 ? [`${named(a.el)} x ${named(b.el)} (${Math.round(w)}×${Math.round(h)})`] : [];
    }),
  );
}

/** What is wrong with a tile that holds an icon and nothing else, or "": a button's shape is its row's. */
function offTile(/** @type {Element} */ el) {
  const [icon, more] = el.querySelectorAll("svg");
  const r = seen(el);
  if (!r || !icon || more || el.textContent?.trim() || el.closest(NATIVE) || el.querySelector(NATIVE) || !surfaced(el))
    return "";
  // A frame around a tile is not the tile.
  for (let up = icon.parentElement; up && up !== el; up = up.parentElement) if (surfaced(up)) return "";
  const [long, short] = [Math.max(r.width, r.height), Math.min(r.width, r.height)];
  const i = icon.getBoundingClientRect();
  const share = Math.max(i.width, i.height) / long;
  if (long - short <= long * TILE_OFF && (share >= TILE_ICON || el.matches(STAND_IN))) return "";
  return `${named(el)} ${Math.round(r.width)}×${Math.round(r.height)}, icon ${Math.round(share * 100)}%`;
}

/** Whether a room's code is too small to be read across it. */
const lost = (/** @type {number} */ qr, /** @type {number} */ w, /** @type {number} */ h) =>
  w >= ROOM_W && w > h && qr < h * ROOM_SHARE;

/** The planted cases of the rules on size and place: the names of those that are not judged as they should be. */
function plantedShapes() {
  const holder = document.createElement("div");
  holder.style.cssText = "position:fixed;top:0;left:0";
  const card = (/** @type {string} */ css, /** @type {number} */ icon = 0) => {
    const el = document.createElement("div");
    el.style.cssText = `position:absolute;background:#fff;${css}`;
    if (icon) {
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.style.cssText = `display:block;width:${icon}px;height:${icon}px`;
      el.append(svg);
    }
    holder.append(el);
    return el;
  };
  document.body.append(holder);
  const panel = card("top:40px;left:0;width:200px;height:100px");
  const over = card("top:20px;left:50px;width:80px;height:40px");
  const above = card("top:0;left:150px;width:40px;height:20px");
  const square = card("top:200px;left:0;width:60px;height:60px", 30);
  const face = card("top:200px;left:300px");
  face.className = "face";
  const standIn = (/** @type {number} */ width) => {
    const el = card(`position:static;width:${width}px;height:180px`, 58);
    el.className = "thumb";
    face.append(el);
    return offTile(el);
  };
  const heading = (/** @type {number} */ width) => {
    const el = card(`top:300px;left:0;width:${width}px;font-size:40px;overflow-wrap:anywhere`);
    el.textContent = "2 Files Waiting";
    return broken(el);
  };
  const dock = card("position:fixed;background:none;bottom:0;left:0;width:300px;height:60px");
  const bar = card("bottom:0;left:100px;width:100px;height:60px");
  dock.append(bar);
  const low = (/** @type {number} */ left) => card(`position:fixed;bottom:0;left:${left}px;width:40px;height:40px`);
  // A box that scrolls down, with more in it than it shows: what `css` places in it, and its list with a header.
  const scroller = card("bottom:0;left:0;position:fixed;width:200px;height:100px;overflow:auto");
  const inside = (/** @type {string} */ css, /** @type {Element} */ into = scroller) => {
    const el = document.createElement("div");
    el.style.cssText = css;
    into.append(el);
    return el;
  };
  const row = inside("height:40px");
  row.className = "fm-row";
  const head = inside("position:sticky;top:0;height:40px");
  head.className = "fm-head";
  const item = inside("height:40px;margin-top:20px");
  const wide = inside("width:240px;height:40px");
  const foot = inside("position:sticky;bottom:0;height:40px");
  inside("height:300px");
  const pinned = inside("position:fixed;bottom:0;left:120px;width:40px;height:40px");
  const tabs = inside("width:100px;overflow-x:auto");
  tabs.className = "tabs";
  const tab = inside("width:240px;height:10px", tabs);
  const atRest = floats(head, row);
  const below = [item, foot, pinned].map((el) => clears(el, bar));
  scroller.scrollTop = 20;
  const dialog = document.createElement("dialog");
  dialog.open = true;
  holder.append(dialog);
  const asked = [
    inside("position:absolute;top:0;left:0;width:200px;height:100px;background:#fff", dialog),
    inside("position:absolute;top:-20px;left:50px;width:80px;height:40px;background:#fff", dialog),
  ];
  const wrong = [
    ["a button past the side of a box that scrolls", pastSide(wide, window) !== ""],
    ["a button inside that box", pastSide(item, window) === ""],
    ["a tab past the side of its bar", pastSide(tab, window) === ""],
    ["a list's header over a row at rest", !atRest],
    ["a list's header over a row scrolled under it", floats(head, row)],
    ["a row over its list's header", !floats(row, head)],
    ["a row that scrolls clear of the dock", below[0] === true],
    ["a sticky foot under the dock", below[1] === false],
    ["a fixed button under the dock", below[2] === false],
    ["a chip half over its panel in a dialog", crossed(asked).length === 1],
    ["a dialog's panel over the page's", crossed([panel, ...asked.slice(0, 1)]).length === 0],
    ["a button under a bar of the dock", docked(low(120), dock)],
    ["a button beside the dock's bars", !docked(low(20), dock)],
    ["a heading broken inside a word", heading(100) === "Waiting"],
    ["a heading broken between words", heading(170) === ""],
    ["a chip half over its panel", crossed([panel, over]).length === 1],
    ["a chip above its panel", crossed([panel, above]).length === 0],
    ["a square tile", offTile(square) === ""],
    ["a stretched tile", offTile(card("top:200px;left:100px;width:90px;height:60px", 40)) !== ""],
    ["an icon lost on its tile", offTile(card("top:200px;left:200px;width:60px;height:60px", 14)) !== ""],
    ["a square tile in a picture's place", standIn(180) === ""],
    ["a stretched tile in a picture's place", standIn(260) !== ""],
    ["a code at 28% of a room", lost(302, 1920, 1080)],
    ["a code at half a room", !lost(540, 1920, 1080)],
  ].flatMap(([name, right]) => (right ? [] : [String(name)]));
  holder.remove();
  return wrong;
}

/** The planted cases, on this page: what is wrong with the rule, or "". */
export function planted() {
  const words = "A name far too long for its box.pptx";
  const wrong = [
    { name: "shortened, full name in a title", title: words, how: "ellipsis", red: false },
    { name: "shortened, full name nowhere", title: "Open", how: "ellipsis", red: true },
    { name: "cut with no ellipsis", title: words, how: "clip", red: true },
  ].filter(({ title, how, red }) => {
    const holder = document.createElement("div");
    holder.title = title;
    const box = document.createElement("div");
    box.style.cssText = `width:60px;overflow:hidden;white-space:nowrap;text-overflow:${how}`;
    box.textContent = words;
    holder.append(box);
    document.body.append(holder);
    const got = cut(box, window);
    holder.remove();
    return got !== red;
  });
  return [...wrong.map((c) => c.name), ...plantedShapes()].join("; ");
}

/** The first word of a heading that stands on two lines, or "". A hyphen or a slash is a fair place to break. */
function broken(/** @type {Element} */ heading) {
  const doc = heading.ownerDocument;
  const walk = doc.createTreeWalker(heading, NodeFilter.SHOW_TEXT);
  for (let node = walk.nextNode(); node; node = walk.nextNode())
    for (const { 0: word, index } of (node.nodeValue ?? "").matchAll(/[\p{L}\p{N}'’]+/gu)) {
      const range = doc.createRange();
      range.setStart(node, index);
      range.setEnd(node, index + word.length);
      const [first, ...rest] = range.getClientRects();
      if (first && rest.some((r) => r.top >= first.bottom - first.height / 2)) return word;
    }
  return "";
}

/** Every rule on a settled page. */
export function measure(/** @type {Window} */ win, /** @type {string} */ surface, /** @type {number} */ width) {
  const doc = win.document;
  /** @type {Record<string, string[]>} */
  const fails = {};
  /** @type {Record<string, string[]>} */
  const warns = {};
  const add = (/** @type {Record<string, string[]>} */ to, /** @type {string} */ check, /** @type {string} */ what) => {
    to[check] ??= [];
    to[check].push(what);
  };

  const root = /** @type {Element} */ (doc.scrollingElement);
  if (root.scrollWidth > win.innerWidth + 1 || (KIOSK.has(surface) && root.scrollHeight > win.innerHeight + 1))
    add(fails, "scroll", `page is ${root.scrollWidth}×${root.scrollHeight}`);

  // A room screen's item with no box of its own: nothing else here sees an empty stage.
  for (const el of doc.querySelectorAll("#view:not([hidden]) #frame > :not([inert])")) {
    // A picture has no box (display: contents): its image does.
    const drawn = el.querySelector(":scope > img") ?? el;
    const box = drawn.getBoundingClientRect();
    if (drawn.checkVisibility({ visibilityProperty: true }) && (box.width < 40 || box.height < 40))
      add(fails, "empty", `${named(drawn)} is ${Math.round(box.width)}×${Math.round(box.height)}`);
  }

  // Under a modal dialog the rest of the page takes no tap.
  const scope = doc.querySelector("dialog:modal") ?? doc;
  const targets = [];
  for (const el of scope.querySelectorAll(TARGETS)) {
    if (el.closest("[inert]") || (!el.matches(NATIVE) && el.getAttribute("tabindex") === "-1")) continue;
    const r = seen(el);
    if (!r) continue;
    targets.push({ el, r });
    const side = pastSide(el, win);
    if (side) add(fails, "cut", `${named(el)} by ${side}`);
  }
  // The page's last rows meet the dock only at the end of its scroll, wherever it stands now.
  const dock = [...scope.querySelectorAll(".fm-dock")].find(seen);
  for (const { el } of dock ? targets : []) {
    if (el.closest(".fm-dock, .toast, :popover-open")) continue;
    if (docked(el, /** @type {Element} */ (dock))) add(fails, "dock", `${named(el)} stays under it`);
  }
  for (const [i, a] of targets.entries()) {
    for (const b of targets.slice(i + 1)) {
      if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
      const shared = overlap(a.el, b.el);
      const to = shared && (floats(a.el, b.el) || floats(b.el, a.el)) ? warns : fails;
      if (shared) add(to, "overlap", `${named(a.el)} x ${named(b.el)} (${shared})`);
    }
    // A tick is tapped by its whole label too.
    const r = (a.el.matches("[type=checkbox]") && a.el.closest("label")?.getBoundingClientRect()) || a.r;
    // A list's tick in a text file is a picture of one: it takes no tap.
    if (a.el.matches(".fm-text [type=checkbox]:disabled")) continue;
    if (!inSentence(a.el) && (r.width < TAP - 0.5 || r.height < TAP - 0.5))
      add(
        width >= 1024 || a.el.matches(FINGER) ? warns : fails,
        "tap",
        `${named(a.el)} ${Math.round(r.width)}×${Math.round(r.height)}`,
      );
  }

  for (const el of doc.body.querySelectorAll("*")) {
    if (cut(el, win))
      add(fails, "cut", `${named(el)} ${el.scrollWidth}×${el.scrollHeight} in ${el.clientWidth}×${el.clientHeight}`);
  }

  for (const el of scope.querySelectorAll("*")) {
    if (el.closest("svg, .sr, [inert]") || ![...el.childNodes].some(isWords) || !seen(el)) continue;
    const size = Number.parseFloat(win.getComputedStyle(el).fontSize);
    if (size < TEXT_LEAST) add(fails, "small", `${named(el)} ${size}`);
    const over = covering(el);
    if (over) add(floats(over, el) ? warns : fails, "covered", `${named(el)} by ${named(over)}`);
  }

  for (const el of scope.querySelectorAll(HEADINGS)) {
    const word = el.closest("[inert]") || !seen(el) ? "" : broken(el);
    if (word) add(fails, "word", `${named(el)} inside "${word}"`);
  }

  for (const row of doc.querySelectorAll(ROWS)) {
    // A fill lies behind its row, not in it.
    const inRow = [...row.children].filter((el) => win.getComputedStyle(el).position !== "absolute");
    const boxes = inRow.flatMap((el) => seen(el) ?? []);
    for (const [i, p] of boxes.entries()) {
      const q = boxes[i + 1];
      const shared = q ? Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top) : 0;
      if (!q || shared < Math.min(p.height, q.height) / 2) continue;
      const off = Math.abs(p.top + p.bottom - q.top - q.bottom) / 2;
      if (off > 1) add(fails, "line", `${named(row)}: child ${i + 2} is ${off.toFixed(1)} off child ${i + 1}`);
    }
  }

  for (const num of doc.querySelectorAll(".step-num")) {
    const n = seen(num);
    const button = [...(num.closest(".step")?.querySelectorAll("button") ?? [])].find(seen);
    if (!n || !button) continue;
    const b = button.getBoundingClientRect();
    const gap = b.top < n.bottom && b.bottom > n.top ? b.left - n.right : b.top - n.bottom;
    if (gap < NEAR - 0.5) add(fails, "near", `${named(num)} is ${gap.toFixed(1)} from ${named(button)}`);
  }

  const code = doc.querySelector("#qr");
  const qr = (code && seen(code)?.width) || 0;
  if (qr && qr < QR_LEAST - 0.5) add(fails, "qr", `${Math.round(qr)} wide`);
  if (qr && surface === "s" && lost(qr, win.innerWidth, win.innerHeight))
    add(fails, "room", `${Math.round(qr)} is ${Math.round((qr / win.innerHeight) * 100)}% of the window's height`);
  const parts = [...scope.querySelectorAll("*")];
  for (const pair of crossed(parts)) add(fails, "across", pair);
  for (const found of parts.map(offTile)) if (found) add(fails, "tile", found);
  return { fails, warns, qr };
}

/** What stands over the middle of an element's first line, or null: nothing, or that point is out of sight. */
function covering(/** @type {Element} */ el) {
  const range = el.ownerDocument.createRange();
  range.selectNodeContents([...el.childNodes].find(isWords) ?? el);
  const [line] = range.getClientRects();
  if (!line) return null;
  const [x, y] = [line.left + line.width / 2, line.top + line.height / 2];
  const hidden = scrollers(el).some((box) => {
    const b = box.getBoundingClientRect();
    return x < b.left || x > b.right || y < b.top || y > b.bottom;
  });
  if (hidden) return null;
  for (const top of el.ownerDocument.elementsFromPoint(x, y)) {
    // A label's words under its own field, or a card under its link, are one thing.
    if (top.contains(el) || el.contains(top) || el.parentElement?.contains(top)) return null;
    if (paints(top)) return top;
  }
  return null;
}

/** Whether an element draws anything of its own there: a bar's empty middle hides nothing. */
function paints(/** @type {Element} */ el) {
  const style = el.ownerDocument.defaultView?.getComputedStyle(el);
  const bare = NO_FILL.test(style?.backgroundColor ?? "") && style?.backgroundImage === "none";
  return !bare || el.matches("img, canvas, video, iframe, svg, svg *");
}

/** One state's results across windows held upright: a wider one, or a taller one as wide, never gets a smaller code. */
export function narrower(/** @type {{size: string, qr?: number, fails: Record<string, string[]>}[]} */ results) {
  const upright = results
    .map((r) => ({ r, qr: r.qr ?? 0, ...(parseSize(r.size) ?? { w: 0, h: 0 }) }))
    .filter((p) => p.qr && p.w < p.h);
  for (const a of upright)
    for (const b of upright)
      if ((a.w < b.w || (a.w === b.w && a.h < b.h)) && a.qr > b.qr + 1)
        b.r.fails.qr = [`${Math.round(b.qr)} wide, but ${Math.round(a.qr)} at ${a.r.size}`];
}
