// The parts of the account page and the admin tabs: a white card with a heading, its row, a text action, the status chip, what
// did not load, and the one way either page draws again (design.md "Account, admin, report"). Needs /css/account.css on the page.

import { COPY } from "../core/copy-auth.js";
import { stubRow } from "../core/file-rows.js";
import { ICONS } from "../core/icons.js";
import { messagePart } from "../core/message-part.js";
import { styled } from "../core/sheet.js";
import { byId, el, icon } from "../core/ui.js";

/**
 * A white card under its heading; without a title it is its section's one card, which the section names.
 * @param {string} id @param {string} title @param {Node[]} kids @param {Node} [act] an action at the heading's end
 */
export function card(id, title, kids, act) {
  const body = el("div", { class: "card" }, kids);
  if (!title) return body;
  return el("section", { class: "group", "aria-labelledby": id }, [
    el("div", { class: "card-head" }, [el("h2", { id }, [title]), ...(act ? [act] : [])]),
    body,
  ]);
}

/** A list's last row, which acts on the list itself: it adds to it as the Library's Add Files does, or clears it. @param {string} label @param {string} feature @param {() => Promise<unknown>} run @param {import("../types.js").IconPart[]} [mark] */
export function listRow(label, feature, run, mark = ICONS.plus ?? []) {
  const attrs = { type: "button", "data-feature": feature, "data-key": feature };
  const button = /** @type {HTMLButtonElement} */ (stubRow({ tag: "button", attrs, glyph: icon(mark), label }));
  button.addEventListener("click", () => working(button, run, document.activeElement === button));
  return button;
}

/** How much of a limit is used, at a row's end: the Library's meter and the figure. @param {number} share */
export function gauge(share) {
  const used = el("span", { class: "fm-used" });
  used.style.setProperty("--w", String(Math.min(1, share)));
  return el("span", { class: `gauge${share >= 0.7 ? " is-near" : ""}` }, [
    el("span", { class: "fm-meter" }, [used]),
    el("span", { class: "row-end" }, [`${Math.round(share * 100)}%`]),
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
export function action(label, feature, run, kind = "slim soft") {
  const button = el("button", { class: `btn ${kind}`, type: "button", "data-feature": feature }, [label]);
  button.addEventListener("click", () => working(button, run, document.activeElement === button));
  return button;
}

/** @typedef {{label: string, feature: string, icon: string, danger?: boolean, run: () => Promise<unknown>}} Act what a row's menu offers; `icon`: its name in the Library's icons */

/**
 * A row's ⋯: a menu beside it, on a phone a sheet, as a file's in the Library. An item's work is this button's, so the focus
 * comes back here. Null where nothing is left to offer.
 * @param {string} words what the button is called @param {string} name the row's @param {(Act | "-" | false)[]} acts @param {string} [feature]
 */
export function more(words, name, acts, feature = "row-more") {
  const items = acts.filter((a) => a !== false);
  if (!items.some((a) => a !== "-")) return null;
  const label = `${words}, ${name}`;
  const button = el(
    "button",
    {
      class: "row-act",
      type: "button",
      "data-feature": feature,
      "aria-haspopup": "menu",
      "aria-label": label,
      title: words,
    },
    [icon(ICONS.ellipsis)],
  );
  /** @param {{x: number, y: number}} [from] where a press on the row asked for it */
  const open = async (from) => {
    const [{ openFileMenu }, { layoutFor }, { PAGE }, { CHROME_ICONS }, { MENU_ICONS }] = await Promise.all([
      import("../core/menu-sheet.js"),
      import("../core/placement.js"),
      import("../core/copy-page.js"),
      import("../library/chrome-icons.js"),
      import("../library/menu-icons.js"),
      ...["library-motion", "library-tokens", "library-menus"].map((sheet) => styled(`/css/${sheet}.css`)),
    ]);
    /** @type {Record<string, import("../types.js").IconPart[]>} */
    const icons = { ...ICONS, ...CHROME_ICONS, ...MENU_ICONS };
    const at = button.getBoundingClientRect();
    openFileMenu(layoutFor(innerWidth) === "phone", {
      opener: button,
      label: name,
      titled: true,
      done: PAGE.done,
      at: from ?? { x: at.left, y: at.bottom + 4 },
      items: items.map((a) =>
        a === "-" ? a : { ...a, icon: icons[a.icon] ?? [], run: () => void working(button, a.run, true) },
      ),
    });
  };
  button.addEventListener("click", () => open());
  button.addEventListener("rowmenu", (e) => open(/** @type {CustomEvent} */ (e).detail));
  return button;
}

/** @param {string} text @param {"mint" | "rose" | ""} [tone] none is amber */
export const chip = (text, tone = "") => el("span", { class: `chip ${tone}`.trim() }, [text]);

/** An address too long for its line breaks after its @ or a dot. @param {string} text */
const breaking = (text) =>
  (text.match(/[^@.]*[@.]?/g) ?? []).flatMap((part) => (/[@.]$/.test(part) ? [part, el("wbr")] : [part]));

/** Longer than this, a second line takes a phone's whole width and the actions stand under it. */
const LONG_LINE = 48;
/**
 * A row: its name over a line that may start with chips, then what acts on it. Nothing is cut: every line wraps.
 * @param {object} o
 * @param {string} o.name @param {string} [o.line] @param {(HTMLElement | null | false)[]} [o.chips]
 * @param {string} [o.detail] a paragraph of the row's own, under both
 * @param {string} [o.key] what the row is, so a redraw finds it again
 * @param {import("../types.js").IconPart[] | HTMLElement} [o.mark] what it is, in a tile before the words
 * @param {(Node | null | false)[]} [o.end]
 */
export function row({ name, line = "", chips = [], detail = "", key = name, mark, end = [] }) {
  const [marks, acts] = [chips.filter((c) => !!c), end.filter((e) => !!e)];
  // Read alone, "Remove" says whose.
  for (const act of acts)
    if (act instanceof HTMLElement && act.matches(".btn"))
      act.setAttribute("aria-label", `${act.textContent}, ${name}`);
  return el("div", { class: `row${detail || line.length > LONG_LINE ? " is-long" : ""}`, "data-key": key }, [
    ...(mark ? [el("span", { class: "thumb", "aria-hidden": "true" }, [Array.isArray(mark) ? icon(mark) : mark])] : []),
    el("div", { class: "row-text" }, [
      el("span", { class: "row-name", title: name }, [name]),
      ...(line || marks.length ? [el("span", { class: "small" }, [...marks, ...breaking(line)])] : []),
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
  const [title, line] = words;
  // The button says "Try Again" by itself.
  await message(host, title, own ? line : "", [action(COPY.tryAgain, "load-again", again, "primary")], !own);
}

/**
 * A page that is one message (core/message.js), in plain words where that part can't be loaded.
 * @param {HTMLElement} host @param {string} title @param {string} line @param {HTMLElement[]} buttons @param {boolean} [lost] it did not load
 */
export async function message(host, title, line, buttons, lost = false) {
  const part = await messagePart();
  const box = el("section", { class: "card" }, [
    el("div", { class: "msg-face", role: "alert" }, [
      el("h2", { class: "title" }, [title]),
      ...(line ? [el("p", { class: "body" }, [line])] : []),
    ]),
    el("div", { class: "actions" }, buttons),
  ]);
  part?.message(box, lost ? ["cloud-off", "error"] : ["triangle-alert", "warning"]);
  redraw(host, [box]);
}
