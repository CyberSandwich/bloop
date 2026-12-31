// What the preview pane and the information sheet say of the selection: its picture, its name and its Information rows;
// for several items a stack of their pictures and their total; for a failed file its card. Both draw it the same way.
/** @import {State} from "./state.js" */
/** @import {Item} from "./tree.js" */
import { fontsWarning } from "../core/copy-fonts.js";
import { F } from "../core/copy-library.js";
import { M } from "../core/copy-library-menus.js";
import { V } from "../core/copy-library-pane.js";
import { loader, setProgress } from "../core/loader.js";
import { nameParts } from "../core/name.js";
import { toast } from "../core/toast.js";
import { el, icon } from "../core/ui.js";
import { warnCard } from "../core/warn-card.js";
import { playerOf } from "../shared/links.js";
import { sizeLabel } from "../shared/units.js";
import { register } from "./commands.js";
import { infoRows } from "./info.js";
import { actsOf, failing, retries } from "./item-acts.js";
import { linkRows } from "./link-info.js";
import { picture } from "./list.js";
import { bigTile, boxMedia, hasPic } from "./media.js";
import { MENU_ICONS } from "./menu-icons.js";
import { isLink } from "./tree.js";

/** A tablet's or a phone's window, as library-pane.css has it: a row there is too low for a finger. */
const SMALL = "(pointer: coarse), (max-width: 1023.98px)";
/** @param {string} shown @param {string} [_full] @param {string} [ext] */
const plain = (shown, _full, ext) => el("span", {}, nameParts(shown, ext));
/** @param {string} shown @param {string} [full] @param {string} [ext] */
const copyable = (shown, full = shown, ext = "") =>
  el(
    "button",
    { class: "fm-copy", type: "button", "data-act": "copy-text", "data-arg": full, title: V.copyValue(shown) },
    nameParts(shown, ext),
  );

register([
  {
    id: "copy-text",
    label: V.copy,
    keys: [],
    when: (_s, arg) => arg !== undefined,
    run: (arg) =>
      void (navigator.clipboard?.writeText(arg ?? "") ?? Promise.reject()).then(
        () => toast({ title: V.copied, body: "", tone: "success", icon: MENU_ICONS.copy }),
        () => toast({ title: V.copyFailed, body: "", tone: "error" }),
      ),
  },
]);

/**
 * The bar floating under the phone's sheet and large view: the item's act (white) and Done (black).
 * @param {...Node} acts
 */
export const doneBar = (...acts) =>
  el("div", { class: "fm-controls glass" }, [
    ...acts,
    el("button", { class: "btn primary", type: "button", "data-close": "" }, [V.done]),
  ]);

/** The pictures of up to three items fanned on one spot. @param {Item[]} items */
const stack = (items) =>
  el(
    "div",
    { class: "fm-stack" },
    items.slice(0, 3).map((it) => el("span", {}, hasPic(it) ? picture(it) : [bigTile(it)])),
  );

/** The line under a failed file's title: the user's fix where there is one, else ours. In a chooser a refused file's code is
 * its reason in words already. @param {Item} it @param {boolean} [chooser] */
export const failLine = (it, chooser) =>
  V.failWhy[it.code ?? ""] ?? (chooser && it.code?.includes(" ") ? it.code : V.failedOurs);

/** A running retry's button: its progress, over the upload's fill. @param {Item} it */
function retryBar(it) {
  const p = Math.round((it.status === "converting" ? it.progress : 0) * 100);
  const fill = loader(it.name, null);
  setProgress(fill, p / 100);
  return el("button", { class: "btn primary is-held", type: "button", "aria-disabled": "true" }, [
    fill,
    el("span", {}, [V.retryingPct(p)]),
  ]);
}

/** What to know of a file that works all the same: what its row says it waits for, that it waits to be prepared, or its deck misses fonts. @param {Item} it @param {State} s @returns {HTMLElement[]} */
export function warning(it, { chooser, waits }) {
  const wait = waits?.get(it.id);
  const held = V.heldWhy[it.code ?? ""];
  // The chooser says the fonts of what is ticked over its Approve (phone/warnings.js).
  const fonts = chooser ? null : fontsWarning(it.fonts ?? []);
  return [...(wait ? [warnCard(wait)] : []), ...(held ? [warnCard(V.held, held)] : fonts ? [warnCard(...fonts)] : [])];
}

