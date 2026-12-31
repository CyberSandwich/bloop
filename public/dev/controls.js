// A state in a frame of its own, its buttons, and a press as a hand gives it: what drag.js and smooth.js share. And `dead`: a
// button after whose press nothing at all changes. What only the server answers may look dead in the gallery: say so then.
import { PATHS } from "./fixtures.js";

/** How long a press may take to show. */
const SHOWS_MS = 700;
/** What every press leaves behind, whatever the button does (base.css). */
const MARKS = /\bpressed\b/;

export const sleep = (/** @type {number} */ ms) => new Promise((done) => setTimeout(done, ms));

/** @param {Element} el */
export const named = (el) =>
  el.getAttribute("aria-label") || el.textContent?.trim().slice(0, 24) || el.id || el.tagName.toLowerCase();

/**
 * One state in a frame, once it is drawn. Its `load` is not waited for: a film or a player may hold that back for good.
 * @param {typeof import("./fixtures.js").STATES[number]} state @param {{w: number, h: number}} size
 * @param {Element} into @param {{more?: string, first?: (win: any) => void}} [o] `first`: before the page's own scripts
 */
export async function framed(state, { w, h }, into, { more = "", first } = {}) {
  const frame = Object.assign(document.createElement("iframe"), { title: state.id });
  frame.style.cssText = `width:${w}px;height:${h}px`;
  frame.src = `${PATHS[state.surface]}?state=${state.id}${state.search ? `&${state.search}` : ""}${more}`;
  into.append(frame);
  const here = () => frame.contentWindow?.location.href !== "about:blank" && frame.contentDocument;
  while (!here()) await sleep(1);
  first?.(frame.contentWindow);
  for (let i = 0; i < 100 && !buttons(/** @type {Document} */ (here())).length; i++) await sleep(50);
  await sleep(1000);
  return frame;
}

/** What a person can press now, each name once. @param {Document} doc @param {string} [what] */
export function buttons(doc, what = "button") {
  const scope = doc.querySelector("dialog:modal") ?? doc;
  const all = [...scope.querySelectorAll(what)].filter(
    (el) =>
      !el.matches(":disabled, [aria-disabled=true]") &&
      !el.closest("[inert]") &&
      el.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
  );
  return [...new Map(all.map((el) => [named(el), el])).values()];
}

/** A press as the mouse gives it: a page may tell the `nth` of quick ones by its count. @param {Element} el */
export function tap(el, nth = 1) {
  const Mouse = /** @type {any} */ (el.ownerDocument.defaultView).MouseEvent;
  for (const type of ["mousedown", "mouseup", "click"])
    el.dispatchEvent(new Mouse(type, { bubbles: true, cancelable: true, composed: true, detail: nth }));
}

/** The places of a page that change within SHOWS_MS, those that change by themselves (`but`) left out. @param {any} win @param {Set<Node>} [but] */
async function changes(win, but = new Set()) {
  /** @type {Set<Node>} */
  const at = new Set();
  const watch = new win.MutationObserver((/** @type {MutationRecord[]} */ records) => {
    for (const r of records) {
      const now = r.attributeName === "class" ? /** @type {Element} */ (r.target).getAttribute("class") : r.oldValue;
      if (MARKS.test(r.oldValue ?? "") === MARKS.test(now ?? "") && !but.has(r.target)) at.add(r.target);
    }
  });
  watch.observe(win.document, { subtree: true, childList: true, characterData: true, attributeOldValue: true });
  await sleep(SHOWS_MS);
  watch.disconnect();
  return at;
}

/** A button of ours on the page. @param {Window} win @param {string} name @param {() => void} [act] */
function plant(win, name, act = () => {}) {
  const el = Object.assign(win.document.createElement("button"), { textContent: name });
  el.style.cssText = "position:fixed;left:0;top:0";
  el.addEventListener("click", act);
  (win.document.querySelector("dialog:modal") ?? win.document.body).append(el);
  return el;
}

/** Whether a press on the button of that name changes nothing but what a press anywhere does. @param {Window} win @param {string} name */
export async function dead(win, name) {
  const el = buttons(win.document).find((b) => named(b) === name);
  if (!el) return false;
  const none = plant(win, "planted");
  const always = changes(win);
  tap(none);
  const but = await always;
  const seen = changes(win, but);
  tap(el);
  const still = !(await seen).size;
  none.remove();
  return still;
}

/** Planted: a button that does nothing, and one that acts. @param {Window} win */
export async function plantedPresses(win) {
  const idle = plant(win, "planted idle");
  const acts = plant(win, "planted acts", () => acts.toggleAttribute("data-on"));
  const wrong = [(await dead(win, "planted idle")) ? "" : "idle", (await dead(win, "planted acts")) ? "acts" : ""];
  idle.remove();
  acts.remove();
  return wrong.join("") ? `a planted button was misjudged: ${wrong.join(" ")}` : "";
}
