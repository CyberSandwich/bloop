// The rules for a page of one or more cards (`.auth-card`: /signin, /invite, /code, /report, /j), beside those for every page
// (rules.js). Each finding is under its rule's name: `frame` (Back and Help in the bar, small print on the
// ground: no commas, no accent color), `bare` (a tick or a menu drawn by the browser), `mixed` (cards of two materials),
// `loose` (words on a card that are no head, label, field or button), `lead` (the dark button not the last in its row, or another button between it and the field of that row, or none dark among the cards' buttons),
// `reds` (a red icon beside a red button: the button alone is red),
// `seam` (a head nearer to or further from the button under it than that button is from the card's edge),
// `head` (a card's icon and title that are no shared head, or its icon over them; on every page, dialogs apart),
// `edge` (a head's words nearer to the card's right edge than its icon to the left one),
// `stuck` (a dead end with nothing to press; on every page but the room's screen, which nobody presses),
// `foot` (a phone's cards not as far from its foot as from its sides),
// `heights` (a button not of the page's one height, `--btn-h`, where there is room), `mute` (a wrong address that leaves its field as it was).
// Across the windows of one width: `early` (a card that takes less room than the window still has for its better way),
// `center` (cards off the window's middle while they would stand there clear of the bar).
// Planted cases prove each before a sweep.
import { parseSize } from "./sizes.js";

/** A page of cards. */
const PAGE = "main:is(.auth-card, .column.msg)";
/** Boxes that are no card: what floats, acts, or stands in a card. */
const NO_CARD =
  "a, button, input, select, textarea, label, .field, .select, .tabs, .bar, .toast-stack, .thumb, .captcha, svg";
/** Where words on a card have their place. */
const PLACED =
  ".head, .msg > .msg-face, h1, h2, h3, .title, strong, label, a, button, .field, .select, .toast-stack, .sr, .nojs, [role=status]";
/** The least a card is wide and high. */
const CARD_W = 160;
const CARD_H = 48;
/** What the bar takes at the top, and as much at the foot, with the room to spare that keeps a hair's breadth from red. */
const BARS = 136;
/** How far the cards' middle may stand from the window's. */
const OFF = 16;
/** Under this width a page's card stands at the foot. */
const FOOT_W = 640;
/** From this height a phone keeps the sides' room at the foot too; a card is at most this wide. */
const FOOT_H = 540;
const CARD_MOST = 400;
const FOOT_LEAST = 16;
const FOOT_MOST = 32;
/** A line of small print ends a little under its letters: by less than this the foot is the same. */
export const PRINT_HAIR = 5;
/** Under this height controls may be smaller, each step on its own. */
const ROOMY = 700;
const SAME = 1;
const MUTE_MS = 1500;
const NO_FILL = /^(?:transparent|rgba\(.*, 0\))$/;

/** @typedef {{left: number, top: number, right: number, bottom: number, width: number, height: number}} Box */
/** @typedef {{height: number, top: number, way: string, whole?: number}} Stand how a page of cards stands in one window; `whole`: with the lines on the ground */

export const styled = (/** @type {Element} */ el) =>
  /** @type {CSSStyleDeclaration} */ (el.ownerDocument.defaultView?.getComputedStyle(el));

