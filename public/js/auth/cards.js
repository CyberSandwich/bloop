// The parts of the account page and the admin tabs: a white card with a heading, its row, a text action, the status chip, what
// did not load, and the one way either page draws again (design.md "Account, admin, report"). Needs /css/account.css on the page.

import { COPY } from "../core/copy-auth.js";
import { styled } from "../core/sheet.js";
import { byId, el, within } from "../core/ui.js";

/** @param {string} id @param {string} title @param {Node[]} kids @param {Node} [act] an action at the heading's end */
export function card(id, title, kids, act) {
  const head = el("h2", { id }, [title]);
  return el("section", { class: "card", "aria-labelledby": id }, [
    act ? el("div", { class: "card-head" }, [head, act]) : head,
    ...kids,
  ]);
}

/** What a card says where it has no row. @param {string} text */
export const note = (text) => el("p", { class: "small" }, [text]);

/** @typedef {{feature: string, key: string}} Place a control, by its feature and the key of the row it stands in */

/** The text action whose work is running: where the focus belongs once the list is drawn again. @type {(Place & {button: HTMLElement}) | null} */
let pressed = null;
const keyOf = (/** @type {Element} */ e) => e.closest(".row")?.getAttribute("data-key") ?? "";
const placeOf = (/** @type {HTMLElement} */ e) => ({ feature: e.dataset.feature ?? "", key: keyOf(e) });

/** Nothing holds the focus: a dialog that has just closed keeps it on its own field until it leaves the page. */
const loose = () => document.activeElement === document.body || !!document.activeElement?.closest("dialog:not([open])");

/**
 * Runs a button's work: it is disabled meanwhile, so one tap is one change, and the focus that takes comes back. The work ends
 * when all it opened has closed and drawn: until then a redraw knows the button's place.
 * @param {HTMLButtonElement} button @param {() => Promise<unknown>} run @param {boolean} had whether it had the focus
 */
export async function working(button, run, had) {
  const place = { ...placeOf(button), button };
  pressed = place;
  button.disabled = true;
  try {
    await run();
  } finally {
    button.disabled = false;
    if (pressed === place) pressed = null;
    if (had && button.isConnected && loose()) button.focus();
  }
}

/** A text action. @param {string} label @param {string} feature @param {() => Promise<unknown>} run @param {string} [kind] */
export function action(label, feature, run, kind = "secondary text") {
  const button = el("button", { class: `btn ${kind}`, type: "button", "data-feature": feature }, [label]);
  button.addEventListener("click", () => working(button, run, document.activeElement === button));
  return button;
}

/** @param {string} text @param {"mint" | "rose" | ""} [tone] none is amber */
export const chip = (text, tone = "") => el("span", { class: `chip ${tone}`.trim() }, [text]);

/** Longer than this, a second line takes a phone's whole width and the actions stand under it. */
const LONG_LINE = 48;
/**
 * A row: its name over a line that may start with chips, then what acts on it. Nothing is cut: every line wraps.
 * @param {object} o
 * @param {string} o.name @param {string} [o.line] @param {(HTMLElement | null | false)[]} [o.chips]
 * @param {string} [o.detail] a paragraph of the row's own, under both
 * @param {string} [o.key] what the row is, so a redraw finds it again
 * @param {(Node | null | false)[]} [o.end]
 */
export function row({ name, line = "", chips = [], detail = "", key = name, end = [] }) {
  const [marks, acts] = [chips.filter((c) => !!c), end.filter((e) => !!e)];
  // Read alone, "Remove" says whose.
  for (const act of acts)
    if (act instanceof HTMLElement && act.matches(".btn"))
      act.setAttribute("aria-label", `${act.textContent}, ${name}`);
  return el("div", { class: `row${detail || line.length > LONG_LINE ? " is-long" : ""}`, "data-key": key }, [
    el("div", { class: "row-text" }, [
      el("span", { class: "row-name" }, [name]),
      ...(line || marks.length ? [el("span", { class: "small" }, [...marks, line])] : []),
      ...(detail ? [el("p", { class: "row-detail" }, [detail])] : []),
    ]),
    ...acts,
  ]);
}

/**
 * Draws a host again and keeps the place: the focus goes to the control it was on (or whose work this ends), found by its row
 * and its feature; where that is gone, to its row, else to the page's title. Never to the same button of another row. A
 * control that still stands in another host is not this one's to place.
 * @param {HTMLElement} host @param {Node[]} kids
 */
export function redraw(host, kids) {
  const at = document.activeElement;
  const own = pressed?.button.isConnected && !host.contains(pressed.button) ? null : pressed;
  const place = at instanceof HTMLElement && host.contains(at) ? placeOf(at) : own;
  host.replaceChildren(...kids);
  if (!place || !loose()) return;
  const mine = [...host.querySelectorAll("[data-feature]")].filter((e) => keyOf(e) === place.key);
  const same = mine.find((e) => e.getAttribute("data-feature") === place.feature);
  const next = same ?? (place.key ? mine[0] : undefined) ?? byId("title");
  /** @type {HTMLElement} */ (next).focus({ preventScroll: true });
}

const PART_WAIT_MS = 2000;

/**
 * A read that failed. Over cards that stand, a toast; else the message part (core/message.js) with Try Again, in plain words
 * where the part can't be loaded either.
 * @param {HTMLElement} host @param {{ok: boolean, error?: string, away?: boolean}} res @param {() => Promise<unknown>} again
 * @param {string} thing what it was, in Title Case @param {[string, string]} [proof] what a proof that was not enough says, on a page that asks for one to read
 */
export async function fault(host, res, again, thing, proof) {
  const own = res.error === "reauth_required" && !res.away ? proof : undefined;
  /** @type {[string, string]} */
  const words = own ?? [`${thing} Didn't Load`, COPY.tryLine];
  if (host.querySelector(".card:not(.msg)")) return (await import("./notify.js")).failed(res, words);
  const part = await within(
    Promise.all([import("../core/message.js"), styled("/css/message.css"), import("../core/message-icons.js")]),
    PART_WAIT_MS,
  );
  const [title, line] = words;
  const box = el("section", { class: "card" }, [
    el("div", { class: "msg-face", role: "alert" }, [
      el("h2", { class: "title" }, [title]),
      // The button says "Try Again" by itself.
      ...(own ? [el("p", { class: "body" }, [line])] : []),
    ]),
    el("div", { class: "actions" }, [action(COPY.tryAgain, "load-again", again, "primary")]),
  ]);
  part?.[0].message(box, own ? ["triangle-alert", "warning"] : ["cloud-off", "error"]);
  redraw(host, [box]);
}
