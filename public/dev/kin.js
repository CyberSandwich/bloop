// `fit.html?kin`: every part that shows, by its role and its look, held against the parts of the approved screens (looks.js
// APPROVED) swept in the same run at the same size. A look that no approved part of its role has is a finding; a role that no
// approved screen shows is new and needs an eye. Also: a full-page card has the mark (#mascot). So a part drawn apart is found
// with no rule written for it. Planted cases prove it before a sweep.
import { cards, seen, styled, within } from "./rules-card.js";

/** What of its look counts, by role: a card's height and a word's background go by what they hold. */
const BUTTON = ["back", "edge", "height", "corner", "size", "weight"];
const COUNTS = /** @type {Record<string, (keyof Look)[]>} */ ({
  "bar pill": BUTTON,
  "pill on the ground": BUTTON,
  "button on a card": BUTTON,
  "icon button": ["back", "edge", "height", "corner"],
  "text button": ["back", "size", "weight"],
  "text link": ["size", "weight"],
  card: ["back", "edge", "corner"],
  field: ["back", "edge", "height", "corner", "size"],
  "icon tile": ["back", "edge", "height", "corner"],
  title: ["size", "weight"],
  line: ["size", "weight"],
});
/** Heights that differ by less are the same. */
const HAIR = 1.5;
/** The least and the most a button is high and a tile wide: what is larger is a row or a picture. */
const TILE_LEAST = 40;
const ACTION_MOST = 100;
const NO_FILL = /^(?:transparent|rgba\(.*, 0\)|.*\/ 0%?\))$/;

/**
 * @typedef {{back: string, edge: string, height: number, corner: string, size: string, weight: string}} Look
 * @typedef {{role: string, name: string, look: Look}} Part
 * @typedef {{kind: "action" | "card" | "field" | "tile" | "title" | "line", place: "bar" | "card" | "ground",
 *   icon?: boolean, inWords?: boolean, bare?: boolean, besideDrawn?: boolean}} Standing
 */

/** A part's role, by where it stands and what it is; never by how it is drawn, but for a button with no drawn one beside it. @param {Standing} s */
function roleOf({ kind, place, icon, inWords, bare, besideDrawn }) {
  if (kind === "tile") return "icon tile";
  if (kind === "title" || kind === "line") return place === "card" ? kind : `${kind} on the ground`;
  if (kind !== "action") return kind;
  if (inWords) return "text link";
  if (place === "bar") return "bar pill";
  if (icon) return "icon button";
  if (place === "ground") return "pill on the ground";
  // A button drawn as words beside a drawn one is held to the buttons; alone under a form it is a text button.
  return bare && !besideDrawn ? "text button" : "button on a card";
}

/** How light a color is, 0 to 1. @param {string} color */
function light(color) {
  const n = (color.match(/-?[\d.]+%?/g) ?? []).map((v) => Number.parseFloat(v) / (v.endsWith("%") ? 100 : 1));
  const [a = 0, b = 0, c = 0] = n;
  if (/^ok?l(ab|ch)/.test(color)) return a;
  const unit = color.startsWith("color(") ? 1 : 255;
  return (0.2126 * a + 0.7152 * b + 0.0722 * c) / unit;
}