/** The box of an element a person can see, or null. */
export function seen(/** @type {Element} */ el) {
  if (el.closest("[inert]") || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return null;
  const r = el.getBoundingClientRect();
  return r.width > 1 && r.height > 1 ? r : null;
}

const named = (/** @type {Element} */ el) =>
  `${el.localName}${el.id ? `#${el.id}` : ""} "${(el.getAttribute("aria-label") ?? el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 24)}"`;

const words = (/** @type {Element} */ el) =>
  [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && /\p{L}/u.test(n.nodeValue ?? ""));

/** What a card is made of, or "": it draws no surface. */
function material(/** @type {Element} */ el) {
  const style = styled(el);
  if (NO_FILL.test(style.backgroundColor)) return "";
  return `${style.backgroundColor}${style.backdropFilter && style.backdropFilter !== "none" ? " glass" : ""}`;
}

/** The outermost cards on the page's ground. */
export function cards(/** @type {ParentNode} */ scope) {
  const all = [...scope.querySelectorAll("*")].filter((el) => {
    if (el.closest(NO_CARD) || !material(el)) return false;
    const r = seen(el);
    return r && r.width >= CARD_W && r.height >= CARD_H && Number.parseFloat(styled(el).borderTopLeftRadius) > 0;
  });
  return all.filter((el) => !all.some((o) => o !== el && o.contains(el)));
}

/** Whether an element is seen on a card: what a card holds in the page's order may stand under it on the ground. */
export function within(/** @type {Element} */ el, /** @type {Element} */ card) {
  const r = seen(el);
  const c = card.getBoundingClientRect();
  const y = r ? r.top + r.height / 2 : 0;
  return Boolean(r && card.contains(el) && y > c.top && y < c.bottom);
}

/** What a page of cards lacks of the frame each of them has. */
function offFrame(/** @type {Document | Element} */ doc, /** @type {Element[]} */ found, roomy = true) {
  const wrong = [];
  const bar = doc.querySelector(".bar");
  if (bar) {
    const at = [...bar.querySelectorAll("a, button")].flatMap((el) => seen(el) ?? []);
    // In a low window both may stand at one side. A message may have nothing to go back to.
    if (at.length < (doc.querySelector("main.msg") ? 1 : 2)) wrong.push("the bar has not both Back and Help");
    const help = doc.querySelector(".bar > #help")?.getBoundingClientRect();
    const off = help?.width ? bar.getBoundingClientRect().right - help.right : 0;
    if (roomy && off > CLEAR) wrong.push(`Help ends ${Math.round(off)} px before the bar's end`);
  }
  // Small print is links and little else.
  for (const el of doc.querySelectorAll(`${PAGE} p`)) {
    const links = [...el.querySelectorAll("a")].filter(seen);
    if (links.length < 2 || !seen(el)) continue;
    if (found.some((card) => within(el, card))) wrong.push(`${named(el)} stands on a card, not on the ground`);
    const own = [...el.childNodes].map((n) => (n.nodeType === Node.TEXT_NODE ? (n.nodeValue ?? "") : "")).join("");
    if (own.replace(/[\s,]/g, "") === "" && own.includes(",")) wrong.push(`${named(el)} has commas between its links`);
    const ink = links.map((a) => styled(a).color).find(vivid);
    if (ink) wrong.push(`${named(el)} has links in ${ink}`);
  }
  return wrong;
}

/** Whether a color is far from gray. */
function vivid(/** @type {string} */ color) {
  const [r = 0, g = 0, b = 0] = (color.match(/[\d.]+/g) ?? []).map(Number);
  // `oklch(l c h)` tells it itself.
  if (color.startsWith("oklch")) return g > 0.08;
  return Math.max(r, g, b) - Math.min(r, g, b) > 60;
}

/** The dark button that is not the last of its row. */
function offLead(/** @type {Element} */ dark) {
  const r = seen(dark);
  if (!r) return "";
  const after = [...(dark.parentElement?.children ?? [])].find((el) => {
    const b = el !== dark && el.matches(".btn") && seen(el);
    return b && Math.min(r.bottom, b.bottom) - Math.max(r.top, b.top) > r.height / 2 && b.left > r.left;
  });
  if (after) return `${named(dark)} stands before ${named(after)}`;
  const level = (/** @type {Element} */ el) => {
    const b = seen(el);
    return b && Math.min(r.bottom, b.bottom) - Math.max(r.top, b.top) > r.height / 2 ? b : null;
  };
  const form = dark.closest("form, .plate") ?? dark.parentElement;
  const field = [...(form?.querySelectorAll(".field") ?? [])].map(level).find((b) => b && b.right <= r.left);
  const between =
    field &&
    [...(form?.querySelectorAll(".btn") ?? [])].find((el) => {
      const b = el !== dark && level(el);
      return b && b.left >= field.right && b.right <= r.left;
    });
  return between ? `${named(between)} stands between the field and ${named(dark)}` : "";
}

/**
 * Every rule for one settled page of cards; nothing on another page. @param {Window} win
 * @returns {{fails: Record<string, string[]>, stand: Stand | null}}
 */
export function measureCards(win) {
  const doc = win.document;
  /** @type {Record<string, string[]>} */
  const fails = {};
  const main = doc.querySelector(PAGE);
  if (!main || doc.querySelector("dialog:modal")) return { fails, stand: null };
  const add = (/** @type {string} */ rule, /** @type {string} */ what) => {
    fails[rule] ??= [];
    fails[rule].push(what);
  };
  const found = cards(doc.body);
  for (const what of offFrame(doc, found, win.innerHeight >= ROOMY)) add("frame", what);
  for (const what of judge(doc.body, found, win.innerHeight >= ROOMY)) add(what[0], what[1]);
  // A card that gives its place to a toast (core/toast-place.js) still stands there.
  const given = [...doc.querySelectorAll('.plate[data-toast="give"]')].filter((el) => !found.includes(el));
  const boxes = [...found, ...given].map((el) => el.getBoundingClientRect()).filter((r) => r.width);
  if (!boxes.length) return { fails, stand: null };
  const top = Math.min(...boxes.map((b) => b.top));
  const height = Math.max(...boxes.map((b) => b.bottom)) - top;
  // What stands in the window's middle, as Report from 480 wide, has no foot: the cards, or they and the small print together.
  const middle = [height, lowest(doc, boxes) - top].some((h) => Math.abs(top + h / 2 - win.innerHeight / 2) <= OFF);
  const low = !middle && !doc.body.matches(".is-ended") && offFoot(win.innerWidth, win.innerHeight, lowest(doc, boxes));
  if (low) add("foot", low);
  return { fails, stand: { top, height, whole: lowest(doc, boxes) - top, way: doc.body.dataset.fit ?? "" } };
}

/** The boxes of the small print that shows. @param {Document} doc */
export const prints = (doc) =>
  [...doc.querySelectorAll(`${PAGE} p`)].flatMap((el) => (el.querySelector("a") && seen(el)) || []);

/** Where the last card ends, or the small print under it. @param {Document} doc @param {{bottom: number}[]} boxes */
export const lowest = (doc, boxes) => Math.max(...[...boxes, ...prints(doc)].map((r) => r.bottom));

/** On an upright phone the cards stand as far from the foot as from the sides, 16 to 32 px. @param {number} w @param {number} h @param {number} bottom */
function offFoot(w, h, bottom) {
  const room = h - bottom;
  const want = Math.min(FOOT_MOST, Math.max(FOOT_LEAST, (w - CARD_MOST) / 2));
  // More than the window holds scrolls, and has no foot to stand at.
  if (w >= FOOT_W || h < FOOT_H || room < 0 || Math.abs(room - want) < PRINT_HAIR) return "";
  return `${Math.round(room)} px under the cards, not the ${Math.round(want)} at their sides`;
}

/**
 * A dead end with nothing to press: whoever lands there is lost. Help and Back do not count, they are on every page.
 * What goes on by itself, or is over, is named in looks.js KNOWN. @param {ParentNode} scope
 */
export function stuck(scope) {
  const end = [...scope.querySelectorAll(".msg")].find((el) => seen(el));
  if (!end) return "";
  const ways = [...scope.querySelectorAll("a[href], button, input")].filter(
    (el) => seen(el) && !el.closest(".skip, .bar, .ground, .print, .footer, .toast-stack"),
  );
  return ways.length ? "" : `${named(end)} has no way on`;
}

/** The least an icon's tile is wide. */
const TILE_LEAST = 40;
/** As far in as this words are clear of the edge, however far in their icon stands: a head in its card's middle. */
const CLEAR = 24;
/**
 * A card's icon tile with its title beside it is the shared head (css/head.css): one drawn apart misses each change to it.
 * @param {ParentNode} scope @returns {[string, string][]}
 */
export function heads(scope) {
  /** @type {[string, string][]} */
  const wrong = [];
  for (const card of cards(scope)) {
    if (card.closest("dialog")) continue;
    for (const title of card.querySelectorAll("h1, h2, h3, strong, .title")) {
      const t = within(title, card) && !title.closest(NO_CARD) && seen(title);
      const tile = [...(title.parentElement?.children ?? [])].find((el) => {
        const r = el.querySelector("svg") && !el.textContent?.trim() && !el.matches("a, button") && seen(el);
        return r && r.width >= TILE_LEAST && Math.abs(r.width - r.height) < r.width / 10 && material(el);
      });
      if (!t || !tile) continue;
      const box = tile.getBoundingClientRect();
      if (!tile.matches(".head > .thumb")) wrong.push(["head", `${named(title)} has an icon that is not the head's`]);
      else if (box.bottom <= t.top + SAME && !card.matches(".is-long"))
        wrong.push(["head", `${named(title)} stands under its icon`]);
      const words = title.ownerDocument.createRange();
      const right = Math.max(
        ...[...(title.parentElement?.children ?? [])]
          .filter((el) => el !== tile && seen(el))
          .map((el) => {
            words.selectNodeContents(el);
            // What an ellipsis takes is not there to come near the edge.
            const cut = el.ownerDocument.defaultView?.getComputedStyle(el).textOverflow === "ellipsis";
            const end = words.getBoundingClientRect().right;
            return cut ? Math.min(end, el.getBoundingClientRect().right) : end;
          }),
      );
      const c = card.getBoundingClientRect();
      if (c.right - right < Math.min(CLEAR, box.left - c.left) - SAME)
        wrong.push([
          "edge",
          `${named(title)} ends ${Math.round(c.right - right)} px before the edge, not ${Math.round(box.left - c.left)}`,
        ]);
    }
  }
  return wrong;
}

/** A card's head stands as far from the button under it as that button from the card's edge. */
function seam(/** @type {Element} */ card) {
  const head = [...card.querySelectorAll(".head")].find((el) => seen(el));
  const from = head && seen(head);
  if (!from) return "";
  const under = [...card.querySelectorAll(".btn, .field, .scan > *")]
    .flatMap((el) => (within(el, card) && seen(el)) || [])
    .filter((r) => r.top >= from.bottom - SAME)
    .sort((a, b) => a.top - b.top || a.left - b.left)[0];
  if (!under) return "";
  const [gap, edge] = [under.top - from.bottom, under.left - card.getBoundingClientRect().left];
  return Math.abs(gap - edge) > SAME
    ? `${Math.round(gap)} px under ${named(head)}, ${Math.round(edge)} at the edge`
    : "";
}

/** The rules that need no window. @returns {[string, string][]} */
function judge(/** @type {ParentNode} */ scope, /** @type {Element[]} */ found, /** @type {boolean} */ roomy) {
  /** @type {[string, string][]} */
  const wrong = [];
  for (const el of scope.querySelectorAll("[type=checkbox], [type=radio], select"))
    if (seen(el) && styled(el).appearance !== "none") wrong.push(["bare", `${named(el)} is the browser's own`]);
  const kinds = new Map(found.map((el) => [material(el), el]));
  // On the ground by a card a pill is glass, as Log In's switch is; the bar's own are white.
  for (const el of scope.querySelectorAll(".framed, .tabs"))
    if (
      seen(el) &&
      !el.matches(".glass, .glass *") &&
      !el.closest(".bar, dialog, .toast-stack") &&
      found.length &&
      !found.some((card) => within(el, card))
    )
      wrong.push(["mixed", `${named(el)} on the ground is not glass`]);
  if (kinds.size > 1) wrong.push(["mixed", [...kinds].map(([kind, el]) => `${named(el)} in ${kind}`).join(", ")]);
  for (const card of found) {
    const what = seam(card);
    if (what) wrong.push(["seam", what]);
    const red = [...card.querySelectorAll(".rose")].find(seen);
    const tile = [...card.querySelectorAll(".head > .thumb")].find(seen);
    if (red && tile && styled(red).backgroundColor === styled(tile).backgroundColor)
      wrong.push(["reds", `${named(red)} and the icon over it`]);
  }
  for (const card of found)
    for (const el of card.querySelectorAll("*"))
      if (words(el) && !el.closest(PLACED) && within(el, card)) wrong.push(["loose", `${named(el)} on ${named(card)}`]);
  const buttons = [...scope.querySelectorAll(".btn, .bar > .framed")].filter(seen);
  for (const el of buttons) {
    const what = el.matches(".primary") ? offLead(el) : "";
    if (what) wrong.push(["lead", what]);
  }
  // What stands alone on the cards is what people do next, so it is the dark one; what ends something is the red one.
  const acts = buttons.filter((el) => el.matches(".btn:not(.toast-stack *)") && found.some((card) => within(el, card)));
  if (acts[0] && !acts.some((el) => el.matches(".primary, .rose, .danger")))
    wrong.push(["lead", `none of the cards' buttons is dark: ${acts.map(named).join(", ")}`]);
  for (const el of roomy ? buttons : []) {
    // A toast's action is as high as its toast.
    if (el.closest(".toast-stack")) continue;
    const { height } = el.getBoundingClientRect();
    const want = Number.parseFloat(styled(el).getPropertyValue("--btn-h"));
    if (want && Math.abs(height - want) > SAME)
      wrong.push(["heights", `${named(el)} is ${Math.round(height)}, not ${want}`]);
  }
  return wrong;
}

/** Leaves a wrong address in the page's empty email field and says whether that goes unseen. @param {Window} win */
export async function mute(win) {
  const field = /** @type {HTMLInputElement | undefined} */ (
    [...win.document.querySelectorAll(`${PAGE} input[type=email]`)].find((el) => seen(el))
  );
  if (!field || field.value || field.disabled) return "";
  field.value = "ada@";
  const leave = () => {
    // The page's script comes with the first focus, and a window nobody is in gives none by itself.
    for (const type of ["focusin", "input", "change", "blur", "focusout"])
      field.dispatchEvent(new Event(type, { bubbles: type !== "blur" }));
  };
  leave();
  const until = Date.now() + MUTE_MS;
  while (Date.now() < until && field.getAttribute("aria-invalid") !== "true") {
    await new Promise((r) => setTimeout(r, 100));
    // What listens may load only once the page is used.
    leave();
  }
  return field.getAttribute("aria-invalid") === "true" ? "" : `${named(field)} takes "ada@" without a word`;
}

/**
 * One state's results across windows of one width, tallest first: which took a smaller way too early, which stand off the
 * middle. A phone's upright window may scroll, so it is judged for neither.
 * @param {{size: string, stand?: Stand | null, fails: Record<string, string[]>}[]} results
 */
export function roomLeft(results) {
  const all = results.flatMap((r) => {
    const at = parseSize(r.size);
    return r.stand && at && at.w >= 480 ? [{ r, ...at, stand: r.stand }] : [];
  });
  for (const a of all) {
    const free = a.h - a.stand.height;
    // The cards' own middle, or that of them and the lines under them: whichever is nearer.
    const [off = 0] = [a.stand.height, a.stand.whole ?? a.stand.height]
      .map((high) => a.stand.top + high / 2 - a.h / 2)
      .sort((x, y) => Math.abs(x) - Math.abs(y));
    // Narrow, what is filled in stands at the foot by the thumb (card.css).
    const atFoot = a.w < FOOT_W && off > 0;
    if (!atFoot && free >= BARS + 2 * OFF && Math.abs(off) > OFF + free * 0.1)
      a.r.fails.center = [
        `${Math.round(Math.abs(off))} px ${off < 0 ? "over" : "under"} the middle, ${Math.round(free)} free`,
      ];
    const better = all.find(
      (b) =>
        b.w === a.w &&
        b.h > a.h &&
        b.stand.height > a.stand.height + 8 &&
        (b.stand.whole ?? b.stand.height) + BARS <= a.h,
    );
    if (better)
      a.r.fails.early = [
        `${Math.round(a.stand.height)} high, but the ${Math.round(better.stand.height)} of ${better.r.size} fits too`,
      ];
  }
}

/** The planted cases: the names of those not judged as they should be. */
export function plantedCards() {
  const holder = document.createElement("div");
  holder.style.cssText = "position:fixed;top:0;left:0;width:400px;font:13px/16px sans-serif;--btn-h:48px";
  document.body.append(holder);
  /** @param {string} tag @param {string} css @param {(Node | string)[]} kids */
  const make = (tag, css, ...kids) => {
    const [name = "div", ...classes] = tag.split(".");
    const el = document.createElement(name);
    el.style.cssText = css;
    el.className = classes.join(" ");
    el.append(...kids);
    return el;
  };
  /** Which rules find a fault. @param {boolean} roomy @param {Node[]} kids */
  const found = (roomy, ...kids) => {
    holder.replaceChildren(...kids);
    const all = cards(holder);
    const rules = judge(holder, all, roomy).map(([rule]) => rule);
    return new Set([...rules, ...(offFrame(holder, all).length ? ["frame"] : [])]);
  };
  const got = (/** @type {Node[]} */ ...kids) => found(true, ...kids);
  const card = (/** @type {string} */ fill, /** @type {Node[]} */ ...kids) => {
    const el = make("section", "border-radius:20px;padding:12px;min-height:60px", ...kids);
    el.style.background = fill;
    return el;
  };
  const button = (kind = "primary", height = 48) => {
    const el = make(`button.btn.${kind}`, "display:inline-block;width:90px;flex:none", "Go");
    el.style.height = `${height}px`;
    return el;
  };
  const tick = (/** @type {string} */ css) => {
    const el = /** @type {HTMLInputElement} */ (make("input", css));
    el.type = "checkbox";
    return el;
  };
  const print = (/** @type {string} */ between, color = "rgb(90,90,95)") => {
    const link = (/** @type {string} */ name) => {
      const el = /** @type {HTMLAnchorElement} */ (make("a", "", name));
      el.href = "#";
      el.style.color = color;
      return el;
    };
    return make("main.auth-card", "all:unset", make("p", "", link("Terms"), between, link("Privacy")));
  };
  const barred = (/** @type {string} */ margin) => {
    const help = make("button", `margin:${margin}`, "Help");
    help.id = "help";
    return make("div.bar", "display:flex;padding:0 8px", make("button", "margin:0", "Back"), help);
  };
  const field = () => make("input.field", "width:120px;height:48px;box-sizing:border-box");
  const row = (/** @type {Node[]} */ ...kids) => make("form", "display:flex", ...kids);
  const stands = (/** @type {number} */ small, /** @type {number} */ top, ground = 0) => {
    /** @type {{size: string, stand: Stand, fails: Record<string, string[]>}[]} */
    const all = [
      { size: "700x900", stand: { height: 300, top: 300, whole: 300 + ground, way: "" }, fails: {} },
      { size: "700x500", stand: { height: small, top, whole: small + ground, way: "row" }, fails: {} },
    ];
    roomLeft(all);
    return Object.keys(all[1]?.fails ?? {}).join();
  };
  const white = "rgb(255,255,255)";
  const headed = (/** @type {number} */ gap) =>
    card(white, make("div.head", `height:40px;margin-bottom:${gap}px`, "Sent"), row(button()));
  const redded = (/** @type {string} */ tile) =>
    card(
      white,
      make("div.head", "", make("span.thumb", `display:block;width:56px;height:56px;background:${tile}`)),
      make("button.btn.rose", "background:rgb(248,215,211)", "End"),
    );
  const ended = (/** @type {Node[]} */ ...ways) => make("div.msg", "", make("div.msg-face", "", "It ended"), ...ways);
  const shown = (/** @type {Node} */ end) => {
    // The link to the content is on every page, unseen.
    const skip = /** @type {HTMLAnchorElement} */ (make("a.skip", "", "Skip"));
    skip.href = "#";
    holder.replaceChildren(skip, end);
    return stuck(holder);
  };
  const topped = (/** @type {string} */ box, /** @type {string} */ tile, /** @type {string} */ css, text = "Sent") => {
    const mark = make(tile, "width:56px;height:56px;background:rgb(250,230,210)");
    mark.append(document.createElementNS("http://www.w3.org/2000/svg", "svg"));
    holder.replaceChildren(card(white, make(box, css, mark, make("strong", "white-space:nowrap", text))));
    return heads(holder)
      .map(([rule]) => rule)
      .join();
  };
  const wrong = [
    ["the shared head", topped("div.head", "span.thumb", "display:flex") === ""],
    ["a head drawn apart", topped("div.msg-face", "span.msg-tile", "display:flex") === "head"],
    ["an icon over its title", topped("div.head", "span.thumb", "display:grid") === "head"],
    ["words at the card's edge", topped("div.head", "span.thumb", "display:flex", "Sent ".repeat(11)) === "edge"],
    ["a browser's own tick", got(tick("appearance:auto")).has("bare")],
    ["a tick of the page's", !got(tick("appearance:none;width:9px;height:9px")).has("bare")],
    ["a glass card beside a white one", got(card(white), card("rgba(255,255,255,.5)")).has("mixed")],
    ["a solid pill under a card", got(card(white), make("a.framed", "", "Demo")).has("mixed")],
    ["a glass pill under a card", !got(card(white), make("a.framed.glass", "", "Demo")).has("mixed")],
    ["two white cards", !got(card(white), card(white)).has("mixed")],
    ["a red icon with a red button", got(redded("rgb(248,215,211)")).has("reds")],
    ["an amber icon with a red button", !got(redded("rgb(246,231,178)")).has("reds")],
    ["loose words on a card", got(card(white, make("p", "", "Sent to you"))).has("loose")],
    [
      "words a card holds that stand under it",
      !got(card(white, make("p", "position:absolute;top:200px", "Sent to you"))).has("loose"),
    ],
    ["words in a head", !got(card(white, make("div.head", "", make("p", "", "Sent to you")))).has("loose")],
    ["the dark button first in its row", got(row(button(), button("secondary"))).has("lead")],
    ["the dark button last in its row", !got(row(button("secondary"), button())).has("lead")],
    ["a button between field and dark one", got(row(field(), button("secondary"), button())).has("lead")],
    ["the field beside its dark button", !got(row(button("secondary"), field(), button())).has("lead")],
    ["a light button alone on the cards", got(card(white, button("secondary"))).has("lead")],
    ["a light button beside a dark one", !got(card(white, row(button("secondary"), button()))).has("lead")],
    ["a head too close to its button", got(headed(8)).has("seam")],
    ["a head as far from its button as the edge", !got(headed(12)).has("seam")],
    ["a dead end with no way on", shown(ended()) !== ""],
    ["a dead end with a button", shown(ended(button())) === ""],
    ["a phone's foot closer than its sides", offFoot(390, 745, 735) !== ""],
    ["a phone's foot as its sides", offFoot(390, 745, 729) === "" && offFoot(500, 700, 668) === ""],
    ["a button of another height", got(button("primary", 48), button("secondary", 56)).has("heights")],
    ["another height in a low window", !found(false, button("primary", 48), button("secondary", 40)).has("heights")],
    ["Help beside Back", got(barred("0")).has("frame")],
    ["Help at the other side", !got(barred("0 0 0 auto")).has("frame")],
    ["commas between small links", got(print(", ")).has("frame")],
    ["small links in the accent", got(print(" · ", "rgb(230,110,20)")).has("frame")],
    ["small links as they should be", !got(print(" · ")).has("frame")],
    ["a card that gives way too early", stands(200, 150) === "early"],
    ["a card off the middle", stands(300, 40) === "center"],
    ["a card that stands well", stands(300, 100) === ""],
    ["a card and the lines under it in the middle", stands(200, 80, 140) === "" && stands(200, 80).includes("center")],
    [
      "a dead end's words",
      !got(card(white, make("div.msg", "", make("div.msg-face", "", make("p", "", "Ask"))))).has("loose"),
    ],
  ].flatMap(([name, right]) => (right ? [] : [String(name)]));
  holder.remove();
  return wrong;
}