/** One of the failed card's buttons; a running retry's shows its progress. @param {Item} it @param {import("./item-acts.js").Act} act */
function failButton(it, { id, label }) {
  if (id === "retry" && retries.running.has(it.id)) return retryBar(it);
  const look = id === "retry" ? "primary" : "secondary";
  // The row menu's Get Help glyph (support mails a person), so the command looks the same everywhere.
  const mark = id === "support" ? [icon(MENU_ICONS.mail)] : [];
  return el("button", { class: `btn ${look}`, type: "button", "data-act": id, "data-arg": it.id }, [...mark, label]);
}

/**
 * A failed file's card: what it says, over what can be done. In the phone's sheet Download is the floating bar's.
 * @param {Item} it @param {{trash?: boolean, bare?: boolean, sheet?: boolean}} [where]
 */
export function failCard(it, { trash = false, bare = false, sheet = false } = {}) {
  const acts = actsOf(it, { trash, bare }).filter((a) => !(sheet && a.id === "download"));
  // Two halves keep the primary at the right.
  if (sheet) acts.reverse();
  const buttons = acts.map((a) => failButton(it, a));
  // After a retry the card says it ran: back unchanged, it would read as if nothing happened.
  const tries = retries.running.has(it.id) ? 0 : (retries.tried.get(it.id) ?? 0);
  return el("div", { class: "fm-fix glass" }, [
    warnCard(F.failed, ...(tries ? [V.retried(tries)] : []), failLine(it, bare)),
    ...(buttons.length ? [el("div", { class: "fm-fixb" }, buttons)] : []),
  ]);
}

/**
 * The picture box. A link's picture opens its site, except a video's, which plays in place (its Play is a button, so the
 * box cannot be a link).
 * @param {Item} it @param {Node[]} kids
 */
function boxOf(it, kids) {
  if (!isLink(it) || !it.url || playerOf(it.url)) return el("div", { class: "fm-media" }, kids);
  return el(
    "a",
    {
      class: "fm-media",
      href: it.url,
      target: "_blank",
      rel: "noopener noreferrer",
      "aria-label": M.link.openNamed(it.name),
    },
    kids,
  );
}

/**
 * The selection's face: the picture box then the information, or for several items their stack and total.
 * @param {State} s @param {{sheet?: boolean, repaint: () => void}} o @returns {HTMLElement[]}
 */
export function detail(s, { sheet = false, repaint }) {
  const { tree } = s;
  const items = tree ? [...s.sel].flatMap((id) => tree.byId.get(id) ?? []) : [];
  const [it] = items;
  if (!tree || !it) return [];
  if (items.length > 1) {
    const total = items.reduce((n, item) => n + item.bytes, 0);
    return [
      el("div", { class: "fm-media" }, [stack(items)]),
      el("div", { class: "fm-info" }, [
        el("h2", {}, [V.selected(V.nItems(items.length))]),
        // A public page may not know every size.
        ...(Number.isNaN(total) ? [] : [el("p", { class: "small" }, [V.inTotal(sizeLabel(total))])]),
      ]),
    ];
  }
  const rows = isLink(it) ? linkRows(it, s.now, s.answer) : infoRows(tree, it, s.now, s.rootName);
  // A failed file on the phone: its card leads the sheet in the tile's place (the red tile says only what the card does).
  const lead =
    failing(it) && sheet
      ? failCard(it, { trash: s.view === "trash", bare: s.bare, sheet })
      : boxOf(it, boxMedia(it, { sheet, slide: s.slide[it.id] ?? 0, repaint }));
  // The pane says it in the card under it (pane.js); a sheet has none, nor has a list with no library behind it.
  const warn = sheet || s.bare ? warning(it, s) : [];
  // Where files are only chosen all is plain text: nothing to copy on the way to Approve.
  const says = s.bare || matchMedia(SMALL).matches ? plain : copyable;
  return [
    lead,
    el("div", { class: "fm-info" }, [
      el("h2", {}, [(s.bare ? plain : copyable)(it.name, it.name, it.ext)]),
      el(
        "dl",
        {},
        rows.flatMap(([label, value, full]) => [el("dt", {}, [label]), el("dd", {}, [says(value, full)])]),
      ),
    ]),
    ...(warn.length ? [el("div", { class: "fm-fix glass" }, warn)] : []),
  ];
}
