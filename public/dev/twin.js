// A page of cards laid beside its twin, an approved page of the same kind (looks.js TWINS): what each is made of at one size, and what
// differs, one line a difference with the sizes and states that show it. `fit.html?look=code&twin` runs both. A difference is no
// fault by itself: it is mended, or stands in looks.js APART with its reason. Planted cases prove it before a sweep.
import { cards, lowest, PRINT_HAIR, prints, seen, styled } from "./rules-card.js";
import { parseSize } from "./sizes.js";

/** Under this height pages give way each in its own order (rules-card.js judges that), so only larger windows are compared. */
const LEAST_H = 540;
/** A phone's upright window: the cards stand at its foot. */
const PHONE_W = 640;
/** Lengths that differ by less are the same. */
const HAIR = 1.5;

const px = (/** @type {number} */ n) => Math.round(n);

/**
 * What one settled page of cards is made of: a name for each part or measure, and its value. @param {Window} win
 * @returns {Record<string, string | number> | null}
 */
export function traits(win) {
  const doc = win.document;
  const found = cards(doc.body);
  const boxes = found.map((el) => el.getBoundingClientRect());
  const first = found[0];
  if (!first) return null;
  /** @type {Record<string, string | number>} */
  const out = {};
  // The page's own parts beside its cards, whatever they are called: the bar, the mark, a notice.
  for (const el of doc.body.children)
    if (seen(el) && !el.matches("script, .skip, main, .bar, .toast-stack, dialog"))
      out[`part ${el.id ? `#${el.id}` : `${el.localName}.${el.classList[0] ?? ""}`}`] = "there";
  for (const el of doc.querySelectorAll(".bar > *")) {
    const r = seen(el);
    const name = (el.textContent ?? "").trim() || el.id;
    if (!r) continue;
    out[`bar ${name}`] = r.left > win.innerWidth / 2 ? "right" : "left";
    out[`bar ${name} height`] = px(r.height);
    out[`bar ${name} from the top`] = px(r.top);
  }
  const mark = doc.querySelector("#mascot");
  const at = mark && seen(mark);
  const box = /** @type {DOMRect} */ (boxes[0]);
  if (at) out["mark stands"] = at.right <= box.left + 1 ? "beside the cards" : "over the cards";
  const style = styled(first);
  out["card width"] = px(box.width);
  out["card corner"] = style.borderTopLeftRadius;
  out["card fill"] = style.backgroundColor;
  out["card room inside"] = Number.parseFloat(style.paddingLeft);
  const [a, b] = [...boxes].sort((x, y) => x.top - y.top);
  if (a && b && b.top >= a.bottom) out["room between cards"] = px(b.top - a.bottom);
  // The first that shows: a page keeps the parts of its other steps.
  const shown = (/** @type {string} */ what) => [...doc.querySelectorAll(what)].find((el) => seen(el)) ?? null;
  one(out, "tile", shown(".head .thumb"), ["width"]);
  one(out, "title", shown(".head h1, .title, .msg-face > h1"), ["fontSize", "fontWeight", "textAlign"]);
  one(out, "line", shown(".head p, .msg-face > p:not(.title)"), ["fontSize", "color"]);
  one(out, "field", shown(".field"), ["height", "fontSize", "borderTopLeftRadius"]);
  if (prints(doc).length) out["small print"] = "there";
  const buttons = found.flatMap((el) => [...el.querySelectorAll(".btn")]).filter((el) => seen(el));
  const dark = buttons.find((el) => el.matches(".primary"));
  if (buttons.length) out["leading button"] = dark ? "dark" : "none is dark";
  one(out, "button", dark ?? buttons[0] ?? null, ["height", "fontSize", "borderTopLeftRadius"]);
  if (win.innerWidth < PHONE_W) out["room under the cards"] = px(win.innerHeight - lowest(doc, boxes));
  return out;
}

/** Some measures of one part, if it shows. @param {Record<string, string | number>} out @param {string} name @param {Element | null} el @param {string[]} what */
function one(out, name, el, what) {
  const r = el && seen(el);
  if (!r) return;
  const style = /** @type {any} */ (styled(el));
  out[name] = "there";
  for (const key of what) out[`${name} ${key}`] = key === "height" || key === "width" ? px(r[key]) : style[key];
}

const same = (/** @type {string} */ key, /** @type {unknown} */ a, /** @type {unknown} */ b) => {
  const [x, y] = [Number.parseFloat(String(a)), Number.parseFloat(String(b))];
  const hair = key === "room under the cards" ? PRINT_HAIR : HAIR;
  return a === b || (/^[\d.]+(px)?$/.test(String(a)) && /^[\d.]+(px)?$/.test(String(b)) && Math.abs(x - y) < hair);
};

/** @typedef {{state: string, size: string, settled?: boolean, traits?: Record<string, string | number> | null}} Laid */

/**
 * What differs, most often seen first. A part only one of them has says so once; its measures are then not told.
 * @param {Laid[]} mine @param {(state: string) => string} twinOf @param {Laid[]} twins
 * @returns {{what: string, states: string[], sizes: string[]}[]}
 */
export function differ(mine, twinOf, twins) {
  /** @type {Map<string, {what: string, states: Set<string>, sizes: Set<string>}>} */
  const lines = new Map();
  for (const own of mine) {
    const other = twins.find((t) => t.size === own.size && t.state === twinOf(own.state));
    // What never held still was caught on its way.
    if (own.settled === false || other?.settled === false) continue;
    if (!own.traits || !other?.traits || (parseSize(own.size)?.h ?? 0) < LEAST_H) continue;
    for (const key of new Set([...Object.keys(own.traits), ...Object.keys(other.traits)])) {
      const [here, there] = [own.traits[key], other.traits[key]];
      if (here !== undefined && there !== undefined && same(key, here, there)) continue;
      // The measure of a part that one of them lacks.
      if ((here === undefined || there === undefined) && !ALONE.test(key)) continue;
      const what =
        here === undefined
          ? `${key}: the twin has it, this page lacks it`
          : there === undefined
            ? `${key}: only this page has it`
            : `${key}: ${here}, the twin ${there}`;
      const line = lines.get(what) ?? { what, states: new Set(), sizes: new Set() };
      line.states.add(own.state);
      line.sizes.add(own.size);
      lines.set(what, line);
    }
  }
  return [...lines.values()]
    .map((l) => ({ what: l.what, states: [...l.states], sizes: [...l.sizes] }))
    .sort((a, b) => b.states.length * b.sizes.length - a.states.length * a.sizes.length);
}
/** Names that stand for a part and not for a measure of one. */
const ALONE = /^(part \S+|bar (?!.*(height|top)$).+|tile|title|line|field|small print|leading button)$/;

/** The planted cases: the names of those not told as they should be. */
export function plantedTwin() {
  const twin = [
    {
      state: "t",
      size: "390x745",
      traits: {
        "part #mascot": "there",
        "leading button": "dark",
        "room under the cards": 16,
        tile: "there",
        "tile width": 56,
      },
    },
  ];
  const told = (/** @type {Record<string, string | number>} */ traits, size = "390x745") =>
    differ(
      [{ state: "a", size, traits: { ...twin[0]?.traits, ...traits } }],
      () => "t",
      twin.map((t) => ({ ...t, size })),
    )
      .map((l) => l.what)
      .join();
  const without = (/** @type {string} */ key) => {
    const traits = Object.fromEntries(Object.entries(twin[0]?.traits ?? {}).filter(([k]) => !k.startsWith(key)));
    return differ([{ state: "a", size: "390x745", traits }], () => "t", twin)
      .map((l) => l.what)
      .join();
  };
  return [
    ["a page as its twin", told({}) === ""],
    ["a mark only the twin has", without("part #mascot") === "part #mascot: the twin has it, this page lacks it"],
    ["a missing tile told once", without("tile") === "tile: the twin has it, this page lacks it"],
    ["a light leading button", told({ "leading button": "none is dark" }).startsWith("leading button: none is dark")],
    ["less room at the foot", told({ "room under the cards": 10 }) === "room under the cards: 10, the twin 16"],
    ["the height of a line of small print", told({ "room under the cards": 20 }) === ""],
    ["a hair's breadth", told({ "tile width": 57 }) === "" && told({ "tile width": 60 }) !== ""],
    ["a low window", told({ "tile width": 40 }, "844x342") === ""],
  ].flatMap(([name, right]) => (right ? [] : [String(name)]));
}