/** The layers of a `box-shadow` that draw something, as kinds. @param {string} shadow */
function shadows(shadow) {
  if (!shadow || shadow === "none") return [];
  return shadow.split(/,(?![^(]*\))/).flatMap((layer) => {
    const color = layer.match(/[a-z]+\((?:[^()]|\([^()]*\))*\)|#\w+|transparent/i)?.[0] ?? "";
    const [x = 0, y = 0, blur = 0, spread = 0] = (layer.replace(color, "").match(/-?[\d.]+(?:px)?/g) ?? []).map((v) =>
      Number.parseFloat(v),
    );
    if (NO_FILL.test(color) || !(x || y || blur || spread)) return [];
    return [/\binset\b/.test(layer) ? "inner edge" : blur ? "shadow" : "outline"];
  });
}

/** A part's look from its computed style. @param {any} style @param {number} height @param {boolean} glass @returns {Look} */
function lookOf(style, height, glass) {
  const fill = style.backgroundColor || "transparent";
  const frosted = glass || Boolean(style.backdropFilter && style.backdropFilter !== "none");
  const back = frosted ? "glass" : NO_FILL.test(fill) ? "none" : light(fill) < 0.5 ? "dark" : "light";
  const border =
    Number.parseFloat(style.borderTopWidth) > 0 &&
    style.borderTopStyle !== "none" &&
    !NO_FILL.test(style.borderTopColor);
  const edge =
    [...new Set([...(border ? ["border"] : []), ...shadows(style.boxShadow)])].sort().join(" and ") || "none";
  const radius = String(style.borderTopLeftRadius || "0px");
  const r = Number.parseFloat(radius);
  const round = radius.endsWith("%") ? r >= 50 : r > 0 && r >= height / 2 - 1;
  return {
    back,
    edge,
    height: Math.round(height),
    corner: round ? "round" : `${Math.round(r)}px`,
    size: style.fontSize,
    weight: style.fontWeight,
  };
}

const name = (/** @type {Element} */ el) => {
  const said = (el.getAttribute("aria-label") ?? el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 24);
  const own = el.id ? `#${el.id}` : el.classList[0] ? `.${el.classList[0]}` : "";
  return `${el.localName}${own}${said ? ` "${said}"` : ""}`;
};

/** Words of its own, beside what it holds. */
const worded = (/** @type {Element | null} */ el) =>
  Boolean(el && [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && /\p{L}/u.test(n.nodeValue ?? "")));

const ACTION = "a[href], button, .btn, .framed, .tabs";
const WRITTEN = ".btn, .framed, .tabs";
/** What is no button of a page: toasts, the skip link, the logo and mark, rows and cells that are content. */
const NOT_ACTION =
  ".skip, .toast-stack *, .tabs *, .logo, #mascot, #mascot *, .item, .row, .menu-item, [role=menuitem], .sq";

/**
 * Every part that shows in a settled page. @param {ParentNode} scope @returns {Part[]}
 */
export function parts(scope) {
  const ground = cards(scope);
  const place = (/** @type {Element} */ el) =>
    el.closest(".bar") ? "bar" : ground.some((card) => card !== el && within(el, card)) ? "card" : "ground";
  const glass = (/** @type {Element} */ el) => el.matches(".glass");
  /** @type {Part[]} */
  const out = [];
  const add = (/** @type {Element} */ el, /** @type {Standing} */ standing) => {
    const box = seen(el);
    if (box) out.push({ role: roleOf(standing), name: name(el), look: lookOf(styled(el), box.height, glass(el)) });
  };
  const drawn = (/** @type {Element} */ el) => {
    const look = lookOf(styled(el), el.getBoundingClientRect().height, glass(el));
    return look.back !== "none" || look.edge !== "none";
  };
  for (const card of ground) add(card, { kind: "card", place: "ground" });
  for (const el of scope.querySelectorAll(ACTION)) {
    const box = seen(el);
    if (!box || el.matches(NOT_ACTION) || box.height > ACTION_MOST || el.querySelector("img, .thumb")) continue;
    const written = el.matches(WRITTEN);
    add(el, {
      kind: "action",
      place: place(el),
      inWords: !written && Boolean(el.closest("p, li")) && styled(el).display.startsWith("inline"),
      icon: !written && !el.textContent?.trim(),
      bare: !drawn(el),
      besideDrawn: [...(el.parentElement?.children ?? [])].some(
        (other) => other !== el && other.matches(ACTION) && seen(other) && drawn(other),
      ),
    });
  }
  // A focused or refused field wears its ring.
  for (const el of scope.querySelectorAll(".field"))
    if (!el.matches(":focus, :focus-within, [aria-invalid=true]")) add(el, { kind: "field", place: place(el) });
  for (const el of scope.querySelectorAll("*")) {
    if (el.children.length !== 1 || el.children[0]?.localName !== "svg" || el.textContent?.trim()) continue;
    if (el.closest(`a, button, .captcha, #mascot, [class*=qr]`)) continue;
    const box = seen(el);
    if (box && box.width >= TILE_LEAST && Math.abs(box.width - box.height) < box.width / 10)
      add(el, { kind: "tile", place: place(el) });
  }
  for (const el of scope.querySelectorAll("h1, h2, .title, .head > strong"))
    add(el, { kind: "title", place: place(el) });
  for (const el of scope.querySelectorAll(".head > p:not(.title), .msg-face > p:not(.title)"))
    if (worded(el) || el.querySelector("a, span")) add(el, { kind: "line", place: place(el) });
  return out;
}

/** A card that is the whole page, without the mark. A message on the wall, in a list or in a session is none. @param {Document} doc */
export function unmarked(doc) {
  const whole = [...doc.querySelectorAll("main.auth-card, .column.msg")].find(
    (el) => !el.matches(".pane, .item-card, .card, .msg-face") && seen(el),
  );
  const mark = doc.querySelector("#mascot");
  return whole && !(mark && seen(mark)) ? name(whole) : "";
}

/** @param {Look} a @param {Look} b @param {(keyof Look)[]} counts */
const apart = (a, b, counts) =>
  counts.filter((key) =>
    key === "height" ? Math.abs(a.height - b.height) >= HAIR : String(a[key]) !== String(b[key]),
  );

const SAID = /** @type {Record<keyof Look, string>} */ ({
  back: "background",
  edge: "edge",
  height: "height",
  corner: "corner",
  size: "font size",
  weight: "font weight",
});

/**
 * @typedef {{state: string, size: string, settled?: boolean, parts?: Part[] | null, unmarked?: string}} Laid
 * @typedef {{what: string, states: string[], sizes: string[]}} Line
 */

/**
 * What differs from the approved, and what no approved screen shows: one line each, with the states and sizes that show it.
 * @param {Laid[]} laid @param {Laid[]} approved @returns {{unlike: Line[], fresh: Line[]}}
 */
export function unlike(laid, approved) {
  /** size, then role. @type {Map<string, {part: Part, state: string}[]>} */
  const known = new Map();
  for (const { state, size, settled, parts: found } of approved) {
    if (settled === false) continue;
    for (const part of found ?? []) {
      const key = `${size} ${part.role}`;
      known.set(key, [...(known.get(key) ?? []), { part, state }]);
    }
  }
  const lines = { unlike: new Map(), fresh: new Map() };
  const tell = (
    /** @type {Map<string, {states: Set<string>, sizes: Set<string>}>} */ into,
    /** @type {string} */ what,
    /** @type {Laid} */ at,
  ) => {
    const line = into.get(what) ?? { states: new Set(), sizes: new Set() };
    line.states.add(at.state);
    line.sizes.add(at.size);
    into.set(what, line);
  };
  for (const own of laid) {
    // What never held still was caught on its way.
    if (own.settled === false) continue;
    if (own.unmarked) tell(lines.unlike, `${own.unmarked}: a full-page card without the mark (#mascot)`, own);
    for (const part of own.parts ?? []) {
      const all = known.get(`${own.size} ${part.role}`);
      if (!all) {
        tell(lines.fresh, `${part.role}: ${part.name}`, own);
        continue;
      }
      const counts = COUNTS[part.role] ?? BUTTON;
      const [near] = all
        .map((one) => ({ ...one, off: apart(part.look, one.part.look, counts) }))
        .sort((a, b) => a.off.length - b.off.length);
      if (!near?.off.length) continue;
      const differs = near.off.map((key) => `${SAID[key]} ${part.look[key]}, not ${near.part.look[key]}`).join("; ");
      tell(lines.unlike, `${part.role} ${part.name}: ${differs} (nearest: ${near.part.name} on ${near.state})`, own);
    }
  }
  const listed = (/** @type {Map<string, {states: Set<string>, sizes: Set<string>}>} */ all) =>
    [...all]
      .map(([what, at]) => ({ what, states: [...at.states], sizes: [...at.sizes] }))
      .sort((a, b) => b.states.length * b.sizes.length - a.states.length * a.sizes.length);
  return { unlike: listed(lines.unlike), fresh: listed(lines.fresh) };
}

/** One line as it is told: state, part, what differs, the nearest approved. */
export const line = (/** @type {Line} */ l) =>
  `${l.states[0]}${l.states.length > 1 ? ` (+${l.states.length - 1})` : ""} ${l.sizes.join(" ")}, ${l.what}`;

/** The planted cases: the names of those not told as they should be. */
export function plantedKin() {
  const holder = document.createElement("div");
  holder.style.cssText = "position:fixed;top:0;left:0;width:400px;font:13px/16px sans-serif";
  document.body.append(holder);
  /** @param {string} tag @param {string} css @param {(Node | string)[]} kids */
  const make = (tag, css, ...kids) => {
    const [own = "div", ...classes] = tag.split(".");
    const el = document.createElement(own);
    el.style.cssText = css;
    el.className = classes.join(" ");
    el.append(...kids);
    return el;
  };
  const card = (/** @type {Node[]} */ ...kids) =>
    make("section", "background:rgb(255,255,255);border-radius:20px;padding:12px;min-height:60px", ...kids);
  const BASE =
    "display:block;width:120px;height:48px;padding:0;border:0;border-radius:24px;font:600 16px/1 sans-serif;";
  const dark = () => make("button.btn", `${BASE}background:rgb(20,20,20)`, "Go");
  const pale = () =>
    make("button.btn", `${BASE}background:rgb(255,255,255);box-shadow:0 0 0 1px rgb(200,200,200)`, "No");
  const text = () => make("button.btn.text", `${BASE}background:transparent`, "No");
  const pill = (/** @type {boolean} */ frosted) =>
    make(`button.framed${frosted ? ".glass" : ""}`, `${BASE}background:rgba(255,255,255,0.7)`, "Demo");
  const tile = (/** @type {string} */ edge) => {
    const el = make(
      "span",
      `display:block;width:56px;height:56px;border-radius:24px;background:rgb(220,235,250);${edge}`,
    );
    el.append(document.createElementNS("http://www.w3.org/2000/svg", "svg"));
    return el;
  };
  const EDGE = "box-shadow:inset 0 0 0 1px rgb(200,200,200)";
  const read = (/** @type {Node[]} */ ...kids) => {
    holder.replaceChildren(...kids);
    return parts(holder);
  };
  const approved = [{ state: "ok", size: "s", parts: read(card(tile(EDGE), pale(), dark()), pill(true)) }];
  const told = (/** @type {Node[]} */ ...kids) =>
    unlike([{ state: "a", size: "s", parts: read(...kids) }], approved)
      .unlike.map((l) => l.what)
      .join("\n");
  const right = [
    ["the right parts", told(card(tile(EDGE), pale(), dark()), pill(true)) === ""],
    ["a solid pill on the ground", told(card(dark()), pill(false)).startsWith("pill on the ground")],
    ["a tile without its edge", told(card(tile(""), dark())).includes("edge none, not inner edge")],
    [
      "a text button for a light one",
      told(card(text(), dark())).includes('button on a card button.btn "No": background none'),
    ],
  ];
  holder.remove();
  return right.flatMap(([what, ok]) => (ok ? [] : [`kin: ${what}`]));
}
