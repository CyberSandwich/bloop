// What the sweep asks of a page of lists (the Library, Settings, Admin), each rule from a remark that came back:
//   size    a button in a row is small (`.btn.slim`): a card's 48 px one makes the row a form
//   hollow  a card is as high as its rows, and as wide as its section
//   titled  a list's name stands over its card, never in it
//   stays   on a phone the top row scrolls away with the list; the bar at the foot is what stays
//   toast   a toast stands over the bar at the foot, never on it

import { seen } from "./rules-card.js";

/** The highest button that still reads as part of its row, in px. */
const ROW_BTN = 40;
/** Room a card may have beyond that on its other side, in px. */
const SPARE = 12;
const PHONE_W = 720;
/** How far down the top row reaches, in px. */
const TOP = 96;
const LIST = ".card:has(> .row), .card:has(> * > .row)";

const named = (/** @type {Element} */ el) =>
  (el.getAttribute("aria-label") || el.textContent || el.localName).trim().replace(/\s+/g, " ").slice(0, 32);

/** The faults of the lists under `scope`. @param {ParentNode} scope @returns {[string, string][]} */
function lists(scope) {
  /** @type {[string, string][]} */
  const wrong = [];
  for (const card of scope.querySelectorAll(LIST)) {
    const box = card.closest("[inert]") ? null : seen(card);
    if (!box) continue;
    for (const button of card.querySelectorAll(".row .btn")) {
      const high = seen(button)?.height ?? 0;
      if (high > ROW_BTN) wrong.push(["size", `${named(button)} is ${Math.round(high)} high in a row`]);
    }
    for (const title of card.querySelectorAll("h1, h2, h3"))
      if (!title.closest(".row") && seen(title)) wrong.push(["titled", `${named(title)} stands in its card`]);
    const kids = [...card.children].flatMap((el) => seen(el) ?? []);
    const over = Math.min(...kids.map((r) => r.top)) - box.top;
    const under = box.bottom - Math.max(...kids.map((r) => r.bottom));
    if (under - over > SPARE) wrong.push(["hollow", `${Math.round(under)} empty under ${named(card)}`]);
    const room = card.parentElement?.getBoundingClientRect().width ?? 0;
    const beside = room - box.width;
    if (box.width < room * 0.8 && getComputedStyle(card.parentElement ?? card).display === "block")
      wrong.push(["hollow", `${Math.round(beside)} empty beside ${named(card)}`]);
  }
  return wrong;
}

/** Each toast that stands on the bar at the foot. @param {ParentNode} scope */
function onBar(scope) {
  const bars = [...scope.querySelectorAll(".fm-dock")].flatMap((el) => seen(el) ?? []);
  return [...scope.querySelectorAll(".toast-stack .toast:not(.out)")].filter((toast) => {
    const t = seen(toast);
    return t && bars.some((b) => t.bottom > b.top + 1 && t.top < b.bottom && t.right > b.left && t.left < b.right);
  });
}

/** What of the top row still stands there once the list is scrolled. @param {Document} doc @param {number} width */
function staying(doc, width) {
  // The chooser's list scrolls in its own box, the Library's with the page.
  const own = doc.querySelector(".fm-app");
  const root =
    own && own.scrollHeight > own.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(own).overflowY)
      ? own
      : doc.scrollingElement;
  const dock = [...doc.querySelectorAll(".fm-dock")].find(seen);
  if (!root || !dock || width >= PHONE_W || doc.querySelector("dialog:modal, :popover-open")) return [];
  const was = root.scrollTop;
  const top = [...root.querySelectorAll("a, button")].filter((el) => {
    const r = dock.contains(el) || el.closest(".toast-stack") ? null : seen(el);
    return r && r.top >= 0 && r.bottom < TOP;
  });
  const at = top.map((el) => el.getBoundingClientRect().top);
  root.scrollTo({ top: was + 200, behavior: "instant" });
  const moved = root.scrollTop - was;
  const left = moved < 100 ? [] : top.filter((el, i) => Math.abs(el.getBoundingClientRect().top - (at[i] ?? 0)) < 1);
  root.scrollTo({ top: was, behavior: "instant" });
  return left;
}

/** Every rule for one settled page. @param {Window} win @returns {[string, string][]} */
export function measureLists(win) {
  const doc = win.document;
  return [
    ...lists(doc.body),
    .../** @type {[string, string][]} */ (onBar(doc.body).map((el) => ["toast", `${named(el)} stands on the bar`])),
    .../** @type {[string, string][]} */ (
      staying(doc, win.innerWidth).map((el) => ["stays", `${named(el)} stays when the list is scrolled`])
    ),
  ];
}

/** The planted cases: the names of those not judged as they should be. */
export function plantedLists() {
  const holder = document.createElement("div");
  holder.style.cssText = "position:fixed;top:0;left:0;width:400px;font:13px/16px sans-serif";
  document.body.append(holder);
  /** @param {string} tag @param {string} css @param {(Node | string)[]} kids */
  const make = (tag, css, ...kids) => {
    const [name = "div", ...classes] = tag.split(".");
    const el = document.createElement(name);
    el.style.cssText = `all:unset;display:block;${css}`;
    el.className = classes.join(" ");
    el.append(...kids);
    return el;
  };
  const put = (/** @type {Node[]} */ ...kids) => {
    holder.replaceChildren(...kids);
    return [...lists(holder).map(([rule]) => rule), ...onBar(holder).map(() => "toast")].join();
  };
  const card = (/** @type {string} */ css, /** @type {Node[]} */ ...kids) =>
    make("div.card", `padding:8px;box-sizing:border-box;${css}`, ...kids);
  const row = (high = 34) => make("div.row", "height:52px", make("button.btn", `height:${high}px`, "Go"));
  const toast = (/** @type {number} */ top) => [
    make("div.fm-dock", "position:absolute;top:100px;height:48px;width:200px", "a"),
    make("div.toast-stack", "", make("div.toast", `position:absolute;top:${top}px;height:40px;width:90px`, "b")),
  ];
  const wrong = [
    ["a list as it should be", put(card("", row(), row())) === ""],
    ["a card's button in a row", put(card("", row(48))) === "size"],
    ["a name in its card", put(card("", make("h2", "", "Devices"), row())) === "titled"],
    ["a card higher than its rows", put(card("height:200px", row())) === "hollow"],
    ["a card narrower than its section", put(card("width:200px", row())) === "hollow"],
    ["a toast on the bar", put(...toast(80)) === "toast"],
    ["a toast over the bar", put(...toast(50)) === ""],
  ].flatMap(([name, right]) => (right ? [] : [String(name)]));
  holder.remove();
  return wrong;
}
